import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { postTOTP, TOTPRequestError, type TOTPChange, type TOTPEnrollment } from '../../api/totp';
import { setAuthPrincipal } from '../../auth';
import { FormDialog } from '../FormDialog';
import { TOTPCodeInput, TOTPEnrollmentDetails, TOTPRecoveryCodes } from '../TOTPFields';

type Action = 'enable' | 'replace' | 'disable' | 'regenerate';

interface Props {
  enabled: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

export function AccountTOTPSettings({ enabled, busy, onBusyChange }: Props) {
  const { t } = useTranslation();
  const [action, setAction] = useState<Action>();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [enrollment, setEnrollment] = useState<TOTPEnrollment>();
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>();
  const [error, setError] = useState('');

  const close = () => {
    setAction(undefined);
    setPassword('');
    setCode('');
    setEnrollment(undefined);
    setRecoveryCodes(undefined);
    setError('');
  };

  const submit = async () => {
    if (!action || busy) return;
    if (recoveryCodes) {
      close();
      return;
    }
    onBusyChange(true);
    setError('');
    try {
      let result: TOTPChange;
      if (enrollment) {
        result = await postTOTP<TOTPChange>('totp/confirm', { challenge: enrollment.challenge, code });
      } else {
        const credentials = { currentPassword: password, code };
        if (action === 'enable' || action === 'replace') {
          setEnrollment(await postTOTP<TOTPEnrollment>('totp/enroll', credentials));
          setPassword('');
          return;
        }
        result = await postTOTP<TOTPChange>(action === 'disable' ? 'totp/disable' : 'totp/recovery-codes', credentials);
      }
      setAuthPrincipal(result.principal);
      setPassword('');
      setEnrollment(undefined);
      if (result.recoveryCodes?.length) setRecoveryCodes(result.recoveryCodes);
      else close();
    } catch (error) {
      if (error instanceof TOTPRequestError && error.restartRequired) {
        setEnrollment(undefined);
        setPassword('');
      }
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setCode('');
      onBusyChange(false);
    }
  };

  const canSubmit = recoveryCodes || (enrollment ? code.length === 6 : !!password && (!enabled || code.length === 6));

  return (
    <section className="settings-section">
      <h3 className="settings-section-title">{t('totp.accountSection')}</h3>
      <p className="settings-section-desc">{t('totp.title')} · {t(enabled ? 'totp.enabled' : 'totp.disabled')}</p>
      <div className="settings-btn-group">
        {enabled ? (
          <>
            <button type="button" className="settings-btn" disabled={busy} onClick={() => setAction('replace')}>{t('totp.replace')}</button>
            <button type="button" className="settings-btn" disabled={busy} onClick={() => setAction('regenerate')}>{t('totp.regenerate')}</button>
            <button type="button" className="settings-btn settings-btn-danger" disabled={busy} onClick={() => setAction('disable')}>{t('totp.disable')}</button>
          </>
        ) : (
          <button type="button" className="settings-btn settings-btn-primary" disabled={busy} onClick={() => setAction('enable')}>{t('totp.enable')}</button>
        )}
      </div>
      {action && (
        <FormDialog
          title={t(recoveryCodes ? 'totp.recoveryCodes' : 'totp.' + action)}
          busy={busy}
          onClose={close}
          onSubmit={event => { event.preventDefault(); void submit(); }}
          actions={<>
            {!recoveryCodes && <button type="button" className="timer-button" onClick={close} disabled={busy}>{t('common.cancel')}</button>}
            <button type="submit" className={action === 'disable' ? 'timer-button timer-button-danger' : 'timer-button timer-button-primary'}
              disabled={busy || !canSubmit}>
              {t(recoveryCodes ? 'totp.done' : enrollment ? 'totp.verify' : 'totp.' + action)}
            </button>
          </>}
        >
          {recoveryCodes ? (
            <TOTPRecoveryCodes codes={recoveryCodes} />
          ) : (
            <div className="form-fields">
              {enrollment ? <TOTPEnrollmentDetails enrollment={enrollment} /> : (
                <>
                  <p className="settings-section-desc">{t(action === 'regenerate' ? 'totp.replaceRecoveryNotice' : 'totp.otherSessions')}</p>
                  <label>
                    {t('auth.currentPassword')}
                    <input className="settings-input" autoComplete="current-password" type="password" value={password}
                      onChange={event => setPassword(event.target.value)} autoFocus />
                  </label>
                </>
              )}
              {(enrollment || enabled) && (
                <label>
                  {t('totp.code')}
                  <TOTPCodeInput className="settings-input" value={code} onChange={setCode} />
                </label>
              )}
            </div>
          )}
          {error && <pre className="auth-admin-message" role="alert">{error}</pre>}
        </FormDialog>
      )}
    </section>
  );
}
