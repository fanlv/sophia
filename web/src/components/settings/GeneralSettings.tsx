import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { readAPIResponse } from '../../api/response';
import { normalizeLanguage, saveLanguagePreference } from '../../utils/languagePreference';

interface GeneralSettingsProps {
  onSettingsChanged?: () => void;
}

export function GeneralSettings({ onSettingsChanged }: GeneralSettingsProps) {
  const { t, i18n } = useTranslation();
  const [avatarUrl, setAvatarUrl] = useState('');
  const [fileLinkOrigin, setFileLinkOrigin] = useState('');
  const savedFileLinkOrigin = useRef('');
  const [debugHandoffPrompts, setDebugHandoffPrompts] = useState(false);
  const savedDebugHandoffPrompts = useRef(false);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    fetchSettings();
  }, []);

  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/v1/config/settings/get', { cache: 'no-store' });
      const { settings } = await readAPIResponse<{
        settings: {
          avatar_url?: string;
          file_link_origin?: string;
          debug_handoff_prompts?: boolean;
        };
      }>(res);
      setAvatarUrl(settings.avatar_url ?? '');
      savedFileLinkOrigin.current = settings.file_link_origin ?? '';
      setFileLinkOrigin(savedFileLinkOrigin.current);
      savedDebugHandoffPrompts.current = settings.debug_handoff_prompts === true;
      setDebugHandoffPrompts(savedDebugHandoffPrompts.current);
      setHasLoaded(true);
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoading(false);
    }
  };

  // Language applies immediately (no Save button round trip) and is persisted
  // to the instance settings so every domain and device picks up the choice.
  const handleLanguageChange = async (value: string) => {
    const language = normalizeLanguage(value);
    if (!language) return;
    setMessage(null);
    await i18n.changeLanguage(language);
    try {
      await saveLanguagePreference(language);
      onSettingsChanged?.();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const origin = fileLinkOrigin.trim();
      const res = await fetch('/api/v1/config/settings/general', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          avatar_url: avatarUrl,
          file_link_origin: origin !== savedFileLinkOrigin.current ? origin : undefined,
          debug_handoff_prompts: debugHandoffPrompts !== savedDebugHandoffPrompts.current ? debugHandoffPrompts : undefined,
        }),
      });
      const { file_link_origin: savedOrigin } = await readAPIResponse<{ file_link_origin: string }>(res);
      savedFileLinkOrigin.current = savedOrigin;
      savedDebugHandoffPrompts.current = debugHandoffPrompts;
      setFileLinkOrigin((current) => current === fileLinkOrigin ? savedOrigin : current);
      setMessage({ type: 'success', text: t('common.saveSuccess') });
      onSettingsChanged?.();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="account-settings"><p>{t('common.loading')}</p></div>;
  }

  return (
    <div className="account-settings" data-testid="general-settings">
      <section className="settings-section">
        <h3 className="settings-section-title">{t('settings.general.sectionTitle')}</h3>

        <div className="form-fields general-options">
          <div>
            <label htmlFor="general-language" className="settings-label">{t('settings.general.language')}</label>
            <select
              id="general-language"
              className="settings-input"
              value={i18n.language.startsWith('zh') ? 'zh' : 'en'}
              onChange={(e) => void handleLanguageChange(e.target.value)}
              data-testid="settings-language-select"
            >
              <option value="en">English</option>
              <option value="zh">中文</option>
            </select>
            <span className="settings-switch-desc">
              {t('settings.general.languageDesc')}
            </span>
          </div>

          <div>
            <label htmlFor="general-avatar" className="settings-label">{t('settings.general.avatar')}</label>
            <input
              id="general-avatar" aria-describedby="general-avatar-hint"
              type="text"
              className="settings-input"
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://example.com/avatar.png"
            />
            <span className="settings-switch-desc" id="general-avatar-hint">
              {t('settings.general.avatarDesc')}
            </span>
          </div>
        </div>

        <div className="settings-form-group">
          <label htmlFor="general-file-link-origin" className="settings-label">{t('settings.general.fileLinkOrigin')}</label>
          <input
            id="general-file-link-origin"
            aria-describedby="general-file-link-origin-hint"
            type="url"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            className="settings-input"
            value={fileLinkOrigin}
            onChange={(e) => setFileLinkOrigin(e.target.value)}
            placeholder="https://example.com"
          />
          <span className="settings-switch-desc" id="general-file-link-origin-hint">
            {t('settings.general.fileLinkOriginDesc')}
          </span>
        </div>

        <div className="settings-form-group">
          <label className="settings-check-row">
            <input type="checkbox" checked={debugHandoffPrompts}
              aria-describedby="general-handoff-prompt-debug-hint" data-testid="handoff-prompt-debug-toggle"
              onChange={event => setDebugHandoffPrompts(event.target.checked)} />
            <span>{t('settings.general.debugHandoffPrompts')}</span>
          </label>
          <span className="settings-switch-desc" id="general-handoff-prompt-debug-hint">
            {t('settings.general.debugHandoffPromptsDesc')}
          </span>
        </div>

        {message && (
          <div className={`settings-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
            {message.text}
          </div>
        )}

        <div className="settings-btn-group">
          <button
            className="settings-btn settings-btn-primary"
            onClick={handleSave}
            disabled={saving || !hasLoaded}
            data-testid="settings-save-button"
          >
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </section>
    </div>
  );
}
