import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { AuthPrincipal } from '../auth';
import { AUTH_EXPIRED_EVENT, setAuthPrincipal } from '../auth';
import { postTOTP, TOTPRequestError, type TOTPChallenge, type TOTPChange, type TOTPEnrollment } from '../api/totp';
import { markBootStage } from '../utils/boot';
import { setAuthForwarderEnabled } from '../utils/frontend-log';
import { syncLanguageFromServer } from '../utils/languagePreference';
import { ErrorDisclosure } from './ErrorDisclosure';
import { SophiaLogo } from './SophiaLogo';
import { TOTPCodeInput, TOTPEnrollmentDetails, TOTPRecoveryCodes } from './TOTPFields';
import './AuthGate.css';

type GateStage = 'probing' | 'ready' | 'initialize' | 'login' | 'totp' | 'recoveryCodes' | 'changePassword' | 'recovery' | 'probeFailed';
type HealthPayload = { authState?: 'uninitialized' | 'ready' | 'recovery'; authError?: string };
type Verification = { nonce: string; challenge: string } & (
  { mode: 'totp' | 'recovery' } | { mode: 'rebind'; enrollment: TOTPEnrollment }
);

class HTTPResponseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function hasPublicJobShare(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return !!params.get('shareToken') && !!params.get('jobId');
}

// A file share link stays readable without a session. When a cookie is
// present, probe still runs so the preview can use that identity.
function hasPublicFileShare(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('view') === 'file-preview' && !!params.get('fileShareToken');
}

function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);

  const message = error.toString();
  const stack = error.stack;
  if (!stack) return message;
  // WebKit can omit the error message from the stack.
  return stack.startsWith(message) ? stack : `${message}\n${stack}`;
}

async function readResponseError(endpoint: string, response: Response): Promise<string> {
  const body = await response.text().catch((error) => `Failed to read response body: ${errorDetail(error)}`);
  let message = body;
  try {
    const parsed = JSON.parse(body) as { msg?: string; error?: string };
    message = parsed.msg || parsed.error || body;
  } catch { /* preserve full response */ }
  return `${endpoint} returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}${message ? `\n${message}` : ''}`;
}

async function fetchPrincipal(): Promise<AuthPrincipal> {
  const response = await fetch('/api/v1/auth/me', { cache: 'no-store' });
  if (!response.ok) throw new HTTPResponseError(response.status, await readResponseError('GET /api/v1/auth/me', response));
  return response.json() as Promise<AuthPrincipal>;
}

interface AuthGateProps { children: React.ReactNode; allowPublicShares?: boolean }

export function AuthGate({ children, allowPublicShares = true }: AuthGateProps) {
  const { t } = useTranslation();
  const gateRef = useRef<HTMLDivElement>(null);
  const skipGate = useMemo(() => allowPublicShares && hasPublicJobShare(), [allowPublicShares]);
  const guestFileShare = useMemo(() => allowPublicShares && hasPublicFileShare(), [allowPublicShares]);
  const [stage, setStage] = useState<GateStage>(skipGate ? 'ready' : 'probing');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [verification, setVerification] = useState<Verification>();
  const [verificationCode, setVerificationCode] = useState('');
  const [recoveryResult, setRecoveryResult] = useState<TOTPChange>();
  const [submitting, setSubmitting] = useState(false);
  const [detail, setDetail] = useState<string | { response: string; localURL: string }>('');
  const [canReportLogs, setCanReportLogs] = useState(false);
  const hadSession = useRef(false);

  useEffect(() => {
    setAuthForwarderEnabled(stage === 'ready' && canReportLogs);
    markBootStage('auth-gate-rendered', `stage=${stage}`);
  }, [canReportLogs, stage]);

  const probe = useCallback(async () => {
    setStage('probing');
    setDetail('');
    try {
      const healthResponse = await fetch('/api/v1/health', { cache: 'no-store' });
      if (!healthResponse.ok) throw new Error(await readResponseError('GET /api/v1/health', healthResponse));
      const health = await healthResponse.json() as HealthPayload;
      if (health.authState === 'uninitialized') { setStage('initialize'); return; }
      if (health.authState === 'recovery') { setDetail(health.authError || 'Authentication configuration requires recovery.'); setStage('recovery'); return; }
      try {
        const principal = await fetchPrincipal();
        setAuthPrincipal(principal);
        setCanReportLogs(principal.permissions.includes('logs.report'));
        // Apply the instance language before the app paints, so a fresh
        // browser origin does not flash the fallback language first.
        if (!principal.user.roleIds.includes('chat-only')) await syncLanguageFromServer();
        hadSession.current = true;
        setStage(principal.user.mustChangePassword ? 'changePassword' : 'ready');
      } catch (error) {
        setAuthPrincipal(null);
        setCanReportLogs(false);
        if (error instanceof HTTPResponseError && error.status === 401) {
          setDetail('');
          setStage(guestFileShare && !hadSession.current ? 'ready' : 'login');
        } else {
          setDetail(errorDetail(error));
          setStage('probeFailed');
        }
      }
    } catch (error) {
      setDetail(errorDetail(error));
      setStage('probeFailed');
    }
  }, [guestFileShare]);

  useEffect(() => { if (!skipGate) void probe(); }, [skipGate, probe]);
  useEffect(() => {
    if (skipGate) return;
    const expired = () => {
      setCanReportLogs(false);
      setDetail('');
      setVerification(undefined);
      setVerificationCode('');
      setRecoveryResult(undefined);
      setStage(guestFileShare && !hadSession.current ? 'ready' : 'login');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
  }, [guestFileShare, skipGate]);

  useEffect(() => {
    const gate = gateRef.current;
    const viewport = window.visualViewport;
    if (!gate || !viewport) return;

    let revealTimer = 0;
    const revealFocusedField = () => {
      window.clearTimeout(revealTimer);
      revealTimer = window.setTimeout(() => {
        const active = document.activeElement;
        if (
          gate.contains(active) &&
          (active instanceof HTMLInputElement ||
            active instanceof HTMLTextAreaElement ||
            active instanceof HTMLSelectElement)
        ) {
          active.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      }, 150);
    };

    viewport.addEventListener('resize', revealFocusedField);
    gate.addEventListener('focusin', revealFocusedField);
    return () => {
      window.clearTimeout(revealTimer);
      viewport.removeEventListener('resize', revealFocusedField);
      gate.removeEventListener('focusin', revealFocusedField);
    };
  }, [stage]);

  const completeLogin = useCallback(async (principal: AuthPrincipal) => {
    setAuthPrincipal(principal);
    hadSession.current = true;
    setCanReportLogs(principal.permissions.includes('logs.report'));
    if (!principal.user.roleIds.includes('chat-only')) await syncLanguageFromServer();
    setPassword(''); setConfirmPassword(''); setCurrentPassword('');
    setStage(principal.user.mustChangePassword ? 'changePassword' : 'ready');
  }, []);

  const submit = useCallback(async (kind: 'init' | 'login' | 'password') => {
    setSubmitting(true); setDetail('');
    const endpoint = kind === 'init' ? '/api/v1/auth/init' : kind === 'login' ? '/api/v1/auth/login' : '/api/v1/auth/password';
    const loginNonce = kind === 'login' ? window.crypto?.randomUUID?.() : undefined;
    const body = kind === 'init'
      ? { username, displayName, password, confirmPassword }
      : kind === 'login' ? { username, password, loginNonce } : { currentPassword, newPassword: password };
    try {
      const response = await fetch(endpoint, {
        method: kind === 'password' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        body: JSON.stringify(body),
      });
      if (kind === 'login' && loginNonce && response.status === 428) {
        const challenge = await response.clone().json().catch(() => null) as Partial<TOTPChallenge> | null;
        if (challenge?.challenge) {
          setPassword('');
          setVerification({ mode: 'totp', nonce: loginNonce, challenge: challenge.challenge });
          setVerificationCode('');
          setStage('totp');
          return;
        }
      }
      if (!response.ok) {
        const error = new Error(await readResponseError(`${kind === 'password' ? 'PUT' : 'POST'} ${endpoint}`, response));
        if (kind === 'login' && response.status === 428 && !loginNonce && window.location.protocol === 'http:' && !window.isSecureContext) {
          setDetail({
            response: errorDetail(error),
            localURL: `http://127.0.0.1:${window.location.port || '8090'}`,
          });
          return;
        }
        throw error;
      }
      await completeLogin(await response.json() as AuthPrincipal);
    } catch (error) { setDetail(errorDetail(error)); } finally { setSubmitting(false); }
  }, [completeLogin, confirmPassword, currentPassword, displayName, password, username]);

  const restartVerification = () => {
    setVerification(undefined);
    setVerificationCode('');
    setStage('login');
  };

  const submitVerification = async () => {
    if (!verification || submitting) return;
    setSubmitting(true);
    setDetail('');
    const body = { challenge: verification.challenge, loginNonce: verification.nonce, code: verificationCode };
    try {
      if (verification.mode === 'recovery') {
        const enrollment = await postTOTP<TOTPEnrollment>('login/recover', body);
        setVerification({ mode: 'rebind', nonce: verification.nonce, challenge: enrollment.challenge, enrollment });
      } else if (verification.mode === 'rebind') {
        setRecoveryResult(await postTOTP<TOTPChange>('login/recover/confirm', body));
        setVerification(undefined);
        setStage('recoveryCodes');
      } else {
        const principal = await postTOTP<AuthPrincipal>('login/totp', body);
        setVerification(undefined);
        await completeLogin(principal);
      }
    } catch (error) {
      if (error instanceof TOTPRequestError && error.restartRequired) restartVerification();
      setDetail(error instanceof Error ? error.message : String(error));
    } finally {
      setVerificationCode('');
      setSubmitting(false);
    }
  };

  const showVerificationMode = (mode: 'totp' | 'recovery') => {
    if (!verification || verification.mode === 'rebind') return;
    setVerification({ ...verification, mode });
    setVerificationCode('');
    setDetail('');
  };

  const logout = useCallback(async () => {
    setSubmitting(true);
    setDetail('');
    try {
      const response = await fetch('/api/v1/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error(await readResponseError('POST /api/v1/auth/logout', response));
      setAuthPrincipal(null);
      hadSession.current = false;
      setCanReportLogs(false);
      setStage(guestFileShare ? 'ready' : 'login');
    } catch (error) {
      setDetail(errorDetail(error));
    } finally {
      setSubmitting(false);
    }
  }, [guestFileShare]);

  if (stage === 'ready') return <>{children}</>;

  let title = t('auth.loginTitle');
  if (stage === 'initialize') title = t('auth.initializeTitle');
  if (stage === 'changePassword') title = t('auth.changePasswordTitle');
  if (stage === 'recovery') title = t('auth.recoveryTitle');
  if (stage === 'totp') title = t(verification?.mode === 'rebind' ? 'totp.replace' : 'totp.title');
  if (stage === 'recoveryCodes') title = t('totp.recoveryCodes');
  return (
    <div ref={gateRef} className="auth-gate" data-testid="auth-gate" data-stage={stage}>
      <div className="auth-gate-card">
        <SophiaLogo key={stage === 'probing' ? 'probe' : 'auth'} className="auth-gate-icon" />
        <h1 className="auth-gate-title">{title}</h1>
        {stage === 'probing' && <p className="auth-gate-desc">{t('auth.probing')}</p>}
        {stage === 'probeFailed' && <p className="auth-gate-desc">{t('auth.probeFailed')}</p>}
        {stage === 'recovery' && <p className="auth-gate-desc">{t('auth.recoveryDesc')}</p>}
        {(stage === 'initialize' || stage === 'login') && (
          <div className="auth-gate-form">
            <input className="auth-gate-input" data-testid="auth-gate-username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder={t('auth.username')} autoComplete="username" autoFocus />
            {stage === 'initialize' && <input className="auth-gate-input" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder={t('auth.displayName')} autoComplete="name" />}
            <input className="auth-gate-input" data-testid="auth-gate-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('auth.password')} autoComplete={stage === 'initialize' ? 'new-password' : 'current-password'} />
            {stage === 'initialize' && <input className="auth-gate-input" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder={t('auth.confirmPassword')} autoComplete="new-password" />}
            <button className="auth-gate-btn auth-gate-btn-primary" data-testid="auth-gate-submit-button" disabled={submitting || !username.trim() || !password || (stage === 'initialize' && password !== confirmPassword)} onClick={() => void submit(stage === 'initialize' ? 'init' : 'login')}>{submitting ? t('auth.submitting') : stage === 'initialize' ? t('auth.initialize') : t('auth.login')}</button>
          </div>
        )}
        {stage === 'totp' && verification && (
          <form className="auth-gate-form" onSubmit={event => { event.preventDefault(); void submitVerification(); }}>
            {verification.mode === 'rebind' && <TOTPEnrollmentDetails enrollment={verification.enrollment} />}
            {verification.mode === 'recovery' ? (
              <input
                className="auth-gate-input"
                data-testid="auth-gate-recovery-code"
                autoComplete="off"
                spellCheck={false}
                aria-label={t('totp.recoveryCode')}
                placeholder={t('totp.recoveryCode')}
                value={verificationCode}
                onChange={event => setVerificationCode(event.target.value)}
                autoFocus
              />
            ) : (
              <TOTPCodeInput
                className="auth-gate-input"
                data-testid="auth-gate-totp-code"
                value={verificationCode}
                onChange={setVerificationCode}
                autoFocus
              />
            )}
            <button className="auth-gate-btn auth-gate-btn-primary" type="submit"
              disabled={submitting || (verification.mode === 'recovery' ? !verificationCode.trim() : verificationCode.length !== 6)}>
              {submitting ? t('auth.submitting') : t('totp.verify')}
            </button>
            <div className="auth-gate-verification-actions">
              {verification.mode !== 'rebind' && (
                <button className="auth-gate-btn auth-gate-btn-secondary" type="button" disabled={submitting}
                  onClick={() => showVerificationMode(verification.mode === 'totp' ? 'recovery' : 'totp')}>
                  {t(verification.mode === 'totp' ? 'totp.useRecoveryCode' : 'totp.useAuthenticator')}
                </button>
              )}
              <button className="auth-gate-btn auth-gate-btn-secondary" type="button" disabled={submitting}
                onClick={() => { setDetail(''); restartVerification(); }}>{t('totp.backToSignIn')}</button>
            </div>
          </form>
        )}
        {stage === 'recoveryCodes' && recoveryResult && (
          <div className="auth-gate-form">
            <TOTPRecoveryCodes codes={recoveryResult.recoveryCodes ?? []} />
            <button className="auth-gate-btn auth-gate-btn-primary" type="button"
              onClick={() => void completeLogin(recoveryResult.principal).then(() => setRecoveryResult(undefined))}>{t('totp.done')}</button>
          </div>
        )}
        {stage === 'changePassword' && (
          <div className="auth-gate-form">
            <p className="auth-gate-desc">{t('auth.changePasswordDesc')}</p>
            <input className="auth-gate-input" data-testid="auth-gate-current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} placeholder={t('auth.currentPassword')} autoComplete="current-password" />
            <input className="auth-gate-input" data-testid="auth-gate-new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('auth.newPassword')} autoComplete="new-password" />
            <button className="auth-gate-btn auth-gate-btn-primary" data-testid="auth-gate-change-password" disabled={submitting || !currentPassword || !password} onClick={() => void submit('password')}>{submitting ? t('auth.submitting') : t('auth.changePassword')}</button>
            <button className="auth-gate-btn auth-gate-btn-secondary" data-testid="auth-gate-logout" disabled={submitting} onClick={() => void logout()}>{t('auth.logout')}</button>
          </div>
        )}
        {typeof detail === 'string' ? detail && <pre className="auth-gate-error-detail">{detail}</pre> : (
          <>
            <p className="auth-gate-login-help" role="alert">
              <Trans
                i18nKey="auth.insecureTOTPLogin"
                values={{ localURL: detail.localURL }}
                components={{ localLink: <a href={detail.localURL} /> }}
              />
            </p>
            <ErrorDisclosure title={t('auth.errorDetails')} detail={detail.response} />
          </>
        )}
        {(stage === 'probeFailed' || stage === 'recovery') && <div className="auth-gate-actions"><button className="auth-gate-btn auth-gate-btn-secondary" data-testid="auth-gate-retry-button" onClick={() => void probe()}>{t('common.retry')}</button></div>}
      </div>
    </div>
  );
}
