import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, ChevronRight, GripVertical, MessageSquare, Plus, Search, Terminal, Trash2, X } from 'lucide-react';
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

interface PresetDropTarget {
  id: string;
  edge: 'before' | 'after';
}

interface PresetDrag {
  id: string;
  pointerId: number;
  startY: number;
  x: number;
  y: number;
  frame: number;
  target?: PresetDropTarget | null;
}

function presetDropTarget(list: HTMLDivElement, drag: PresetDrag): PresetDropTarget | null {
  const row = document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>('[data-preset-id]');
  const id = row?.dataset.presetId;
  if (!id || id === drag.id || row?.parentElement !== list) return null;
  const { top, height } = row.getBoundingClientRect();
  return { id, edge: drag.y < top + height / 2 ? 'before' : 'after' };
}

function newPreset(): MessagePreset {
  const suffix = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return { id: `preset-${suffix}`, name: '', content: '' };
}

function presetSummary(preset: MessagePreset, untitled: string) {
  const preview = preset.content.trim().replace(/\s+/g, ' ');
  const characters = Array.from(preview);
  const excerpt = characters.length > 160 ? `${characters.slice(0, 160).join('')}…` : preview;
  return { title: preset.name?.trim() || excerpt || untitled, excerpt };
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
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [dragPreview, setDragPreview] = useState<{ id: string; target: PresetDropTarget | null } | null>(null);
  const [sortAnnouncement, setSortAnnouncement] = useState('');
  const editorId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<PresetDrag | null>(null);
  const gripToFocus = useRef<HTMLButtonElement | null>(null);
  const focusAfterNavigation = useRef<'editor' | 'name' | 'list' | null>(null);
  const canEdit = canWrite && !loading && !loadError && !saving;
  const search = query.trim().toLocaleLowerCase();
  const visibleMessages = search ? messages.filter(item =>
    item.name?.toLocaleLowerCase().includes(search) || item.content.toLocaleLowerCase().includes(search),
  ) : messages;
  const selected = messages.find(item => item.id === selectedId) ?? visibleMessages[0];
  const activeId = selected?.id;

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
        setQuery('');
        setSelectedId(null);
        setDetailOpen(false);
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
  useEffect(() => () => {
    if (dragRef.current) window.cancelAnimationFrame(dragRef.current.frame);
    dragRef.current = null;
  }, []);
  useLayoutEffect(() => {
    gripToFocus.current?.focus();
    gripToFocus.current = null;
  }, [messages]);
  useLayoutEffect(() => {
    if (editorScrollRef.current) editorScrollRef.current.scrollTop = 0;
  }, [activeId]);
  useLayoutEffect(() => {
    const target = focusAfterNavigation.current;
    focusAfterNavigation.current = null;
    if (!target) return;
    const row = listRef.current?.querySelector<HTMLButtonElement>('.preset-summary[aria-current]');
    const listVisible = Boolean(listRef.current?.getClientRects().length);
    if (target === 'name') {
      if (listVisible) row?.scrollIntoView({ block: 'nearest' });
      nameRef.current?.focus();
    } else if (target === 'list' && listVisible) {
      (row ?? searchRef.current)?.focus();
    } else if (target === 'editor' && !listVisible) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [activeId, detailOpen, messages]);

  const changeMessages = (next: MessagePreset[]) => {
    setMessages(next);
    setDirty(true);
    setNotice(null);
  };

  const addPreset = () => {
    const preset = newPreset();
    focusAfterNavigation.current = 'name';
    setQuery('');
    setSelectedId(preset.id);
    setDetailOpen(true);
    changeMessages([...messages, preset]);
  };

  const searchPresets = (value: string) => {
    setQuery(value);
    setSelectedId(null);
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

  const movePreset = (index: number, target: number, grip?: HTMLButtonElement) => {
    if (!canEdit || !messages[index] || !messages[target] || index === target) return;
    const next = [...messages];
    const [preset] = next.splice(index, 1);
    next.splice(target, 0, preset);
    if (activeId) setSelectedId(activeId);
    gripToFocus.current = grip ?? null;
    setSortAnnouncement(t('settings.messagePresets.moved', { position: target + 1, total: next.length }));
    changeMessages(next);
  };

  const moveVisiblePreset = (index: number, offset: number, grip?: HTMLButtonElement) => {
    const item = visibleMessages[index];
    const neighbor = visibleMessages[index + offset];
    if (!item || !neighbor) return;
    movePreset(messages.indexOf(item), messages.indexOf(neighbor), grip);
  };

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (!canEdit || !event.isPrimary || event.button !== 0 || dragRef.current) return;
    const { pointerId, clientX: x, clientY: y } = event;
    dragRef.current = { id, pointerId, x, y, startY: y, frame: 0 };
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(pointerId);
  };

  const trackDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.frame || Math.abs(drag.y - drag.startY) < 5) return;
    const list = listRef.current;
    if (!list) return;
    const scroller = list.parentElement;
    let previousFrameTime: number | undefined;
    const tick = (time: number) => {
      if (!list.isConnected) {
        endDrag(drag.pointerId);
        return;
      }
      const elapsed = Math.min(time - (previousFrameTime ?? time), 50);
      previousFrameTime = time;
      if (scroller) {
        const { top, bottom, left, right, height } = scroller.getBoundingClientRect();
        if (drag.x >= left && drag.x <= right && drag.y >= top && drag.y <= bottom) {
          const edge = Math.min(48, height / 4);
          const up = Math.max(0, top + edge - drag.y);
          const down = Math.max(0, drag.y - bottom + edge);
          if (up || down) scroller.scrollTop += (down - up) * elapsed / 50;
        }
      }
      const target = presetDropTarget(list, drag);
      if (drag.target === undefined || target?.id !== drag.target?.id || target?.edge !== drag.target?.edge) {
        drag.target = target;
        setDragPreview({ id: drag.id, target });
      }
      drag.frame = window.requestAnimationFrame(tick);
    };
    drag.frame = window.requestAnimationFrame(tick);
  };

  const endDrag = (pointerId: number) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== pointerId) return;
    window.cancelAnimationFrame(drag.frame);
    dragRef.current = null;
    setDragPreview(null);
    return drag;
  };

  const dropPreset = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = endDrag(event.pointerId);
    const list = listRef.current;
    if (!canEdit || !drag?.frame || !list) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const target = presetDropTarget(list, drag);
    if (!target) return;
    const from = messages.findIndex(item => item.id === drag.id);
    const to = messages.findIndex(item => item.id === target.id);
    if (from === -1 || to === -1) return;
    const insert = to + (target.edge === 'after' ? 1 : 0);
    movePreset(from, insert > from ? insert - 1 : insert);
  };

  const updatePreset = (id: string, fields: Partial<Omit<MessagePreset, 'id'>>) => {
    setSelectedId(id);
    changeMessages(messages.map(item => item.id === id ? { ...item, ...fields } : item));
  };

  const showGrip = canWrite && visibleMessages.length > 1;
  const showFooter = canWrite && !loading && !loadError && (dirty || notice !== null);
  const untitled = t('settings.messagePresets.untitled');
  const selectedTitle = selected ? presetSummary(selected, untitled).title : '';
  const selectedIndex = selected ? visibleMessages.indexOf(selected) : -1;
  const provider = selected?.aiProviderId ? findMessagePresetAIProvider(providers, selected.aiProviderId) : undefined;
  const { modelName, thoughtLevelName } = aiProviderConfigurationLabels(provider, selected?.modelId, selected?.thoughtLevel);
  const configuration = [provider?.display_name || selected?.aiProviderId, modelName, thoughtLevelName].filter(Boolean).join(' · ');
  const PresetIcon = selected?.content.trimStart().startsWith('/') ? Terminal : MessageSquare;

  const removeSelected = () => {
    if (!selected) return;
    focusAfterNavigation.current = 'list';
    setSelectedId((visibleMessages[selectedIndex + 1] ?? visibleMessages[selectedIndex - 1])?.id ?? null);
    setDetailOpen(false);
    changeMessages(messages.filter(item => item.id !== selected.id));
  };

  if (!canRead) return null;

  return (
    <div className="preset-settings" data-testid="message-preset-settings" data-detail-open={detailOpen && selected ? true : undefined}>
      {providerLoadError && <div className="settings-message error" role="alert">{providerLoadError}</div>}
      {loading && <div className="preset-empty" role="status">{t('common.loading')}</div>}
      {!loading && loadError && <div className="settings-message error" role="alert">{loadError}</div>}
      {!loading && !loadError && (
        <div className="preset-workspace">
          <section className="preset-library" aria-label={t('settings.tabs.messagePresets')}>
            <div className="preset-toolbar">
              <div className="preset-search">
                <Search size={15} aria-hidden="true" />
                <input ref={searchRef} type="search" className="settings-input" value={query}
                  aria-label={t('settings.messagePresets.search')} placeholder={t('settings.messagePresets.search')}
                  onChange={event => searchPresets(event.target.value)} />
                {query && (
                  <button type="button" aria-label={t('common.clearSearch')} title={t('common.clearSearch')} onClick={() => {
                    searchPresets('');
                    searchRef.current?.focus();
                  }}><X size={14} aria-hidden="true" /></button>
                )}
              </div>
              {canWrite && (
                <button type="button" className="settings-btn settings-btn-primary" onClick={addPreset} disabled={!canEdit}
                  aria-label={t('settings.messagePresets.add')} title={t('settings.messagePresets.add')}>
                  <Plus size={15} aria-hidden="true" />{t('common.add')}
                </button>
              )}
            </div>
            <div className="preset-list-scroll">
              <div className="preset-list" role="list" ref={listRef} data-dragging={dragPreview ? true : undefined}>
                {visibleMessages.map((item, index) => {
                  const { title, excerpt } = presetSummary(item, untitled);
                  const previewId = excerpt && excerpt !== title ? `${editorId}-${encodeURIComponent(item.id)}-preview` : undefined;
                  return (
                    <div className="preset-row" key={item.id} role="listitem" data-preset-id={item.id}
                      data-active={activeId === item.id ? true : undefined}
                      data-drag-source={dragPreview?.id === item.id ? true : undefined}
                      data-drop-edge={dragPreview?.target?.id === item.id ? dragPreview.target.edge : undefined}>
                      {showGrip && (
                        <button type="button" className="preset-drag-grip" disabled={!canEdit}
                          aria-label={t('settings.messagePresets.reorder', { name: title })}
                          title={t('settings.messagePresets.reorder', { name: title })} aria-keyshortcuts="ArrowUp ArrowDown"
                          onPointerDown={event => beginDrag(event, item.id)} onPointerMove={trackDrag} onPointerUp={dropPreset}
                          onLostPointerCapture={event => endDrag(event.pointerId)}
                          onKeyDown={event => {
                            if (event.key === 'Escape' && dragRef.current) {
                              event.preventDefault();
                              endDrag(dragRef.current.pointerId);
                            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                              event.preventDefault();
                              if (!dragRef.current) moveVisiblePreset(index, event.key === 'ArrowUp' ? -1 : 1, event.currentTarget);
                            }
                          }}>
                          <GripVertical size={16} aria-hidden="true" />
                        </button>
                      )}
                      <button type="button" className="preset-summary" aria-current={activeId === item.id ? true : undefined}
                        aria-label={title} aria-describedby={previewId} aria-controls={editorId} title={title} onClick={() => {
                          if (activeId !== item.id || !detailOpen) focusAfterNavigation.current = 'editor';
                          setSelectedId(item.id);
                          setDetailOpen(true);
                        }}>
                        <span className="preset-summary-text">
                          <strong className="preset-title">{title}</strong>
                          {previewId && <span className="preset-preview" id={previewId}>{excerpt}</span>}
                        </span>
                        <ChevronRight className="preset-chevron" size={15} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
              {!visibleMessages.length && (
                <div className="preset-empty" role="status">
                  {search ? <Search size={20} aria-hidden="true" /> : <MessageSquare size={20} aria-hidden="true" />}
                  <strong>{t(search ? 'settings.messagePresets.noMatches' : 'settings.messagePresets.empty')}</strong>
                </div>
              )}
            </div>
          </section>
          <section className="preset-detail" id={editorId} aria-labelledby={`${editorId}-title`}>
            {selected ? (
              <>
                <header className="preset-detail-header">
                  <button type="button" className="settings-btn preset-back" aria-label={t('settings.messagePresets.backToList')}
                    title={t('settings.messagePresets.backToList')} onClick={() => {
                      focusAfterNavigation.current = 'list';
                      setDetailOpen(false);
                    }}><ArrowLeft size={17} aria-hidden="true" /></button>
                  <span className="preset-detail-icon"><PresetIcon size={17} aria-hidden="true" /></span>
                  <div className="preset-detail-heading">
                    <h2 id={`${editorId}-title`} ref={headingRef} tabIndex={-1} title={selectedTitle}>{selectedTitle}</h2>
                    {configuration && <span className="preset-meta" title={configuration}>{configuration}</span>}
                  </div>
                  {canWrite && (
                    <AIProviderActionMenu key={selected.id} label={t('settings.messagePresets.actionsFor', { name: selectedTitle })}>
                      {selectedIndex > 0 && (
                        <button type="button" disabled={!canEdit} onClick={() => moveVisiblePreset(selectedIndex, -1)}>
                          <ArrowUp size={14} aria-hidden="true" />{t('settings.agent.moveUp')}
                        </button>
                      )}
                      {selectedIndex >= 0 && selectedIndex < visibleMessages.length - 1 && (
                        <button type="button" disabled={!canEdit} onClick={() => moveVisiblePreset(selectedIndex, 1)}>
                          <ArrowDown size={14} aria-hidden="true" />{t('settings.agent.moveDown')}
                        </button>
                      )}
                      <button type="button" className="ai-provider-destructive-action" disabled={!canEdit} onClick={removeSelected}>
                        <Trash2 size={14} aria-hidden="true" />{t('common.delete')}
                      </button>
                    </AIProviderActionMenu>
                  )}
                </header>
                <div className="preset-editor-scroll" ref={editorScrollRef}>
                  <div className="preset-editor" key={selected.id}>
                    <label className="form-field">
                      {t('settings.messagePresets.namePlaceholder')}
                      <input ref={nameRef} className="settings-input" value={selected.name || ''} readOnly={!canWrite}
                        disabled={saving} onChange={event => updatePreset(selected.id, { name: event.target.value })} />
                    </label>
                    <label className="form-field">
                      {t('settings.messagePresets.contentPlaceholder')}
                      <textarea className="settings-input" value={selected.content} readOnly={!canWrite}
                        disabled={saving} rows={8} onChange={event => updatePreset(selected.id, { content: event.target.value })} />
                    </label>
                    <PresetConfigurationFields preset={selected} providers={providers} disabled={!canEdit} canPreview={canPreview}
                      onChange={fields => updatePreset(selected.id, fields)} />
                  </div>
                </div>
              </>
            ) : (
              <div className="preset-empty">
                <MessageSquare size={24} aria-hidden="true" />
                <strong id={`${editorId}-title`}>{t('settings.messagePresets.select')}</strong>
              </div>
            )}
          </section>
          <span className="preset-sort-announcement" role="status">{sortAnnouncement}</span>
        </div>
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
