import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronRight, CornerDownRight, Cpu, Folder, FolderOpen, ImagePlus,
  Pencil, Plus, Server, SlidersHorizontal, Star, Trash2, UserRound, UserRoundCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { useACPThoughtLevels } from '../../hooks/useACPThoughtLevels';
import { AIProviderPicker, ModelPicker, ThoughtLevelPicker } from '../AIProviderModelPicker';
import { ChoicePicker } from '../ChoicePicker';
import { requestJSON } from '../../api/requestJSON';
import { AgentAvatar } from '../AgentAvatar';
import { ConfirmDialog } from '../ConfirmDialog';
import { DirPicker } from '../DirPicker';
import { fetchAIProviderList } from '../../api/aiProviders';
import { isWorkdirTemplate, resolveAgentWorkdir } from '../../api/agentWorkdir';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { ExecutionEnvironmentPicker } from '../ExecutionEnvironmentPicker';
import { FormDialog } from '../FormDialog';
import { AIProviderActionMenu } from './AIProviderDirectoryControls';
import type { AIProviderInfo, AgentRecord } from '../../types';
import { modelDisplayName } from '../../utils/aiProviderDisplay';
import {
  registerAgentPrefs,
  registerAgentColors,
  agentColor,
  type AgentPrefs,
} from '../../utils/agent';
import './AgentsSettings.css';

type AgentItem = AgentRecord;
type AgentSettings = AgentItem & { instructions: string };

async function readResponseError(res: Response) {
  const body = await res.text().catch((err) => String(err));
  return body || `HTTP ${res.status} ${res.statusText}`;
}

export function AgentsSettings() {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canWrite = principal?.permissions.includes('config.write') === true;
  const canReadProviders = principal?.permissions.includes('ai-provider.read') === true;
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [formState, setFormState] = useState<{ mode: 'closed' } | { mode: 'create' } | { mode: 'edit'; ws: AgentSettings }>({ mode: 'closed' });
  const [deleteConfirm, setDeleteConfirm] = useState<AgentItem | null>(null);
  const [aiProviders, setAIProviders] = useState<AIProviderInfo[]>([]);
  const [organizing, setOrganizing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  const applyAgentList = useCallback((list: AgentItem[]) => {
    registerAgentColors(list);
    setAgents(list);
    for (const ws of list) {
      try { localStorage.setItem(`agent_${ws.id}`, JSON.stringify(ws)); } catch { /* ignore */ }
    }
    window.dispatchEvent(new CustomEvent('quartet:agent-list-updated', { detail: list }));
  }, []);

  const refresh = useCallback(async () => {
    setError('');
    try {
      const res = await fetch('/api/v1/agent/list');
      if (!res.ok) throw new Error(await readResponseError(res));
      const data = await res.json() as { agents: AgentItem[]; warnings?: string[] };
      applyAgentList(data.agents);
      setWarnings(data.warnings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [applyAgentList]);

  const openAgent = async (id: string) => {
    setOpening(true);
    setError('');
    try {
      const res = await fetch(`/api/v1/agent/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(await readResponseError(res));
      setFormState({ mode: 'edit', ws: await res.json() as AgentSettings });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!canReadProviders) return;
    const controller = new AbortController();
    void fetchAIProviderList('local', controller.signal).then(({ aiProviders }) => {
      if (!controller.signal.aborted) setAIProviders(aiProviders);
    }).catch(() => {});
    return () => controller.abort();
  }, [canReadProviders]);

  const handleFavorite = useCallback(async (ws: AgentItem) => {
    if (organizing) return;
    setOrganizing(true);
    try {
      const res = await fetch(`/api/v1/agent/${encodeURIComponent(ws.id)}/favorite`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favorite: !ws.favorite }),
      });
      if (!res.ok) {
        alert(`${t('settings.agent.favoriteFailed')}: ${await readResponseError(res)}`);
        return;
      }
      const data = await res.json();
      applyAgentList(data.agents as AgentItem[]);
    } catch (err) {
      alert(`${t('settings.agent.favoriteFailed')}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOrganizing(false);
    }
  }, [applyAgentList, organizing, t]);

  const handleSetMain = async (agent: AgentItem) => {
    if (organizing) return;
    setOrganizing(true);
    setError('');
    try {
      const res = await fetch(`/api/v1/agent/${encodeURIComponent(agent.id)}/main`, { method: 'PUT' });
      if (!res.ok) throw new Error(await readResponseError(res));
      const data = await res.json() as { agents: AgentItem[]; warnings?: string[] };
      applyAgentList(data.agents);
      setWarnings(data.warnings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOrganizing(false);
    }
  };

  const handleMove = useCallback(async (id: string, direction: -1 | 1) => {
    if (organizing) return;
    const index = agents.findIndex(item => item.id === id);
    const targetIndex = index + direction;
    const ws = agents[index];
    const target = agents[targetIndex];
    if (!ws || !target || ws.isMain || target.isMain || ws.favorite !== target.favorite) return;

    const reordered = agents.slice();
    [reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]];
    setOrganizing(true);
    try {
      const res = await fetch('/api/v1/agent/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentIds: reordered.map((item) => item.id) }),
      });
      if (!res.ok) {
        alert(`${t('settings.agent.orderFailed')}: ${await readResponseError(res)}`);
        return;
      }
      const data = await res.json();
      applyAgentList(data.agents as AgentItem[]);
    } catch (err) {
      alert(`${t('settings.agent.orderFailed')}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOrganizing(false);
    }
  }, [applyAgentList, organizing, t, agents]);

  const handleDelete = useCallback(async () => {
    if (!deleteConfirm) return;
    const id = deleteConfirm.id;
    setDeleteConfirm(null);
    try {
      const res = await fetch(`/api/v1/agent/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        alert(`${t('settings.agent.deleteFailed')}: ${await readResponseError(res)}`);
        return;
      }
      try { localStorage.removeItem(`agent_${id}`); } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('quartet:agent-deleted', { detail: { id } }));
      void refresh();
    } catch (err) {
      alert(`${t('settings.agent.deleteFailed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [deleteConfirm, refresh, t]);

  return (
    <div className="ws-settings">
      <div className="ws-settings-header">
        <h3>{t('settings.agent.title')}</h3>
        {canWrite && (
          <button className="timer-button timer-button-primary" disabled={opening} onClick={() => setFormState({ mode: 'create' })}>
            <Plus size={14} aria-hidden="true" />
            {t('settings.agent.createAgent')}
          </button>
        )}
      </div>
      {error && <p role="alert" className="ws-form-error">{error}</p>}
      {warnings.map((warning) => <p key={warning} className="ws-form-error">{warning}</p>)}

      {loading ? (
        <div className="ws-settings-empty">{t('common.loading')}</div>
      ) : agents.length === 0 ? (
        <div className="ws-settings-empty">{t('settings.agent.noAgents')}</div>
      ) : (
        <div className="ws-settings-list">
          {agents.map((ws, index) => {
            const name = ws.title || ws.id;
            const isMain = ws.isMain === true;
            const canMoveUp = !isMain && index > 0 && !agents[index - 1].isMain && agents[index - 1].favorite === ws.favorite;
            const canMoveDown = !isMain && index < agents.length - 1 && !agents[index + 1].isMain && agents[index + 1].favorite === ws.favorite;
            const workdir = ws.workdir || ws.workdirTemplate || t('settings.agent.noWorkdir');
            const providerId = ws.defaultAIProvider;
            const provider = aiProviders.find(item => item.ai_provider_id === providerId || item.type === providerId)?.display_name || providerId;
            const model = modelDisplayName(ws.defaultModel);
            const defaults = provider || model
              ? t('settings.agent.defaultPrefs', { aiProvider: provider || '—', model: model || '—' }) : '';
            const favoriteLabel = ws.favorite ? t('settings.agent.unfavorite') : t('settings.agent.favorite');
            return (
              <div key={ws.id} className="ws-settings-row" data-main={isMain || undefined} data-can-write={canWrite || undefined}>
                <button type="button" className="ws-settings-row-content" disabled={opening} onClick={() => void openAgent(ws.id)}>
                  <AgentAvatar name={name} avatarUrl={ws.avatarUrl} color={agentColor(ws)} size={38} />
                  <span className="ws-settings-row-main">
                    <span className="ws-settings-row-title">
                      <span>{name}</span>
                      {isMain && <span className="ws-settings-row-badge">{t('settings.agent.defaultBadge')}</span>}
                    </span>
                    {ws.description && <span className="ws-settings-row-description">{ws.description}</span>}
                    <span className="ws-settings-row-metadata">
                      <span className="ws-settings-row-meta">
                        <Folder size={13} aria-hidden="true" />
                        <span className="ws-settings-row-path" title={workdir}>{workdir}</span>
                      </span>
                      {defaults && <span className="ws-settings-row-meta">
                        <Cpu size={13} aria-hidden="true" />
                        <span>{defaults}</span>
                      </span>}
                    </span>
                  </span>
                  {!canWrite && <ChevronRight className="ws-settings-row-chevron" size={15} aria-hidden="true" />}
                </button>
                {canWrite && <div className="ws-settings-row-tools">
                  <button
                    type="button"
                    className="ws-settings-favorite"
                    data-favorite={ws.favorite || undefined}
                    onClick={() => void handleFavorite(ws)}
                    disabled={organizing}
                    aria-label={favoriteLabel}
                    title={favoriteLabel}
                  ><Star size={16} fill={ws.favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button>
                  <AIProviderActionMenu label={t('settings.agent.moreActions', { name })}>
                    <button type="button" disabled={opening} onClick={() => void openAgent(ws.id)}>
                      <Pencil size={14} aria-hidden="true" /> {t('common.edit')}
                    </button>
                    {canMoveUp && <button type="button" disabled={organizing} onClick={() => void handleMove(ws.id, -1)}>
                      <ArrowUp size={14} aria-hidden="true" /> {t('settings.agent.moveUp')}
                    </button>}
                    {canMoveDown && <button type="button" disabled={organizing} onClick={() => void handleMove(ws.id, 1)}>
                      <ArrowDown size={14} aria-hidden="true" /> {t('settings.agent.moveDown')}
                    </button>}
                    {!isMain && <>
                      <button type="button" disabled={organizing} onClick={() => void handleSetMain(ws)}>
                        <UserRoundCheck size={14} aria-hidden="true" /> {t('settings.agent.setMain')}
                      </button>
                      <button type="button" className="ai-provider-destructive-action" disabled={organizing} onClick={() => setDeleteConfirm(ws)}>
                        <Trash2 size={14} aria-hidden="true" /> {t('common.delete')}
                      </button>
                    </>}
                  </AIProviderActionMenu>
                </div>}
              </div>
            );
          })}
        </div>
      )}

      {formState.mode !== 'closed' && (
        <AgentFormModal
          mode={formState.mode}
          initial={formState.mode === 'edit' ? formState.ws : undefined}
          canReadProviders={canReadProviders}
          canWrite={canWrite}
          onClose={() => setFormState({ mode: 'closed' })}
          onSaved={() => { setFormState({ mode: 'closed' }); void refresh(); }}
        />
      )}

      {deleteConfirm && (
        <ConfirmDialog
          title={t('settings.agent.deleteAgent')}
          message={t('settings.agent.deleteConfirm', { title: deleteConfirm.title || deleteConfirm.id })}
          confirmLabel={t('common.delete')}
          destructive
          onClose={() => setDeleteConfirm(null)}
          onConfirm={handleDelete}
        />
      )}
    </div>
  );
}

// ---- Form modal ----

interface FormProps {
  mode: 'create' | 'edit';
  initial?: AgentSettings;
  canReadProviders: boolean;
  canWrite: boolean;
  onClose: () => void;
  onSaved: () => void;
}

function isProviderValidating(provider: AIProviderInfo) {
  return provider.availability === 'pending_validation' || provider.availability === 'validating';
}

function AgentFormModal({ mode, initial, canReadProviders, canWrite, onClose, onSaved }: FormProps) {
  const { t } = useTranslation();
  const [environmentId, setEnvironmentId] = useState(initial?.environmentId || 'local');
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [catalog, setCatalog] = useState<{
    environmentId: string; items: AIProviderInfo[]; jobEnable?: boolean; validating?: boolean; error?: string;
  }>();
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [title, setTitle] = useState(initial?.title || '');
  const [description, setDescription] = useState(initial?.description || '');
  const initialWorkdir = initial?.workdirTemplate ?? initial?.workdir ?? '';
  const [workdir, setWorkdir] = useState(initialWorkdir);
  const [baselineWorkdir, setBaselineWorkdir] = useState(initialWorkdir);
  const [workdirPreview, setWorkdirPreview] = useState<{ environmentId: string; input: string; workdir?: string; error?: string }>();
  const [showDirPicker, setShowDirPicker] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const avatarInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [prefs, setPrefs] = useState<AgentPrefs>(() => ({
    defaultAIProvider: initial?.defaultAIProvider,
    defaultModel: initial?.defaultModel,
  }));
  const [thoughtLevel, setThoughtLevel] = useState(initial?.defaultThoughtLevel || '');
  const [projectId, setProjectId] = useState(initial?.manusProjectId || '');
  const [instructions, setInstructions] = useState(initial?.instructions || '');
  const [avatarDataUrl, setAvatarDataUrl] = useState<string>();
  const [readingAvatar, setReadingAvatar] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(setEnvironments).catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!canReadProviders) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async (attempt: number) => {
      try {
        const { aiProviders, jobEnable } = await fetchAIProviderList(environmentId, controller.signal);
        if (controller.signal.aborted) return;
        const validating = attempt < 15 && aiProviders.some(isProviderValidating);
        setCatalog({ environmentId, items: aiProviders, jobEnable, validating });
        if (validating) timer = window.setTimeout(() => void load(attempt + 1), 2000);
      } catch (error) {
        if (!controller.signal.aborted) setCatalog({ environmentId, items: [], error: String(error) });
      }
    };
    void load(1);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canReadProviders, catalogRefresh, environmentId]);

  // Prefill the workdir picker for new agents with the backend's
  // canonical default (FileManager UserHomeDir → $HOME → temp dir). Skipped in
  // edit mode and skipped if the user has already typed something before
  // the request resolves.
  useEffect(() => {
    if (mode !== 'create' || environmentId !== 'local') return;
    let cancelled = false;
    fetch('/api/v1/agent/default-workdir')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || typeof data.workdir !== 'string') return;
        setWorkdir((current) => (current ? current : data.workdir));
        setBaselineWorkdir((current) => (current ? current : data.workdir));
      })
      .catch(() => {
        // Non-fatal: fall back to an empty input, which the user can fill manually.
      });
    return () => {
      cancelled = true;
    };
  }, [mode, environmentId]);

  const workdirInput = workdir.trim();
  const dynamicWorkdir = workdirInput === initialWorkdir ? !!initial?.workdirTemplate : isWorkdirTemplate(workdirInput);
  const sameWorkdir = environmentId === (initial?.environmentId || 'local') && workdirInput === initialWorkdir;
  const preview = workdirPreview?.environmentId === environmentId && workdirPreview.input === workdirInput ? workdirPreview : undefined;
  const resolvedWorkdir = sameWorkdir ? initial?.workdir : preview?.workdir;
  const workdirError = sameWorkdir ? initial?.workdirError : preview?.error;

  useEffect(() => {
    if (!canWrite || !dynamicWorkdir || sameWorkdir) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void resolveAgentWorkdir(environmentId, { workdir: workdirInput }, controller.signal)
        .then(({ workdir }) => {
          if (!controller.signal.aborted) setWorkdirPreview({ environmentId, input: workdirInput, workdir });
        }).catch(error => {
          if (!controller.signal.aborted) setWorkdirPreview({ environmentId, input: workdirInput, error: error instanceof Error ? error.message : String(error) });
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canWrite, dynamicWorkdir, environmentId, sameWorkdir, workdirInput]);

  const isDirty =
    title !== (initial?.title || '') ||
    description !== (initial?.description || '') ||
    environmentId !== (initial?.environmentId || 'local') ||
    workdir !== baselineWorkdir ||
    (prefs.defaultAIProvider || '') !== (initial?.defaultAIProvider || '') ||
    (prefs.defaultModel || '') !== (initial?.defaultModel || '') ||
    thoughtLevel !== (initial?.defaultThoughtLevel || '') ||
    projectId !== (initial?.manusProjectId || '') ||
    instructions !== (initial?.instructions || '') ||
    avatarDataUrl !== undefined;

  const requestClose = () => {
    if (isDirty) setShowDiscardConfirm(true);
    else onClose();
  };

  const isMain = initial?.isMain === true;

  const activeCatalog = canReadProviders && catalog?.environmentId === environmentId ? catalog : undefined;
  const availableProviders = activeCatalog?.items.filter(provider => provider.available) ?? [];
  const selectedAIProviderInfo = activeCatalog?.items.find(provider =>
    provider.ai_provider_id === prefs.defaultAIProvider || provider.type === prefs.defaultAIProvider);
  const availableModels = selectedAIProviderInfo?.models?.availableModels || [];
  const providerValue = selectedAIProviderInfo?.ai_provider_id || prefs.defaultAIProvider || '';
  const modelValue = prefs.defaultModel || '';
  const canEdit = canWrite && !saving;
  const catalogLoading = canReadProviders && (!activeCatalog || activeCatalog.validating);
  const canEditProvider = canEdit && canReadProviders && (!catalogLoading || availableProviders.length > 0);
  const canEditModel = canEditProvider && !(activeCatalog?.validating && selectedAIProviderInfo && isProviderValidating(selectedAIProviderInfo));
  const providerDefaultModel = selectedAIProviderInfo?.providerDefaultModelId || '';
  const thoughtModel = modelValue || providerDefaultModel;
  const cachedThought = thoughtModel === providerDefaultModel ? selectedAIProviderInfo?.thoughtLevels ?? null : null;
  const thought = useACPThoughtLevels(
    selectedAIProviderInfo?.type || '',
    thoughtModel,
    canWrite && !!activeCatalog?.jobEnable && selectedAIProviderInfo?.available === true,
    cachedThought,
    environmentId === 'local' ? undefined : environmentId,
  );
  const thoughtOptions = (thought.state ?? cachedThought)?.availableThoughtLevels ?? [];

  const canSave = canWrite && title.trim() && (environmentId === 'local' || workdir.trim()) && !saving && !readingAvatar;
  const avatarUrl = avatarDataUrl ?? initial?.avatarUrl;

  const readAvatar = (file: File | undefined) => {
    if (!file) return;
    setReadingAvatar(true);
    setError('');
    const reader = new FileReader();
    reader.onload = () => {
      setAvatarDataUrl(String(reader.result));
      setReadingAvatar(false);
    };
    reader.onerror = () => {
      setError(reader.error?.message || t('settings.agent.avatarReadError'));
      setReadingAvatar(false);
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      const body = {
        title: title.trim(),
        description: description.trim(),
        environmentId,
        workdir: workdir.trim(),
        defaultAIProvider: prefs.defaultAIProvider || '',
        defaultModel: prefs.defaultModel || '',
        defaultThoughtLevel: thoughtLevel,
        manusProjectId: projectId,
        instructions,
        avatarBase64: avatarDataUrl?.split(',', 2).at(1) ?? avatarDataUrl,
        expectedVersion: initial?.version,
      };
      const url = initial ? `/api/v1/agent/${encodeURIComponent(initial.id)}` : '/api/v1/agent/create';
      const res = await fetch(url, {
        method: mode === 'edit' ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(await readResponseError(res));
      }
      const { instructions: _instructions, ...saved } = await res.json() as AgentSettings;
      registerAgentPrefs(saved.id, saved);
      try {
        localStorage.removeItem(`agentPrefs_${saved.id}`);
        localStorage.setItem(`agent_${saved.id}`, JSON.stringify(saved));
      } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('quartet:agent-updated', { detail: saved }));
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <FormDialog
        title={canWrite ? t(mode === 'edit' ? 'settings.agent.formEdit' : 'settings.agent.formCreate') : t('settings.agent.title')}
        busy={saving}
        onClose={requestClose}
        onSubmit={event => { event.preventDefault(); void handleSave(); }}
        initialFocus={mode === 'create' && canWrite ? nameInput : undefined}
        actions={
          <>
            {error && <div role="alert" className="ws-form-error ws-form-save-error" tabIndex={0}>{error}</div>}
            <button type="button" className="timer-button" onClick={requestClose} disabled={saving}>
              {t(canWrite ? 'common.cancel' : 'common.close')}
            </button>
            {canWrite && <button type="submit" className="timer-button timer-button-primary" disabled={!canSave}>
              {saving ? t('common.saving') : t(mode === 'edit' ? 'common.save' : 'common.create')}
            </button>}
          </>
        }
      >
        <fieldset className="ws-form-fields" disabled={!canEdit}>
          <fieldset className="form-section ws-form-section">
            <legend>
              <UserRound size={15} aria-hidden="true" />
              {t('settings.agent.formBasics')}
              {isMain && <span className="ws-settings-row-badge">{t('settings.agent.defaultBadge')}</span>}
            </legend>
            <div className="ws-form-identity">
              <div className="ws-form-field">
                <span className="ws-form-label">{t('settings.agent.avatar')}</span>
                <div className="ws-form-avatar">
                  {canWrite ? <>
                    <input ref={avatarInput} id="agent-avatar-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp"
                      hidden disabled={readingAvatar} onChange={(event) => {
                        readAvatar(event.currentTarget.files?.[0]);
                        event.currentTarget.value = '';
                      }} />
                    <button type="button" className="ws-form-choose-avatar" disabled={readingAvatar}
                      aria-label={t('settings.agent.chooseAvatar')} title={t('settings.agent.chooseAvatar')}
                      onClick={() => avatarInput.current?.click()}>
                      <AgentAvatar name={title} avatarUrl={avatarUrl} color={initial?.color} size={44} />
                      <span className="ws-form-avatar-mark"><ImagePlus size={11} aria-hidden="true" /></span>
                    </button>
                    {avatarUrl && <button type="button" className="timer-button timer-button-icon timer-button-danger" disabled={readingAvatar}
                      aria-label={t('settings.agent.removeAvatar')} title={t('settings.agent.removeAvatar')}
                      onClick={() => setAvatarDataUrl('')}><Trash2 size={15} aria-hidden="true" /></button>}
                  </> : <AgentAvatar name={title} avatarUrl={avatarUrl} color={initial?.color} size={44} />}
                </div>
              </div>
              <div className="ws-form-field ws-form-name">
                <label htmlFor="agent-name">{t('settings.agent.formName')}</label>
                <input ref={nameInput} className="form-control" id="agent-name" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('settings.agent.formNamePlaceholder')} />
              </div>
            </div>
            <div className="ws-form-field">
              <label htmlFor="agent-description">{t('settings.agent.formDescription')}</label>
              <textarea className="form-control" id="agent-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('settings.agent.formDescPlaceholder')} rows={2} />
            </div>
          </fieldset>
          <fieldset className="form-section ws-form-section">
            <legend><Server size={15} aria-hidden="true" />{t('settings.agent.formExecution')}</legend>
            <div className="ws-form-field">
              <label htmlFor="agent-environment">{t('executionEnvironments.title')}</label>
              <ExecutionEnvironmentPicker id="agent-environment" environments={environments} value={environmentId}
                canSelect={item => item.id === 'local' || item.status === 'online'}
                onChange={nextEnvironment => {
                  if (nextEnvironment === environmentId) return;
                  setEnvironmentId(nextEnvironment);
                  setCatalog(undefined);
                  setProjectId('');
                  if (!dynamicWorkdir) setWorkdir('');
                  setPrefs({});
                  setThoughtLevel('');
                  setError('');
                }} />
            </div>
            <div className="ws-form-field">
              <label htmlFor="agent-workdir">{t(environmentId === 'local' ? 'settings.agent.formWorkdir' : 'settings.agent.formRemoteWorkdir')}</label>
              <div className="ws-form-workdir">
                <input className="form-control" id="agent-workdir" aria-describedby="agent-workdir-hint" value={workdir} onChange={(e) => setWorkdir(e.target.value)} placeholder={t('settings.agent.formWorkdirPlaceholder')} spellCheck={false} />
                <button type="button" className="timer-button timer-button-icon timer-button-quiet"
                  aria-label={t('common.browse')} title={t('common.browse')} onClick={() => setShowDirPicker(true)}>
                  <FolderOpen size={16} aria-hidden="true" />
                </button>
              </div>
              {dynamicWorkdir && workdirError ? (
                <div role="alert" id="agent-workdir-hint" className="ws-form-error">{workdirError}</div>
              ) : dynamicWorkdir && resolvedWorkdir ? (
                <span className="ws-form-resolved ws-form-hint" id="agent-workdir-hint">
                  <CornerDownRight size={13} aria-hidden="true" /><code>{resolvedWorkdir}</code>
                </span>
              ) : (
                <span className="ws-form-hint" id="agent-workdir-hint">{t('settings.agent.workdirHint')}</span>
              )}
            </div>
          </fieldset>
          <fieldset className="form-section" aria-describedby="agent-defaults-hint">
            <legend><SlidersHorizontal size={15} aria-hidden="true" />{t('settings.agent.formDefaults')}</legend>
            <div className="form-picker-fields">
              <div className="form-picker-field">
                <label htmlFor="agent-provider">{t('settings.agent.formDefaultAIProvider')}</label>
                <AIProviderPicker
                  id="agent-provider"
                  label={t('settings.agent.formDefaultAIProvider')}
                  value={providerValue}
                  valueLabel={selectedAIProviderInfo?.display_name || undefined}
                  aiProviders={availableProviders}
                  emptyLabel={t('settings.agent.formDefaultAIProviderOption')}
                  disabled={!canEditProvider}
                  onChange={value => {
                    if (value === providerValue) return;
                    setPrefs({ defaultAIProvider: value || undefined });
                    setThoughtLevel('');
                  }}
                />
              </div>
              {(availableModels.length > 0 || modelValue || (providerValue && catalogLoading)) && (
                <div className="form-picker-field">
                  <label htmlFor="agent-model">{t('settings.agent.formDefaultModel')}</label>
                  <ModelPicker
                    id="agent-model"
                    label={t('settings.agent.formDefaultModel')}
                    value={modelValue}
                    models={availableModels}
                    emptyLabel={t('settings.agent.formDefaultModelOption')}
                    disabled={!canEditModel}
                    onChange={value => {
                      if (value === modelValue) return;
                      setPrefs({ ...prefs, defaultModel: value || undefined });
                      setThoughtLevel('');
                    }}
                  />
                </div>
              )}
              {prefs.defaultAIProvider && (
                <div className="form-picker-field">
                  <label htmlFor="agent-thought-level">{t('settings.agent.thoughtLevel')}</label>
                  <ThoughtLevelPicker
                    id="agent-thought-level"
                    label={t('settings.agent.thoughtLevel')}
                    value={thoughtLevel}
                    levels={thoughtOptions}
                    emptyLabel={t('settings.agent.formDefaultModelOption')}
                    disabled={!canEditModel || thought.loading}
                    onChange={setThoughtLevel}
                  />
                </div>
              )}
              {providerValue === 'manus' && (
                <ManusProjectPicker key={environmentId} environmentId={environmentId} workdir={workdir}
                  value={projectId} onChange={setProjectId} canWrite={canWrite} disabled={!canEdit} />
              )}
            </div>
            {catalogLoading && <p className="ws-form-hint" role="status">{t('chat.loadingProviderCatalog')}</p>}
            {activeCatalog?.error ? (
              <>
                <p className="ws-form-error" role="alert">{activeCatalog.error}</p>
                <button type="button" className="timer-button" onClick={() => {
                  setCatalog(undefined);
                  setCatalogRefresh(count => count + 1);
                }}>{t('common.retry')}</button>
              </>
            ) : activeCatalog && !catalogLoading && !availableProviders.length && (
              <p className="ws-form-hint">{t('sidebar.noAIProvidersAvailable')}</p>
            )}
            {selectedAIProviderInfo?.error && <p className="ws-form-error" role="alert">{selectedAIProviderInfo.error}</p>}
            {thought.loading && <p className="ws-form-hint" role="status">{t('chat.loadingThoughtLevels')}</p>}
            <p className="ws-form-hint ws-form-defaults-hint" id="agent-defaults-hint">{t('settings.agent.formDefaultAIProviderHint')}</p>
            {thought.error && <p className="ws-form-error" role="alert">{thought.error}</p>}
          </fieldset>
          <div className="ws-form-field">
            <label htmlFor="agent-instructions">{t('settings.agent.formFirstMessagePrompt')}</label>
            <textarea className="form-control" id="agent-instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={5} spellCheck={false} />
          </div>
        </fieldset>
      </FormDialog>
      {showDiscardConfirm && (
        <ConfirmDialog
          title={t('settings.agent.discardTitle')}
          message={t('settings.agent.discardConfirm')}
          confirmLabel={t('settings.agent.discard')}
          destructive
          onClose={() => setShowDiscardConfirm(false)}
          onConfirm={onClose}
        />
      )}
      {showDirPicker && (
        <DirPicker
          key={environmentId}
          initialPath={(dynamicWorkdir ? resolvedWorkdir : workdir) || (environmentId === 'local' ? '/' : '')}
          environmentId={environmentId === 'local' ? undefined : environmentId}
          onConfirm={(dir) => {
            if (!dynamicWorkdir || dir !== resolvedWorkdir) setWorkdir(isWorkdirTemplate(dir) ? dir.replaceAll('$', '$$') : dir);
            setShowDirPicker(false);
          }}
          onCancel={() => setShowDirPicker(false)}
        />
      )}
    </>
  );
}

function ManusProjectPicker({ environmentId, workdir, value, onChange, canWrite, disabled }: {
  environmentId: string; workdir: string; value: string; onChange: (id: string) => void;
  canWrite: boolean; disabled: boolean;
}) {
  const { t } = useTranslation();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    workdir: string; refresh: number; options: { value: string; label: string }[]; error?: string;
  }>();
  const remoteDir = environmentId === 'local' ? '' : workdir.trim();
  const current = result?.workdir === remoteDir && result.refresh === refresh ? result : undefined;
  const loading = canWrite && !current;
  useEffect(() => {
    if (!canWrite) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ environmentId, workdir: remoteDir });
      void requestJSON<{ projects: { id: string; name: string }[] | null }>(`/api/v1/agent/manus-projects?${query}`, {
        signal: controller.signal,
      }).then(data => {
        if (!controller.signal.aborted) setResult({
          workdir: remoteDir, refresh,
          options: (data.projects || []).map(p => ({ value: p.id, label: p.name || p.id })),
        });
      }).catch(error => {
        if (!controller.signal.aborted) setResult({ workdir: remoteDir, refresh, options: [], error: String(error) });
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [canWrite, environmentId, refresh, remoteDir]);

  return (
    <div className="form-picker-field ws-form-manus-project">
      <label htmlFor="agent-manus-project">{t('manus.project')}</label>
      <ChoicePicker id="agent-manus-project" label={t('manus.project')} value={value}
        options={current?.options || []} onChange={onChange} disabled={disabled || loading}
        emptyLabel={t('manus.defaultProject')} />
      {loading && <span className="ws-form-hint" role="status">{t('common.loading')}</span>}
      <span className="ws-form-hint">{t('manus.projectHint')}</span>
      {current?.error && (
        <>
          <p className="ws-form-error" role="alert">{current.error}</p>
          <button type="button" className="timer-button" disabled={disabled} onClick={() => setRefresh(n => n + 1)}>
            {t('common.retry')}
          </button>
        </>
      )}
    </div>
  );
}
