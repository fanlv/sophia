import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readAPIResponse } from '../../api/response';

const END_HOOK_ENV_GROUPS = [
  {
    labelKey: 'settings.shellNotifications.endHookEnvShared',
    vars: ['$QUARTET_HOOK_SOURCE', '$QUARTET_JOB_TITLE', '$QUARTET_JOB_ID', '$QUARTET_LAST_ASSISTANT'],
  },
  {
    labelKey: 'settings.shellNotifications.endHookEnvGraph',
    vars: ['$QUARTET_RUN_ID', '$QUARTET_NODE_ID', '$QUARTET_NODE_TITLE', '$QUARTET_NODE_TYPE'],
  },
  {
    labelKey: 'settings.shellNotifications.endHookEnvChat',
    vars: [
      '$QUARTET_SESSION_ID',
      '$QUARTET_JOB_MODE',
      '$QUARTET_JOB_STATUS',
      '$QUARTET_RUN_OUTCOME',
      '$QUARTET_ERROR_MESSAGE',
      '$QUARTET_JOB_WATCHED',
    ],
  },
];

interface EndHookConfig {
  script: string;
  skipWhenWatched: boolean;
}

export function ShellNotificationSettings() {
  const { t } = useTranslation();
  const [script, setScript] = useState('');
  const [skipWhenWatched, setSkipWhenWatched] = useState(true);
  const [saved, setSaved] = useState<EndHookConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch('/api/v1/config/settings/get', {
          cache: 'no-store',
          signal: controller.signal,
        });
        const { settings } = await readAPIResponse<{
          settings: { end_hook_script?: string; end_hook_skip_when_watched?: boolean };
        }>(res);
        if (controller.signal.aborted) return;
        const loaded = {
          script: settings.end_hook_script ?? '',
          skipWhenWatched: settings.end_hook_skip_when_watched !== false,
        };
        setScript(loaded.script);
        setSkipWhenWatched(loaded.skipWhenWatched);
        setSaved(loaded);
      } catch (err) {
        if (!controller.signal.aborted) {
          setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, []);

  const hasChanges = saved !== null && (script !== saved.script || skipWhenWatched !== saved.skipWhenWatched);
  const handleSave = async () => {
    if (!saved || !hasChanges || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/v1/config/settings/general', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          end_hook_script: script !== saved.script ? script : undefined,
          end_hook_skip_when_watched: skipWhenWatched !== saved.skipWhenWatched ? skipWhenWatched : undefined,
        }),
      });
      await readAPIResponse(res);
      setSaved({ script, skipWhenWatched });
      setMessage({ type: 'success', text: t('common.saveSuccess') });
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="account-settings"><p role="status">{t('common.loading')}</p></div>;
  }

  return (
    <div className="account-settings">
      <section className="settings-section">
        <div className="settings-form-group">
          <label htmlFor="shell-end-hook-script" className="settings-label">
            {t('settings.shellNotifications.endHookScript')}
          </label>
          <textarea
            id="shell-end-hook-script"
            aria-describedby="shell-end-hook-script-hint"
            className="settings-input"
            value={script}
            onChange={(event) => {
              setScript(event.target.value);
              setMessage(null);
            }}
            placeholder={t('settings.shellNotifications.endHookScriptPlaceholder')}
            rows={6}
            style={{ fontFamily: 'monospace', resize: 'vertical' }}
            disabled={!saved}
          />
          <span className="settings-switch-desc" id="shell-end-hook-script-hint">
            {t('settings.shellNotifications.endHookScriptDesc')}
          </span>
          <label className="settings-check-row" data-testid="end-hook-skip-watched">
            <input
              type="checkbox"
              aria-describedby="shell-end-hook-skip-watched-hint"
              checked={skipWhenWatched}
              onChange={(event) => {
                setSkipWhenWatched(event.target.checked);
                setMessage(null);
              }}
              disabled={!saved}
            />
            <span>{t('settings.shellNotifications.endHookSkipWhenWatched')}</span>
          </label>
          <span className="settings-switch-desc" id="shell-end-hook-skip-watched-hint">
            {t('settings.shellNotifications.endHookSkipWhenWatchedDesc')}
          </span>
          <div className="settings-hook-doc" data-testid="end-hook-doc">
            <div className="settings-hook-doc-block">
              <span className="settings-hook-doc-title">{t('settings.shellNotifications.endHookTriggers')}</span>
              <ul className="settings-hook-doc-list">
                <li>{t('settings.shellNotifications.endHookTriggerGraph')}</li>
                <li>{t('settings.shellNotifications.endHookTriggerChat')}</li>
              </ul>
            </div>
            <div className="settings-hook-doc-block">
              <span className="settings-hook-doc-title">{t('settings.shellNotifications.endHookEnv')}</span>
              <ul className="settings-hook-doc-list">
                {END_HOOK_ENV_GROUPS.map((group) => (
                  <li key={group.labelKey}>
                    <span className="settings-hook-doc-tag">{t(group.labelKey)}</span>
                    <span className="settings-hook-doc-vars">
                      {group.vars.map((name) => (
                        <code key={name}>{name}</code>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
              <span className="settings-hook-doc-note">{t('settings.shellNotifications.endHookSourceNote')}</span>
            </div>
          </div>
        </div>

        {message && (
          <div className={'settings-message ' + message.type} role={message.type === 'error' ? 'alert' : 'status'}>
            {message.text}
          </div>
        )}

        <div className="settings-btn-group">
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            onClick={handleSave}
            disabled={saving || !hasChanges}
          >
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </section>
    </div>
  );
}
