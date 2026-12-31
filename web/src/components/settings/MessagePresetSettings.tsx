import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronDown, Cpu, MessageSquare, Plus, Terminal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { fetchAvailableAIProviderList } from '../../api/aiProviders';
import { useAuthPrincipal } from '../../auth';
import { useACPThoughtLevels } from '../../hooks/useACPThoughtLevels';
import type { AIProviderInfo } from '../../types';
import { aiProviderConfigurationLabels, modelDisplayName } from '../../utils/aiProviderDisplay';
import {
  cacheSavedMessagePresets,
  canReadMessagePresets,
  canWriteMessagePresets,
  findMessagePresetAIProvider,
  MESSAGE_PRESETS_URL,
  readMessagePresetsResponse,
  type MessagePreset,
} from '../../utils/messagePresets';
import { AIProviderPicker, ModelPicker, ThoughtLevelPicker } from '../AIProviderModelPicker';
import { AIProviderActionMenu } from './AIProviderDirectoryControls';
import '../FormControls.css';
import './MessagePresetSettings.css';

interface Props { onDirtyChange?: (dirty: boolean) => void; }

function newPreset(): MessagePreset {
  const suffix = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return { id: `preset-${suffix}`, name: '', content: '' };
}
type PresetConfigurationField = 'aiProviderId' | 'modelId' | 'thoughtLevel';

function PresetConfigurationFields({ preset, providers, disabled, canPreview, onChange }: {
  preset: MessagePreset;
  providers: AIProviderInfo[];
  disabled: boolean;
  canPreview: boolean;
  onChange: (fields: Partial<Pick<MessagePreset, PresetConfigurationField>>) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [previewThoughtLevels, setPreviewThoughtLevels] = useState(false);
  const [editingModelId, setEditingModelId] = useState(false);
  const provider = preset.aiProviderId ? findMessagePresetAIProvider(providers, preset.aiProviderId) : undefined;
  const pool = preset.aiProviderId ? (provider ? [provider] : []) : providers;
  const models = [...new Map(pool.flatMap(item => item.models?.availableModels ?? []).map(model => [model.modelId, model])).values()];
  const modelId = preset.modelId || provider?.models?.currentModelId || '';
  const canLink = Boolean(canPreview && !disabled && provider?.models && modelId);
  const linked = useACPThoughtLevels(provider?.type ?? '', modelId, canLink && previewThoughtLevels);
  const catalogLevels = pool.flatMap(item => !preset.modelId || !provider || modelId === item.models?.currentModelId
    ? item.thoughtLevels?.availableThoughtLevels ?? [] : []);
  const levels = linked.state?.availableThoughtLevels ?? [...new Map(catalogLevels.map(level => [level.id, level])).values()];
  const emptyLabel = t('settings.messagePresets.keepCurrent');
  const fields = {
    aiProviderId: t('groupChat.provider'),
    modelId: t('groupChat.model'),
    thoughtLevel: t('groupChat.thoughtLevel'),
  };
  const changeField = (field: PresetConfigurationField, value: string) => {
    if ((preset[field] ?? '') === value) return;
    if (field === 'aiProviderId') {
      onChange({ aiProviderId: value || undefined, modelId: undefined, thoughtLevel: undefined });
      setPreviewThoughtLevels(true);
    } else {
      onChange({ [field]: value || undefined });
    }
  };
  const propsFor = (field: PresetConfigurationField) => ({
    id: id + field,
    label: fields[field],
    value: preset[field] ?? '',
    disabled,
    emptyLabel,
    onChange: (value: string) => changeField(field, value),
  });
  const idInput = (field: PresetConfigurationField) => {
    const value = preset[field] ?? '';
    const isModel = field === 'modelId';
    return (
      <input id={id + field} className="settings-input" placeholder={emptyLabel}
        value={isModel && (disabled || !editingModelId) ? modelDisplayName(value) : value}
        readOnly={disabled} spellCheck={false} onChange={event => changeField(field, event.target.value)}
        onFocus={isModel ? () => setEditingModelId(true) : undefined}
        onBlur={isModel ? () => setEditingModelId(false) : undefined} />
    );
  };

  return (
    <div className="form-picker-fields preset-configuration">
      <div className="form-picker-field">
        <label htmlFor={id + 'aiProviderId'}>{fields.aiProviderId}</label>
        {providers.length ? <AIProviderPicker {...propsFor('aiProviderId')} aiProviders={providers} /> : idInput('aiProviderId')}
      </div>
      <div className="form-picker-field">
        <label htmlFor={id + 'modelId'}>{fields.modelId}</label>
        {models.length ? <ModelPicker {...propsFor('modelId')} models={models} /> : idInput('modelId')}
      </div>
      <div className="form-picker-field" onFocus={() => setPreviewThoughtLevels(true)}>
        <label htmlFor={id + 'thoughtLevel'}>{fields.thoughtLevel}</label>
        {levels.length || (canLink && !linked.state && !linked.error)
          ? <ThoughtLevelPicker {...propsFor('thoughtLevel')} levels={levels} />
          : idInput('thoughtLevel')}
      </div>
      {linked.error && <p className="settings-message error" role="alert">{linked.error}</p>}
    </div>
  );
}

export function MessagePresetSettings({ onDirtyChange }: Props) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const userId = principal?.user.id;
  const canRead = canReadMessagePresets(principal?.permissions);
  const canWrite = canWriteMessagePresets(principal?.permissions);
  const canReadAIProviders = principal?.permissions.includes('ai-provider.read') ?? false;
  const canPreview = principal?.permissions.includes('job.execute') ?? false;
  const [providers, setProviders] = useState<AIProviderInfo[]>([]);
  const [providerLoadError, setProviderLoadError] = useState('');
  const [messages, setMessages] = useState<MessagePreset[]>([]);
  const [revision, setRevision] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const listId = useId();
  const newPresetToFocus = useRef<string | null>(null);
  const canEdit = canWrite && !loading && !loadError && !saving;

  useEffect(() => {
    if (!canRead || !userId) return;
    const request = new AbortController();
    const load = async () => {
      setLoading(true);
      setLoadError('');
      try {
        const response = await fetch(MESSAGE_PRESETS_URL, { cache: 'no-store', signal: request.signal });
        const body = await readMessagePresetsResponse(response, 'GET');
        if (request.signal.aborted) return;
        setRevision(body.revision);
        setMessages(body.config.messages);
        setExpandedId(null);
        setDirty(false);
        setNotice(null);
      } catch (error) {
        if (!request.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => request.abort();
  }, [canRead, userId]);

  useEffect(() => {
    if (!canReadAIProviders) return;
    let cancelled = false;
    void fetchAvailableAIProviderList().then(({ aiProviders }) => {
      if (!cancelled) {
        setProviders(aiProviders);
        setProviderLoadError('');
      }
    }).catch(error => {
      if (!cancelled) setProviderLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => { cancelled = true; };
  }, [canReadAIProviders]);

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (notice?.kind !== 'success') return;
    const timer = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  const changeMessages = (next: MessagePreset[]) => {
    setMessages(next);
    setDirty(true);
    setNotice(null);
  };

  const addPreset = () => {
    const preset = newPreset();
    newPresetToFocus.current = preset.id;
    setExpandedId(preset.id);
    changeMessages([...messages, preset]);
  };

  const save = async () => {
    if (!canEdit || !dirty) return;
    setSaving(true);
    setNotice(null);
    try {
      const response = await fetch(MESSAGE_PRESETS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, messages }),
      });
      const body = await readMessagePresetsResponse(response, 'PUT');
      setRevision(body.revision);
      setMessages(body.config.messages);
      setDirty(false);
      setNotice({ kind: 'success', text: t('settings.messagePresets.saved') });
      await cacheSavedMessagePresets(userId, body.config.messages);
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

  const movePreset = (index: number, offset: number) => {
    const target = index + offset;
    const next = [...messages];
    [next[index], next[target]] = [next[target], next[index]];
    changeMessages(next);
  };

  const updatePreset = (index: number, fields: Partial<Omit<MessagePreset, 'id'>>) => {
    changeMessages(messages.map((item, i) => i === index ? { ...item, ...fields } : item));
  };

  const empty = messages.length === 0;
  const showFooter = canWrite && !loading && !loadError && (dirty || notice !== null);
  const addButton = (prominent: boolean) => (
    <button type="button" className={`settings-btn${prominent ? ' settings-btn-primary' : ''}`} onClick={addPreset} disabled={!canEdit}>
      <Plus size={15} aria-hidden="true" />{t('settings.messagePresets.add')}
    </button>
  );

  if (!canRead) return null;

  return (
    <div className="preset-settings" data-testid="message-preset-settings">
      {providerLoadError && <div className="settings-message error" role="alert">{providerLoadError}</div>}
      {loading && <div className="preset-empty" role="status">{t('common.loading')}</div>}
      {!loading && loadError && <div className="settings-message error" role="alert">{loadError}</div>}
      {!loading && !loadError && empty && (
        <div className="preset-empty">
          <MessageSquare size={20} aria-hidden="true" />
          <strong>{t('settings.messagePresets.empty')}</strong>
          {canWrite && addButton(true)}
        </div>
      )}
      {!loading && !loadError && !empty && (
        <>
          {canWrite && <div className="preset-toolbar">{addButton(false)}</div>}
          <div className="preset-list">
            {messages.map((item, index) => {
              const expanded = expandedId === item.id;
              const editorId = `${listId}-preset-${index}`;
              const preview = item.content.trim().replace(/\s+/g, ' ');
              const characters = Array.from(preview);
              const excerpt = characters.length > 160 ? `${characters.slice(0, 160).join('')}…` : preview;
              const title = item.name?.trim() || excerpt || t('settings.messagePresets.untitled');
              const provider = item.aiProviderId ? findMessagePresetAIProvider(providers, item.aiProviderId) : undefined;
              const { modelName, thoughtLevelName } = aiProviderConfigurationLabels(provider, item.modelId, item.thoughtLevel);
              const configuration = [provider?.display_name || item.aiProviderId, modelName, thoughtLevelName].filter(Boolean).join(' · ');
              const PresetIcon = preview.startsWith('/') ? Terminal : MessageSquare;

              return (
                <div className="preset-row" key={item.id}>
                  <div className="preset-row-heading">
                    <button type="button" className="preset-summary" aria-expanded={expanded} aria-controls={editorId}
                      onClick={() => setExpandedId(expanded ? null : item.id)}>
                      <span className="preset-summary-icon"><PresetIcon size={16} aria-hidden="true" /></span>
                      <span className="preset-summary-text">
                        <strong className="preset-title">{title}</strong>
                        {!expanded && excerpt && excerpt !== title && <span className="preset-preview">{excerpt}</span>}
                        {!expanded && configuration && (
                          <span className="preset-meta"><Cpu size={13} aria-hidden="true" /><span>{configuration}</span></span>
                        )}
                      </span>
                      <ChevronDown className="preset-chevron" size={15} aria-hidden="true" />
                    </button>
                    {canWrite && (
                      <AIProviderActionMenu label={t('settings.messagePresets.actionsFor', { name: title })}>
                        {index > 0 && (
                          <button type="button" disabled={!canEdit} onClick={() => movePreset(index, -1)}>
                            <ArrowUp size={14} aria-hidden="true" />{t('settings.agent.moveUp')}
                          </button>
                        )}
                        {index < messages.length - 1 && (
                          <button type="button" disabled={!canEdit} onClick={() => movePreset(index, 1)}>
                            <ArrowDown size={14} aria-hidden="true" />{t('settings.agent.moveDown')}
                          </button>
                        )}
                        <button type="button" className="ai-provider-destructive-action" disabled={!canEdit} onClick={() => {
                          if (expanded) setExpandedId(null);
                          changeMessages(messages.filter(entry => entry.id !== item.id));
                        }}>
                          <Trash2 size={14} aria-hidden="true" />{t('common.delete')}
                        </button>
                      </AIProviderActionMenu>
                    )}
                  </div>
                  <div className="preset-editor" id={editorId} hidden={!expanded}>
                    {expanded && (
                      <>
                        <input
                          ref={(input) => {
                            if (input && item.id === newPresetToFocus.current) {
                              newPresetToFocus.current = null;
                              input.focus();
                            }
                          }}
                          className="settings-input"
                          aria-label={t('settings.messagePresets.namePlaceholder')}
                          value={item.name || ''}
                          readOnly={!canWrite}
                          disabled={saving}
                          placeholder={t('settings.messagePresets.namePlaceholder')}
                          onChange={(event) => updatePreset(index, { name: event.target.value })}
                        />
                        <label className="form-field">
                          {t('settings.messagePresets.contentPlaceholder')}
                          <textarea className="settings-input" value={item.content} readOnly={!canWrite}
                            disabled={saving} rows={3} onChange={(event) => updatePreset(index, { content: event.target.value })} />
                        </label>
                        <PresetConfigurationFields preset={item} providers={providers} disabled={!canEdit} canPreview={canPreview}
                          onChange={fields => updatePreset(index, fields)} />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      {showFooter && (
        <footer className="preset-footer">
          {notice?.kind === 'error' && <div className="settings-message error" role="alert" tabIndex={0}>{notice.text}</div>}
          {dirty && (
            <div className="preset-footer-actions">
              <span>{t('settings.messagePresets.unsaved')}</span>
              <button type="button" className="settings-btn settings-btn-primary" onClick={() => void save()} disabled={!canEdit}>
                {saving ? t('common.saving') : t('common.save')}
              </button>
            </div>
          )}
          {notice?.kind === 'success' && (
            <div className="preset-success" role="status"><CheckCircle2 size={16} aria-hidden="true" />{notice.text}</div>
          )}
        </footer>
      )}
    </div>
  );
}
