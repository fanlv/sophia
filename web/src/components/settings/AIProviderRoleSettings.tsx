import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { requestJSON } from '../../api/requestJSON';
import { useAuthPrincipal } from '../../auth';
import type { AgentSummary } from '../../types';

const settingsURL = '/api/v1/config/settings/agent-roles';
const legacySelection = ':legacy';
const roles = ['titleGeneration', 'groupReply', 'imSession'] as const;

type Role = typeof roles[number];
type AgentRoles = Partial<Record<Role, string>>;

interface RoleSettings {
  agentIds: AgentRoles;
  legacyRoles?: Role[];
}

function savedSelection(settings: RoleSettings, role: Role): string {
  return settings.agentIds[role] ?? (settings.legacyRoles?.includes(role) ? legacySelection : '');
}

export function AIProviderRoleSettings() {
  const { t } = useTranslation();
  const fieldId = useId();
  const canWrite = useAuthPrincipal()?.permissions.includes('config.write') === true;
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [settings, setSettings] = useState<RoleSettings>();
  const [updates, setUpdates] = useState<AgentRoles>({});
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string }>();

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      requestJSON<{ agents: AgentSummary[] }>('/api/v1/agent/list', options),
      requestJSON<RoleSettings>(settingsURL, options),
    ]).then(([list, current]) => {
      if (controller.signal.aborted) return;
      setAgents(list.agents);
      setSettings(current);
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => controller.abort();
  }, [retry]);

  function chooseAgent(role: Role, value: string, saved: string) {
    setUpdates(current => {
      const next = { ...current };
      if (value === saved) delete next[role];
      else next[role] = value;
      return next;
    });
    setMessage(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !settings || saving || !Object.keys(updates).length) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const result = await requestJSON<RoleSettings>(settingsURL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentIds: updates }),
      });
      setSettings(result);
      setUpdates({});
      setMessage({ type: 'success', text: t('common.saveSuccess') });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="account-settings" data-testid="ai-provider-role-settings">
      <section className="settings-section">
        <h3 className="settings-section-title">{t('settings.agentRoles.title')}</h3>
        {loadError ? (
          <>
            <pre className="settings-message error" role="alert">{loadError}</pre>
            <button type="button" className="settings-btn" onClick={() => {
              setLoadError('');
              setRetry(value => value + 1);
            }}>{t('common.retry')}</button>
          </>
        ) : !settings ? (
          <p role="status">{t('common.loading')}</p>
        ) : (
          <form onSubmit={save}>
            <p className="settings-switch-desc">{t('settings.agentRoles.description')}</p>
            <div className="form-picker-fields">
              {roles.map(role => {
                const saved = savedSelection(settings, role);
                const value = updates[role] ?? saved;
                const id = `${fieldId}-${role}`;
                const unavailable = value && value !== legacySelection && !agents.some(agent => agent.id === value);
                return (
                  <div className="form-picker-field" key={role}>
                    <label htmlFor={id}>{t(`settings.agentRoles.${role}`)}</label>
                    <select id={id} className="form-control" value={value} disabled={!canWrite || saving}
                      onChange={event => chooseAgent(role, event.target.value, saved)}>
                      <option value="">{t('common.notSet')}</option>
                      {saved === legacySelection && (
                        <option value={legacySelection}>{t('settings.agentRoles.legacy')}</option>
                      )}
                      {unavailable && (
                        <option value={value} disabled>{t('settings.agentRoles.unavailable', { id: value })}</option>
                      )}
                      {agents.map(agent => (
                        <option key={agent.id} value={agent.id} disabled={!agent.defaultAIProvider}>
                          {agent.defaultAIProvider
                            ? agent.title || agent.id
                            : t('settings.agentRoles.noProvider', { name: agent.title || agent.id })}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            {message && (
              <div className={`settings-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
                {message.text}
              </div>
            )}
            {canWrite && (
              <div className="settings-btn-group">
                <button type="submit" className="settings-btn settings-btn-primary"
                  disabled={saving || !Object.keys(updates).length} data-testid="ai-provider-role-save-button">
                  {saving ? t('common.saving') : t('common.save')}
                </button>
              </div>
            )}
          </form>
        )}
      </section>
    </div>
  );
}
