import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { aiProviderEnvironmentPath, aiProviderSettingsPath, environmentQuery } from '../../api/executionEnvironments';
import { readAPIResponse } from '../../api/response';
import { useAuthPrincipal } from '../../auth';
import { AIProviderProxyBindingControl } from './AIProviderProxySettings';
import './ACPSettings.css';

interface EnvVar {
  key: string;
  value: string;
  enabled: boolean;
}

interface AIProviderOption {
  ai_provider_id: string;
  type: string;
  env_key: string;
  display_name: string;
  installed: boolean;
  cli_executable_env?: string;
  cli_executable?: string;
}

interface AIProviderCatalogOption {
  ai_provider_id: string;
  display_name: string;
  installed: boolean;
  cli_executable_env?: string;
  definition?: { bin?: string };
  historical_identifiers?: Array<{
    kind?: string;
    value?: string;
  }>;
}

type CLISource = 'installed' | 'bundled' | 'custom';

const BASE_DEFAULT_ENV_VARS: EnvVar[] = [
  { key: 'http_proxy', value: 'http://127.0.0.1:8890', enabled: false },
  { key: 'https_proxy', value: 'http://127.0.0.1:8890', enabled: false },
];

function cliSourceFor(aiProvider?: AIProviderOption) {
  if (!aiProvider?.cli_executable_env) return undefined;
  return { envKey: aiProvider.cli_executable_env, executable: aiProvider.cli_executable || aiProvider.ai_provider_id };
}

function defaultEnvVars(aiProvider: AIProviderOption): EnvVar[] {
  const defaults = BASE_DEFAULT_ENV_VARS.map((env) => ({ ...env }));
  const cliSource = cliSourceFor(aiProvider);
  if (cliSource) {
    defaults.unshift({ key: cliSource.envKey, value: '', enabled: false });
  }
  return defaults;
}

function mergeDefaultEnvVars(aiProvider: AIProviderOption, saved: EnvVar[]): EnvVar[] {
  const merged = saved.map((env) => ({ ...env }));
  const cliSource = cliSourceFor(aiProvider);
  if (cliSource && !merged.some((env) => env.key.trim() === cliSource.envKey)) {
    merged.unshift({ key: cliSource.envKey, value: '', enabled: false });
  }
  return merged;
}

export function ACPSettings({ environmentId }: { environmentId?: string }) {
  const { t } = useTranslation();
  const variablesHeadingId = useId();
  const principal = useAuthPrincipal();
  const canWrite = principal?.permissions.includes('config.write') ?? false;
  const [aiProviders, setAIProviders] = useState<AIProviderOption[]>([]);
  const [activeAIProvider, setActiveAIProvider] = useState('');
  const [envMap, setEnvMap] = useState<Record<string, EnvVar[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    setMessage(null);
    try {
      const remote = environmentId && environmentId !== 'local';
      const providersPath = remote ? `/api/v1/ai-provider/list?${environmentQuery(environmentId)}` : '/api/v1/ai-provider/list';
      const settingsPath = remote ? aiProviderEnvironmentPath('/env', environmentId) : '/api/v1/config/settings/get';
      const [aiProviderRes, catalogRes, settingsRes] = await Promise.all([
        fetch(providersPath, { signal }),
        fetch(aiProviderSettingsPath('/api/v1/ai-provider/catalog', environmentId), { signal }),
        fetch(settingsPath, { signal, cache: 'no-store' }),
      ]);
      const [aiProviderData, catalogData, settingsData] = await Promise.all([
        readAPIResponse(aiProviderRes),
        readAPIResponse(catalogRes),
        readAPIResponse(settingsRes),
      ]);

      if (signal.aborted) return;
      if (!Array.isArray(aiProviderData.ai_provider_list)) {
        throw new Error('AI Provider list response is missing ai_provider_list');
      }
      if (!settingsData.settings || typeof settingsData.settings !== 'object') {
        throw new Error('settings response is missing settings');
      }
      if (!Array.isArray(catalogData.aiProviders)) {
        throw new Error('AI Provider catalog response is missing AI Providers');
      }
      const aiProviderList = aiProviderData.ai_provider_list as Array<{ ai_provider_id: string; type: string; env_key?: string; display_name: string }>;
      const catalog = catalogData.aiProviders as AIProviderCatalogOption[];
      const catalogByIdentifier = new Map<string, AIProviderCatalogOption>();
      for (const aiProvider of catalog) {
        catalogByIdentifier.set(aiProvider.ai_provider_id, aiProvider);
        for (const identifier of aiProvider.historical_identifiers || []) {
          if (identifier.value) catalogByIdentifier.set(identifier.value, aiProvider);
        }
      }
      const acpAIProviders: AIProviderOption[] = aiProviderList.map((a) => ({
        ...(catalogByIdentifier.get(a.ai_provider_id)?.cli_executable_env
          ? { cli_executable_env: catalogByIdentifier.get(a.ai_provider_id)?.cli_executable_env }
          : {}),
        ...(catalogByIdentifier.get(a.ai_provider_id)?.definition?.bin
          ? { cli_executable: catalogByIdentifier.get(a.ai_provider_id)?.definition?.bin }
          : {}),
        ai_provider_id: a.ai_provider_id,
        type: a.type,
        env_key: a.env_key || a.type,
        display_name: a.display_name || catalogByIdentifier.get(a.ai_provider_id)?.display_name || a.ai_provider_id,
        installed: catalogByIdentifier.get(a.ai_provider_id)?.installed ?? true,
      }));

      const settings = settingsData.settings as { acp_env_vars?: Record<string, EnvVar[]> };
      const savedVars: Record<string, Array<{ key: string; value: string; enabled: boolean }>> =
        settings.acp_env_vars && typeof settings.acp_env_vars === 'object'
          ? settings.acp_env_vars
          : {};

      const newEnvMap: Record<string, EnvVar[]> = {};
      for (const aiProvider of acpAIProviders) {
        const envKey = aiProvider.env_key || aiProvider.type;
        const vars = savedVars[envKey] || savedVars[aiProvider.type];
        if (vars && vars.length > 0) {
          newEnvMap[envKey] = mergeDefaultEnvVars(aiProvider, vars.map((v) => ({
            key: v.key,
            value: v.value,
            enabled: v.enabled,
          })));
        } else {
          newEnvMap[envKey] = defaultEnvVars(aiProvider);
        }
      }

      for (const [envKey, vars] of Object.entries(savedVars).sort(([left], [right]) => left.localeCompare(right))) {
        if (!newEnvMap[envKey]) {
          const catalogAIProvider = catalogByIdentifier.get(envKey);
          const option = {
            ai_provider_id: catalogAIProvider?.ai_provider_id || envKey,
            type: catalogAIProvider?.ai_provider_id || envKey,
            env_key: envKey,
            display_name: catalogAIProvider?.display_name || envKey,
            installed: catalogAIProvider?.installed ?? false,
            cli_executable_env: catalogAIProvider?.cli_executable_env,
            cli_executable: catalogAIProvider?.definition?.bin,
          };
          acpAIProviders.push(option);
          newEnvMap[envKey] = mergeDefaultEnvVars(option, vars);
        }
      }

      setAIProviders(acpAIProviders);
      setEnvMap(newEnvMap);
      if (acpAIProviders.length > 0) {
        setActiveAIProvider(acpAIProviders[0].env_key);
      }
    } catch (err) {
      if (signal.aborted) return;
      setAIProviders([]);
      setActiveAIProvider('');
      setEnvMap({});
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [environmentId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData, loadAttempt]);

  const getEnvVars = (): EnvVar[] => envMap[activeAIProvider] || [{ key: '', value: '', enabled: true }];

  const updateEnvVars = (vars: EnvVar[]) => {
    setEnvMap((prev) => ({ ...prev, [activeAIProvider]: vars }));
  };

  const handleAdd = () => {
    updateEnvVars([...getEnvVars(), { key: '', value: '', enabled: true }]);
  };

  const handleRemove = (index: number) => {
    const updated = getEnvVars().filter((_, i) => i !== index);
    if (updated.length === 0) updated.push({ key: '', value: '', enabled: true });
    updateEnvVars(updated);
  };

  const handleChange = (index: number, field: 'key' | 'value', val: string) => {
    const updated = [...getEnvVars()];
    updated[index] = { ...updated[index], [field]: val };
    updateEnvVars(updated);
  };

  const handleToggle = (index: number) => {
    const updated = [...getEnvVars()];
    updated[index] = { ...updated[index], enabled: !updated[index].enabled };
    updateEnvVars(updated);
  };

  const handleCLISourceChange = (source: CLISource) => {
    const active = aiProviders.find((aiProvider) => aiProvider.env_key === activeAIProvider);
    const cliSource = cliSourceFor(active);
    if (!cliSource) return;
    const updated = [...getEnvVars()];
    const index = updated.findIndex((env) => env.key.trim() === cliSource.envKey);
    const existingValue = index >= 0 ? updated[index].value : '';
    const next = {
      key: cliSource.envKey,
      value: source === 'bundled'
        ? ''
        : source === 'custom' && !existingValue
          ? cliSource.executable
          : existingValue,
      enabled: source !== 'installed',
    };
    if (index >= 0) updated[index] = next;
    else updated.unshift(next);
    updateEnvVars(updated);
  };

  const handleSave = async () => {
    if (!canWrite || saving) return;
    setSaving(true);
    setMessage(null);

    try {
      const active = aiProviders.find((aiProvider) => aiProvider.env_key === activeAIProvider);
      if (!active) throw new Error(`AI Provider ${activeAIProvider} is not available`);
      const entries = getEnvVars()
        .filter((env) => env.key.trim())
        .map((env) => ({ key: env.key.trim(), value: env.value, enabled: env.enabled }));
      const res = await fetch(aiProviderEnvironmentPath(`/${encodeURIComponent(active.ai_provider_id)}/env`, environmentId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries }),
      });
      const data = await readAPIResponse(res);
      const warning = typeof data.warning === 'string' ? data.warning : '';
      setMessage({
        type: warning ? 'error' : 'success',
        text: warning ? `${t('common.saveSuccess')}\n${warning}` : t('common.saveSuccess'),
      });
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="account-settings"><p>{t('common.loading')}</p></div>;
  }

  if (loadError) {
    return (
      <div className="account-settings" data-testid="acp-settings-load-error">
        <section className="settings-section">
          <div className="settings-message error" role="alert">
            {t('common.loadFailed')}: {loadError}
          </div>
          <div className="settings-btn-group">
            <button className="settings-btn settings-btn-secondary" onClick={() => setLoadAttempt(attempt => attempt + 1)}>
              {t('common.retry')}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (aiProviders.length === 0) {
    return (
      <div className="account-settings">
        <section className="settings-section">
          <h3 className="settings-section-title">{t('settings.acp.sectionTitle')}</h3>
          <p className="settings-section-desc">
            {t('settings.acp.noAIProviders')}
          </p>
        </section>
      </div>
    );
  }

  const currentVars = getEnvVars();
  const currentAIProvider = aiProviders.find((aiProvider) => aiProvider.env_key === activeAIProvider);
  const cliSource = cliSourceFor(currentAIProvider);
  const cliSourceRadioName = `cli-source-${currentAIProvider?.ai_provider_id || activeAIProvider}`;
  const cliOverride = cliSource
    ? currentVars.find((env) => env.key.trim() === cliSource.envKey)
    : undefined;
  const currentCLISource: CLISource = !cliOverride?.enabled
    ? 'installed'
    : cliOverride.value === ''
      ? 'bundled'
      : 'custom';

  return (
    <div className="account-settings">
      <section className="settings-section">
        <h3 className="settings-section-title">{t('settings.acp.sectionTitle')}</h3>
        <p className="settings-section-desc">
          {t('settings.acp.sectionDesc')}
        </p>

        <div className="acp-ai-provider-tabs">
          {aiProviders.map((aiProvider) => (
            <button
              type="button"
              key={aiProvider.env_key}
              className={`acp-ai-provider-tab ${activeAIProvider === aiProvider.env_key ? 'active' : ''}`}
              onClick={() => { setActiveAIProvider(aiProvider.env_key); setMessage(null); }}
              disabled={saving}
              aria-pressed={activeAIProvider === aiProvider.env_key}
            >
              <span>{aiProvider.display_name}</span>
              {!aiProvider.installed && (
                <span className="acp-ai-provider-status">{t('settings.acp.uninstalled')}</span>
              )}
            </button>
          ))}
        </div>
      </section>

      {currentAIProvider && principal?.permissions.includes('config.read') && !principal.permissions.includes('system.manage') && (
        <AIProviderProxyBindingControl key={currentAIProvider.ai_provider_id} aiProviderID={currentAIProvider.ai_provider_id}
          canWrite={canWrite} environmentId={environmentId} />
      )}

      {cliSource && (
        <fieldset className="settings-section acp-cli-source" disabled={!canWrite || saving}>
          <legend>{t('settings.acp.cliSource.title')}</legend>
          <p>{t('settings.acp.cliSource.description', { executable: cliSource.executable })}</p>
          <div className="acp-cli-source-options">
            <label className={`acp-cli-source-option ${currentCLISource === 'installed' ? 'active' : ''}`}>
              <input
                type="radio"
                name={cliSourceRadioName}
                checked={currentCLISource === 'installed'}
                onChange={() => handleCLISourceChange('installed')}
              />
              <span>
                <strong>{t('settings.acp.cliSource.installed')}</strong>
                <small>{t('settings.acp.cliSource.installedDesc', { executable: cliSource.executable })}</small>
              </span>
            </label>
            <label className={`acp-cli-source-option ${currentCLISource === 'bundled' ? 'active' : ''}`}>
              <input
                type="radio"
                name={cliSourceRadioName}
                checked={currentCLISource === 'bundled'}
                onChange={() => handleCLISourceChange('bundled')}
              />
              <span>
                <strong>{t('settings.acp.cliSource.bundled')}</strong>
                <small>{t('settings.acp.cliSource.bundledDesc')}</small>
              </span>
            </label>
            <label className={`acp-cli-source-option ${currentCLISource === 'custom' ? 'active' : ''}`}>
              <input
                type="radio"
                name={cliSourceRadioName}
                checked={currentCLISource === 'custom'}
                onChange={() => handleCLISourceChange('custom')}
              />
              <span>
                <strong>{t('settings.acp.cliSource.custom')}</strong>
                <small>{t('settings.acp.cliSource.customDesc', { variable: cliSource.envKey })}</small>
              </span>
            </label>
          </div>
        </fieldset>
      )}

      <section className="settings-section acp-env-editor" aria-labelledby={variablesHeadingId}>
        <h3 className="settings-section-title" id={variablesHeadingId}>{t('settings.acp.variableList')}</h3>

        <div className="acp-env-list">
          {currentVars.map((env, index) => (
            <div key={index} className={`acp-env-row ${!env.enabled ? 'acp-env-disabled' : ''}`}>
              <label className="acp-env-toggle" title={env.enabled ? t('settings.acp.activeTooltip') : t('settings.acp.inactiveTooltip')}>
                <input
                  type="checkbox"
                  checked={env.enabled}
                  disabled={!canWrite || saving}
                  aria-label={env.enabled ? t('settings.acp.activeTooltip') : t('settings.acp.inactiveTooltip')}
                  onChange={() => handleToggle(index)}
                />
              </label>
              <input
                type="text"
                className="settings-input acp-env-key"
                value={env.key}
                readOnly={!canWrite || saving}
                onChange={(e) => handleChange(index, 'key', e.target.value)}
                aria-label={t('settings.acp.varKeyPlaceholder')}
                placeholder={t('settings.acp.varKeyPlaceholder')}
              />
              <span className="acp-env-eq" aria-hidden="true">=</span>
              <input
                type="text"
                className="settings-input acp-env-value"
                value={env.value}
                readOnly={!canWrite || saving}
                onChange={(e) => handleChange(index, 'value', e.target.value)}
                aria-label={t('settings.acp.varValuePlaceholder')}
                placeholder={t('settings.acp.varValuePlaceholder')}
              />
              {canWrite && <button
                type="button"
                className="settings-btn settings-btn-danger acp-env-remove"
                onClick={() => handleRemove(index)}
                title={t('common.delete')}
                aria-label={t('common.delete')}
                disabled={saving}
              >
                ✕
              </button>}
            </div>
          ))}
        </div>

        {canWrite && (
          <div className="acp-env-actions">
            <button type="button" className="settings-btn settings-btn-secondary" onClick={handleAdd} disabled={saving}>
              {t('settings.acp.addEnvVar')}
            </button>
            <button
              type="button"
              className="settings-btn settings-btn-primary"
              onClick={handleSave}
              disabled={saving}
              data-testid="acp-settings-save-button"
            >
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        )}

        {message && (
          <div className={`settings-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
            {message.text}
          </div>
        )}
      </section>
    </div>
  );
}
