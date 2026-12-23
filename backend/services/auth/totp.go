package auth

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base32"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/pquerna/otp"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"rsc.io/qr"
)

const (
	totpSchemaVersion  = 2
	totpPeriod         = 30
	totpChallengeTTL   = 5 * time.Minute
	totpMaxChallenges  = 1024
	totpRecoveryCount  = 10
	totpRecoveryLength = 10 // 80 random bits per code.
)

const (
	AuditTOTPEnrollment    = "totp_enrollment"
	AuditTOTPBinding       = "totp_binding"
	AuditTOTPRotate        = "totp_rotate"
	AuditTOTPChallenge     = "totp_challenge"
	AuditTOTPDisable       = "totp_disable"
	AuditTOTPRecoveryCodes = "totp_recovery_codes"
	AuditTOTPRecovery      = "totp_recovery"
	AuditTOTPRecoveryGrant = "totp_local_recovery_grant"
)

var (
	ErrTOTPClient      = errors.New("two-step verification is required; update your Sophia client")
	ErrTOTPHTTPS       = errors.New("two-step verification requires HTTPS for remote connections")
	ErrTOTPExpired     = errors.New("the verification request expired; start again")
	ErrTOTPCode        = errors.New("incorrect verification code")
	ErrTOTPUsed        = errors.New("this verification code has already been used; wait for the next code")
	ErrTOTPRecovery    = errors.New("incorrect or expired recovery code")
	ErrTOTPUnavailable = errors.New("the authenticator could not be read; use a recovery code or local account recovery")
	ErrTOTPPassword    = errors.New("incorrect current password")
	ErrTOTPNotEnabled  = errors.New("two-step verification is not enabled")
)

type totpPurpose int

const (
	totpLogin totpPurpose = iota
	totpEnroll
	totpRecover
)

type pendingTOTP struct {
	purpose     totpPurpose
	userID      string
	userVersion int64
	expiresAt   time.Time
	loginNonce  string
	sessionHash string
	secret      string
	failures    int
}

func (s *Service) newTOTPChallengeLocked(user *model.User, pending pendingTOTP, now time.Time) (model.TOTPChallenge, error) {
	if len(s.totpChallenges) >= totpMaxChallenges {
		for id, p := range s.totpChallenges {
			if !now.Before(p.expiresAt) {
				delete(s.totpChallenges, id)
			}
		}
		if len(s.totpChallenges) >= totpMaxChallenges {
			return model.TOTPChallenge{}, &loginRateLimitError{retryAt: now.Add(30 * time.Second)}
		}
	}
	id, err := randomToken(32)
	if err != nil {
		return model.TOTPChallenge{}, err
	}
	pending.userID = user.ID
	pending.userVersion = user.Version
	pending.expiresAt = now.Add(totpChallengeTTL)
	s.totpChallenges[id] = &pending
	return model.TOTPChallenge{Challenge: id, ExpiresAt: pending.expiresAt}, nil
}

func (s *Service) checkTOTPChallengeLocked(req model.TOTPVerification, purpose totpPurpose, sessionHash string, now time.Time) (*model.User, *pendingTOTP, error) {
	if err := s.requireReadyLocked(); err != nil {
		return nil, nil, err
	}
	pending := s.totpChallenges[req.Challenge]
	if pending == nil || pending.purpose != purpose || pending.sessionHash != sessionHash ||
		subtle.ConstantTimeCompare([]byte(pending.loginNonce), []byte(req.LoginNonce)) != 1 {
		return nil, nil, ErrTOTPExpired
	}
	user := s.users[pending.userID]
	if !now.Before(pending.expiresAt) || user == nil || user.Status != UserStatusActive || user.Version != pending.userVersion {
		delete(s.totpChallenges, req.Challenge)
		return nil, nil, ErrTOTPExpired
	}
	if sessionHash != "" {
		if _, err := s.authenticateSessionLocked(sessionHash); err != nil {
			return nil, nil, err
		}
	}
	return user, pending, nil
}

func totpFailureScopes(userID, source string) []loginFailureScope {
	return []loginFailureScope{
		{key: "totp:" + loginIPFailureKey(source), limit: loginIPFailureLimit},
		{key: "totp:" + loginAccountFailureKey(userID), limit: loginAccountFailureLimit},
	}
}

func (s *Service) checkTOTPRateLocked(userID, source string, now time.Time) error {
	if retryAt := s.loginBlockedUntilLocked(totpFailureScopes(userID, source), now); !retryAt.IsZero() {
		return &loginRateLimitError{retryAt: retryAt}
	}
	return nil
}

func (s *Service) recordTOTPFailureLocked(id, source string, pending *pendingTOTP, now time.Time, failure error) error {
	s.recordLoginFailureLocked(totpFailureScopes(pending.userID, source), now)
	pending.failures++
	if pending.failures >= loginAccountFailureLimit {
		delete(s.totpChallenges, id)
		return &loginRateLimitError{retryAt: now.Add(loginFailureBlockDuration)}
	}
	return failure
}

func (s *Service) FinishTOTPLogin(req model.TOTPVerification, source string) (string, *model.AuthPrincipal, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	user, pending, err := s.checkTOTPChallengeLocked(req, totpLogin, "", now)
	if err != nil {
		return "", nil, err
	}
	if err := s.checkTOTPRateLocked(user.ID, source, now); err != nil {
		return "", nil, err
	}
	step, err := s.verifyBoundTOTPLocked(user, req.Code, now)
	if errors.Is(err, ErrTOTPCode) || errors.Is(err, ErrTOTPUsed) {
		return "", nil, s.recordTOTPFailureLocked(req.Challenge, source, pending, now, err)
	}
	if err != nil {
		return "", nil, err
	}
	next := userWithTOTPStep(user, step)
	token, principal, err := s.saveUserAndSessionLocked(next)
	if err == nil {
		delete(s.totpChallenges, req.Challenge)
		delete(s.loginFailures, loginAccountFailureKey(user.Username))
		delete(s.loginFailures, "totp:"+loginAccountFailureKey(user.ID))
	}
	return token, principal, err
}

func (s *Service) verifyBoundTOTPLocked(user *model.User, code string, now time.Time) (int64, error) {
	if user.TOTP == nil {
		return 0, ErrTOTPNotEnabled
	}
	aead, err := s.totpCipherLocked(false)
	if err != nil {
		return 0, ErrTOTPUnavailable
	}
	secret, err := aead.Open(nil, nil, user.TOTP.EncryptedSecret, []byte(user.ID))
	if err != nil {
		return 0, ErrTOTPUnavailable
	}
	return verifyTOTP(code, string(secret), now, user.TOTP.LastUsedStep)
}

func verifyTOTP(code, secret string, now time.Time, lastStep int64) (int64, error) {
	code = strings.TrimSpace(code)
	options := totp.ValidateOpts{Period: totpPeriod, Digits: otp.DigitsSix, Algorithm: otp.AlgorithmSHA1}
	current := now.Unix() / totpPeriod
	var matchingStep int64
	for step := current - 1; step <= current+1; step++ {
		ok, err := totp.ValidateCustom(code, secret, time.Unix(step*totpPeriod, 0), options)
		if errors.Is(err, otp.ErrValidateInputInvalidLength) {
			return 0, ErrTOTPCode
		}
		if err != nil {
			return 0, ErrTOTPUnavailable
		}
		if ok {
			if step <= lastStep {
				return 0, ErrTOTPUsed
			}
			matchingStep = step
		}
	}
	if matchingStep == 0 {
		return 0, ErrTOTPCode
	}
	return matchingStep, nil
}

func (s *Service) totpCipherLocked(create bool) (cipher.AEAD, error) {
	key, err := s.repo.LoadTOTPKey()
	if create && errors.Is(err, os.ErrNotExist) {
		key = make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		err = s.repo.SaveTOTPKey(key)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, ErrTOTPUnavailable
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (s *Service) newTOTPEnrollmentLocked(user *model.User, pending pendingTOTP, issuer string, now time.Time) (*model.TOTPEnrollment, error) {
	key, err := totp.Generate(totp.GenerateOpts{
		Issuer: issuer, AccountName: user.Username, Period: totpPeriod, Digits: otp.DigitsSix, Algorithm: otp.AlgorithmSHA1,
	})
	if err != nil {
		return nil, err
	}
	image, err := qr.Encode(key.URL(), qr.M)
	if err != nil {
		return nil, err
	}
	pending.secret = key.Secret()
	challenge, err := s.newTOTPChallengeLocked(user, pending, now)
	if err != nil {
		return nil, err
	}
	return &model.TOTPEnrollment{TOTPChallenge: challenge, Secret: key.Secret(), QRPNG: image.PNG()}, nil
}

func (s *Service) BeginTOTPEnrollment(sessionHash string, req model.TOTPManageRequest, source, issuer string) (*model.TOTPEnrollment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	user, step, err := s.confirmTOTPChangeLocked(sessionHash, req, source, now)
	if err != nil {
		return nil, err
	}
	enrollment, err := s.newTOTPEnrollmentLocked(user, pendingTOTP{purpose: totpEnroll, sessionHash: sessionHash}, issuer, now)
	if err != nil {
		return nil, err
	}
	if user.TOTP != nil {
		if err := s.saveTOTPUserLocked(userWithTOTPStep(user, step)); err != nil {
			delete(s.totpChallenges, enrollment.Challenge)
			return nil, err
		}
	}
	return enrollment, nil
}

func (s *Service) ConfirmTOTPEnrollment(sessionHash string, req model.TOTPVerification, source string) (string, *model.TOTPChangeResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	purpose := totpEnroll
	if sessionHash == "" {
		purpose = totpRecover
	}
	user, pending, err := s.checkTOTPChallengeLocked(req, purpose, sessionHash, now)
	if err != nil {
		return "", nil, err
	}
	if err := s.checkTOTPRateLocked(user.ID, source, now); err != nil {
		return "", nil, err
	}
	step, err := verifyTOTP(req.Code, pending.secret, now, 0)
	if errors.Is(err, ErrTOTPCode) {
		return "", nil, s.recordTOTPFailureLocked(req.Challenge, source, pending, now, err)
	}
	if err != nil {
		return "", nil, err
	}
	aead, err := s.totpCipherLocked(true)
	if err != nil {
		return "", nil, err
	}
	codes, hashes, err := newRecoveryCodes(totpRecoveryCount)
	if err != nil {
		return "", nil, err
	}
	if s.system.SchemaVersion != totpSchemaVersion {
		// Older backends reject schema 2 instead of accepting password-only logins.
		system := *s.system
		system.SchemaVersion = totpSchemaVersion
		system.UpdatedAt = now
		if err := s.repo.SaveSystem(&system); err != nil {
			return "", nil, err
		}
		s.system = &system
	}
	binding := &model.TOTPBinding{
		EncryptedSecret: aead.Seal(nil, nil, []byte(pending.secret), []byte(user.ID)),
		LastUsedStep:    step, RecoveryHashes: hashes,
	}
	token, principal, err := s.replaceTOTPBindingLocked(user, binding, now)
	if err != nil {
		return "", nil, err
	}
	return token, &model.TOTPChangeResponse{Principal: principal, RecoveryCodes: codes}, nil
}

func (s *Service) DisableTOTP(sessionHash string, req model.TOTPManageRequest, source string) (string, *model.TOTPChangeResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	user, _, err := s.confirmTOTPChangeLocked(sessionHash, req, source, now)
	if err != nil {
		return "", nil, err
	}
	if user.TOTP == nil {
		return "", nil, ErrTOTPNotEnabled
	}
	token, principal, err := s.replaceTOTPBindingLocked(user, nil, now)
	if err != nil {
		return "", nil, err
	}
	return token, &model.TOTPChangeResponse{Principal: principal}, nil
}

func (s *Service) RegenerateTOTPRecoveryCodes(sessionHash string, req model.TOTPManageRequest, source string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	user, step, err := s.confirmTOTPChangeLocked(sessionHash, req, source, time.Now().UTC())
	if err != nil {
		return nil, err
	}
	if user.TOTP == nil {
		return nil, ErrTOTPNotEnabled
	}
	codes, hashes, err := newRecoveryCodes(totpRecoveryCount)
	if err != nil {
		return nil, err
	}
	next := userWithTOTPStep(user, step)
	next.TOTP.RecoveryHashes = hashes
	if err := s.saveTOTPUserLocked(next); err != nil {
		return nil, err
	}
	return codes, nil
}

func (s *Service) confirmTOTPChangeLocked(sessionHash string, req model.TOTPManageRequest, source string, now time.Time) (*model.User, int64, error) {
	if err := s.requireReadyLocked(); err != nil {
		return nil, 0, err
	}
	principal, err := s.authenticateSessionLocked(sessionHash)
	if err != nil {
		return nil, 0, err
	}
	if principal.User.MustChangePassword {
		return nil, 0, ErrForbidden
	}
	user := s.users[principal.User.ID]
	if err := s.checkTOTPRateLocked(user.ID, source, now); err != nil {
		return nil, 0, err
	}
	if bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.CurrentPassword)) != nil {
		s.recordLoginFailureLocked(totpFailureScopes(user.ID, source), now)
		return nil, 0, ErrTOTPPassword
	}
	if user.TOTP == nil {
		return user, 0, nil
	}
	step, err := s.verifyBoundTOTPLocked(user, req.Code, now)
	if errors.Is(err, ErrTOTPCode) || errors.Is(err, ErrTOTPUsed) {
		s.recordLoginFailureLocked(totpFailureScopes(user.ID, source), now)
	}
	return user, step, err
}

func userWithTOTPStep(user *model.User, step int64) *model.User {
	next, binding := *user, *user.TOTP
	binding.LastUsedStep = step
	next.TOTP = &binding
	return &next
}

func (s *Service) replaceTOTPBindingLocked(user *model.User, binding *model.TOTPBinding, now time.Time) (string, *model.AuthPrincipal, error) {
	next := *user
	next.TOTP = binding
	next.SessionGeneration++
	next.Version++
	next.UpdatedAt = now
	next.UpdatedBy = user.ID
	token, principal, err := s.saveUserAndSessionLocked(&next)
	if err != nil {
		return "", nil, err
	}
	for id, pending := range s.totpChallenges {
		if pending.userID == user.ID {
			delete(s.totpChallenges, id)
		}
	}
	delete(s.loginFailures, loginAccountFailureKey(user.Username))
	delete(s.loginFailures, "totp:"+loginAccountFailureKey(user.ID))
	if err := s.revokeUserSessionsLocked(user.ID, principal.SessionHash); err != nil {
		logger.Warnf(context.Background(), "[auth] could not clean up revoked sessions: %v", err)
	}
	return token, principal, nil
}

func (s *Service) saveTOTPUserLocked(user *model.User) error {
	if err := s.repo.SaveUser(user); err != nil {
		return err
	}
	s.users[user.ID] = user
	return nil
}

func (s *Service) saveUserAndSessionLocked(user *model.User) (string, *model.AuthPrincipal, error) {
	token, principal, err := s.createSessionLocked(user)
	if err != nil {
		return "", nil, err
	}
	if err := s.saveTOTPUserLocked(user); err != nil {
		_ = s.repo.DeleteSession(principal.SessionHash)
		return "", nil, err
	}
	return token, principal, nil
}

func (s *Service) BeginTOTPRecovery(req model.TOTPVerification, source, issuer string) (*model.TOTPEnrollment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	user, pending, err := s.checkTOTPChallengeLocked(req, totpLogin, "", now)
	if err != nil {
		return nil, err
	}
	if err := s.checkTOTPRateLocked(user.ID, source, now); err != nil {
		return nil, err
	}
	hash := recoveryCodeHash(req.Code)
	index := slices.Index(user.TOTP.RecoveryHashes, hash)
	if index < 0 {
		grant, err := s.repo.LoadTOTPRecoveryGrant(hash)
		switch {
		case errors.Is(err, os.ErrNotExist):
			return nil, s.recordTOTPFailureLocked(req.Challenge, source, pending, now, ErrTOTPRecovery)
		case err != nil:
			return nil, err
		case grant.UserID != user.ID || grant.Version != user.Version || !now.Before(grant.ExpiresAt):
			return nil, s.recordTOTPFailureLocked(req.Challenge, source, pending, now, ErrTOTPRecovery)
		}
	}
	enrollment, err := s.newTOTPEnrollmentLocked(user, pendingTOTP{purpose: totpRecover, loginNonce: req.LoginNonce}, issuer, now)
	if err != nil {
		return nil, err
	}
	if index >= 0 {
		next := userWithTOTPStep(user, user.TOTP.LastUsedStep)
		next.TOTP.RecoveryHashes = slices.Delete(slices.Clone(next.TOTP.RecoveryHashes), index, index+1)
		err = s.saveTOTPUserLocked(next)
	} else {
		err = s.repo.DeleteTOTPRecoveryGrant(hash)
	}
	if err != nil {
		delete(s.totpChallenges, enrollment.Challenge)
		return nil, err
	}
	delete(s.totpChallenges, req.Challenge)
	return enrollment, nil
}

// IssueLocalTOTPRecovery creates a credential using local filesystem access.
// The HTTP API only accepts the resulting single-use credential after password verification.
func (s *Service) IssueLocalTOTPRecovery(username string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.requireReadyLocked(); err != nil {
		return "", err
	}
	username = strings.ToLower(strings.TrimSpace(username))
	for _, user := range s.users {
		if user.Username != username || user.Status != UserStatusActive {
			continue
		}
		if user.TOTP == nil {
			return "", ErrTOTPNotEnabled
		}
		codes, hashes, err := newRecoveryCodes(1)
		if err != nil {
			return "", err
		}
		grant := &model.TOTPRecoveryGrant{UserID: user.ID, Version: user.Version, ExpiresAt: time.Now().UTC().Add(10 * time.Minute)}
		if err := s.repo.SaveTOTPRecoveryGrant(hashes[0], grant); err != nil {
			return "", err
		}
		s.recordAuditLocked(context.Background(), model.AuthAuditEvent{
			Action: AuditTOTPRecoveryGrant, UserID: user.ID, Status: http.StatusCreated,
		}, nil)
		return codes[0], nil
	}
	return "", ErrNotFound
}

func newRecoveryCodes(count int) ([]string, []string, error) {
	codes := make([]string, count)
	hashes := make([]string, count)
	for i := range codes {
		var raw [totpRecoveryLength]byte
		if _, err := rand.Read(raw[:]); err != nil {
			return nil, nil, err
		}
		code := base32.StdEncoding.EncodeToString(raw[:])
		codes[i] = code[:4] + "-" + code[4:8] + "-" + code[8:12] + "-" + code[12:]
		hashes[i] = recoveryCodeHash(code)
	}
	return codes, hashes, nil
}

func recoveryCodeHash(code string) string {
	return tokenHash("totp-recovery:" + strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(code), "-", "")))
}
