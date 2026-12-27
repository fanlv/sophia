import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { requestJSON } from '../../api/requestJSON';
import { setAuthPrincipal, useAuthPrincipal, type AuthPrincipal } from '../../auth';
import { AccountTOTPSettings } from './AccountTOTPSettings';

interface AccountSettingsProps {
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

interface Feedback {
  message: string;
  failed: boolean;
}

export function AccountSettings({ busy, onBusyChange }: AccountSettingsProps) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const [displayName, setDisplayName] = useState(principal?.user.displayName ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [profileFeedback, setProfileFeedback] = useState<Feedback>();
  const [passwordFeedback, setPasswordFeedback] = useState<Feedback>();

  const saveProfile = async () => {
    if (busy) return;
    onBusyChange(true);
    setProfileFeedback(undefined);
    try {
      const { user } = await requestJSON<{ user: AuthPrincipal['user'] }>('/api/v1/auth/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName }),
      });
      if (principal) setAuthPrincipal({ ...principal, user });
      setProfileFeedback({ message: t('settings.account.profileSaved'), failed: false });
    } catch (error) {
      setProfileFeedback({ message: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      onBusyChange(false);
    }
  };

  const changePassword = async () => {
    if (busy || !currentPassword || !newPassword) return;
    onBusyChange(true);
    setPasswordFeedback(undefined);
    try {
      const updated = await requestJSON<AuthPrincipal>('/api/v1/auth/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setAuthPrincipal(updated);
      setCurrentPassword('');
      setNewPassword('');
      setPasswordFeedback({ message: t('settings.account.passwordChanged'), failed: false });
    } catch (error) {
      setPasswordFeedback({ message: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <div className="account-settings">
      <form className="settings-section" onSubmit={event => { event.preventDefault(); void saveProfile(); }}>
        <h3 className="settings-section-title">{t('settings.account.current')}</h3>
        <p className="settings-section-desc">{t('settings.account.identity', {
          username: principal?.user.username ?? '—',
          roles: principal?.user.roleIds.join(', ') || '—',
        })}</p>
        <div className="settings-form-group">
          <label className="settings-label" htmlFor="account-display-name">{t('settings.account.displayName')}</label>
          <input id="account-display-name" className="settings-input" autoComplete="nickname" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        </div>
        <button type="submit" className="settings-btn settings-btn-primary" disabled={busy}>{t('settings.account.saveProfile')}</button>
        {profileFeedback && <pre className="auth-admin-message" role={profileFeedback.failed ? 'alert' : 'status'}>{profileFeedback.message}</pre>}
      </form>
      <form className="settings-section" onSubmit={event => { event.preventDefault(); void changePassword(); }}>
        <h3 className="settings-section-title">{t('auth.changePassword')}</h3>
        <div className="form-fields">
          <label>
            {t('auth.currentPassword')}
            <input type="password" autoComplete="current-password" className="settings-input" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
          </label>
          <label>
            {t('auth.newPassword')}
            <input type="password" autoComplete="new-password" className="settings-input" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
          </label>
        </div>
        <div className="settings-btn-group">
          <button type="submit" className="settings-btn settings-btn-primary" disabled={busy || !currentPassword || !newPassword}>
            {t('auth.changePassword')}
          </button>
        </div>
        {passwordFeedback && <pre className="auth-admin-message" role={passwordFeedback.failed ? 'alert' : 'status'}>{passwordFeedback.message}</pre>}
      </form>
      {principal && (
        <AccountTOTPSettings
          key={principal.user.id}
          enabled={principal.user.totpEnabled === true}
          busy={busy}
          onBusyChange={onBusyChange}
        />
      )}
    </div>
  );
}
