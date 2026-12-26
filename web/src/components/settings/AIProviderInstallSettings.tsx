import { useCallback, useEffect, useRef, useState } from 'react';
import { aiProviderSettingsPath } from '../../api/executionEnvironments';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { useConfirmation } from '../../contexts/Confirmation';
import { clearDeletedAIProviderLocalPreferences } from '../../utils/agent';
import { AIProviderIdentityIcon } from '../AIProviderIdentityIcon';
import { RefreshIcon } from '../RefreshButton';
import { AIProviderAccountsPanel, type AccountProvider } from './AIProviderAccountsPanel';
import { AIProviderAuthenticationPanel } from './AIProviderAuthenticationPanel';
import { AIProviderActionMenu, AIProviderDirectoryIcon } from './AIProviderDirectoryControls';
import { AIProviderLoginDialog } from './AIProviderLoginDialog';
import { CodexAccountsSettings } from './CodexAccountsSettings';
import './AIProviderInstallSettings.css';

interface InstallStepResult {
  display: string;
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  error?: string;
  duration_ms: number;
}

interface InstallResult {
  component?: 'cli' | 'runtime';
  ai_provider_id: string;
  steps: InstallStepResult[];
  installed: boolean;
  install_error?: string;
  validation?: { ok: boolean; error?: string; authentication_required?: boolean };
}

type InstallAction = 'install' | 'upgrade' | 'uninstall';
type InstallComponent = 'cli' | 'runtime';

interface UninstallPreview {
  commands: string[];
  blocking_job_ids: string[];
  manual_reason?: string;
}

interface AIProviderVersionComponent {
  name: string;
  kind: 'npm' | 'binary';
  current_version?: string;
  latest_version?: string;
  update_available: boolean;
  error?: string;
}

interface AIProviderVersionInfo {
  ai_provider_id: string;
  components: AIProviderVersionComponent[];
  update_available: boolean;
  upgrade_supported: boolean;
  executable_path?: string;
  upgrade_commands?: string[];
  upgrade_instructions?: string;
}

interface RuntimeDefinition {
  bin: string;
  acp_program: string;
  acp_args: string[];
}

interface CatalogAIProvider {
  ai_provider_id: string;
  source: 'builtin' | 'custom';
  display_name: string;
  icon_url: string;
  display_icon_url?: string;
  definition: RuntimeDefinition;
  supports_headless_print: boolean;
  deprecated: boolean;
  lifecycle: string;
  current_revision?: string;
  install_method?: string;
  install_commands?: string[];
  uninstall_commands?: string[];
  install_instructions?: string;
  auto_installable?: boolean;
  auto_uninstallable?: boolean;
  installed: boolean;
  cli_installed?: boolean;
  runtime_installed?: boolean;
  availability: string;
  availability_error?: string;
  last_validation_status?: string;
  last_validation_error?: string;
  last_validation_at?: number;
  delete_error?: string;
  refreshing?: boolean;
}

interface CustomFormState {
  aiProviderId?: string;
  restore?: boolean;
  displayName: string;
  iconUrl: string;
  bin: string;
  acpProgram: string;
  argsText: string;
  supportsHeadlessPrint: boolean;
  environmentText: string;
}

interface DeleteImpact {
  ai_provider_id: string;
  cleared_settings: string[];
  retained_workflows: string[];
  retained_schedules: string[];
  retained_jobs: string[];
  retained_sessions: string[];
  blocking_job_ids: string[];
}

interface DeleteStopResult {
  job_id: string;
  graph_run_id?: string;
  stopped: boolean;
  error?: string;
}

interface DeleteResult {
  status: string;
  stop_results?: DeleteStopResult[];
  impact: DeleteImpact;
}

interface ValidationFeedback {
  status: 'checking' | 'success' | 'warning' | 'error';
  message: string;
}

interface InstallRequestFailure {
  action: InstallAction;
  kind: 'busy' | 'error';
  detail: string;
  component?: InstallComponent;
}

interface BatchUpgradeProgress {
  completed: number;
  total: number;
  currentAIProviderId: string;
  currentAIProviderName: string;
}

type InstallRequestOutcome = 'result' | 'error' | 'conflict';

interface ParsedVersionResponse {
  aiProviders: AIProviderVersionInfo[];
  checkedAt: number;
}

interface ResponseShapeIssue {
  key: string;
  values?: Record<string, unknown>;
}

class ResponseError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ResponseError';
    this.status = status;
  }
}

const emptyCustomForm: CustomFormState = {
  displayName: '',
  iconUrl: '',
  bin: '',
  acpProgram: '',
  argsText: '',
  supportsHeadlessPrint: false,
  environmentText: '',
};

const prioritizedCatalogAIProviderIds = ['claude', 'codex', 'codebuddy', 'opencode', 'qoderclicn'];

function prioritizeCatalogAIProviders(aiProviders: CatalogAIProvider[]): CatalogAIProvider[] {
  const priority = new Map(prioritizedCatalogAIProviderIds.map((aiProviderId, index) => [aiProviderId, index]));
  return aiProviders
    .map((aiProvider, index) => ({ aiProvider, index }))
    .sort((left, right) => {
      const leftPriority = priority.get(left.aiProvider.ai_provider_id);
      const rightPriority = priority.get(right.aiProvider.ai_provider_id);
      if (leftPriority !== undefined || rightPriority !== undefined) {
        return (leftPriority ?? prioritizedCatalogAIProviderIds.length)
          - (rightPriority ?? prioritizedCatalogAIProviderIds.length);
      }
      return left.index - right.index;
    })
    .map(({ aiProvider }) => aiProvider);
}

type JSONResponseParser<T> = (
  data: Record<string, unknown>,
  context: string,
  raw: string,
) => T;

async function readResponse<T = Record<string, unknown>>(
  t: TFunction,
  res: Response,
  method = 'GET',
  requestURL = res.url,
  parse?: JSONResponseParser<T>,
): Promise<T> {
  const context = `${method} ${requestURL}\nHTTP ${res.status}`;
  const raw = await res.text().catch((err) => {
    throw new ResponseError(res.status, `${context}\n\n${t('settings.aiProviders.diagnostics.readResponseFailed', {
      error: String(err),
    })}`);
  });
  let data: Record<string, unknown> | null = null;
  if (raw) {
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch (err) {
      throw new ResponseError(res.status, `${context}\n\n${t('settings.aiProviders.diagnostics.invalidJSONResponse', {
        error: String(err),
      })}\n\n${raw}`);
    }
  }
  if (!res.ok || data?.code !== 0) {
    throw new ResponseError(res.status, `${context}\n\n${raw || t('settings.aiProviders.diagnostics.emptyResponseBody')}`);
  }
  const responseData = data as Record<string, unknown>;
  return parse ? parse(responseData, context, raw) : responseData as T;
}

async function requestJSON<T = Record<string, unknown>>(
  t: TFunction,
  url: string,
  init?: RequestInit,
  parse?: JSONResponseParser<T>,
): Promise<T> {
  const method = init?.method || 'GET';
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    throw new ResponseError(0, `${method} ${url}\n\n${String(err)}`);
  }
  return readResponse(t, response, method, url, parse);
}

function toInstallRequestFailure(err: unknown, action: InstallAction): InstallRequestFailure {
  return {
    action,
    kind: err instanceof ResponseError && err.status === 409 ? 'busy' : 'error',
    detail: err instanceof Error ? err.message : String(err),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponseShape(
  t: TFunction,
  context: string,
  raw: string,
  issue: ResponseShapeIssue,
): Error {
  return new Error(`${context}\n\n${t('settings.aiProviders.diagnostics.invalidResponseShape', {
    reason: t(issue.key, issue.values),
  })}\n\n${raw || t('settings.aiProviders.diagnostics.emptyResponseBody')}`);
}

function hasOptionalString(record: Record<string, unknown>, key: string): boolean {
  return !(key in record) || typeof record[key] === 'string';
}

function hasOptionalBoolean(record: Record<string, unknown>, key: string): boolean {
  return !(key in record) || typeof record[key] === 'boolean';
}

function isCatalogAIProvider(value: unknown): value is CatalogAIProvider {
  if (!isRecord(value) || !isRecord(value.definition)) return false;
  const definition = value.definition;
  return typeof value.ai_provider_id === 'string'
    && value.ai_provider_id.trim() !== ''
    && (value.source === 'builtin' || value.source === 'custom')
    && typeof value.display_name === 'string'
    && typeof value.icon_url === 'string'
    && typeof definition.bin === 'string'
    && typeof definition.acp_program === 'string'
    && Array.isArray(definition.acp_args)
    && definition.acp_args.every((arg) => typeof arg === 'string')
    && typeof value.supports_headless_print === 'boolean'
    && typeof value.deprecated === 'boolean'
    && typeof value.lifecycle === 'string'
    && typeof value.installed === 'boolean'
    && hasOptionalBoolean(value, 'cli_installed')
    && hasOptionalBoolean(value, 'runtime_installed')
    && typeof value.availability === 'string'
    && hasOptionalString(value, 'current_revision')
    && hasOptionalString(value, 'install_method')
    && (!('install_commands' in value)
      || (Array.isArray(value.install_commands) && value.install_commands.every((command) => typeof command === 'string')))
    && (!('uninstall_commands' in value)
      || (Array.isArray(value.uninstall_commands) && value.uninstall_commands.every((command) => typeof command === 'string')))
    && hasOptionalString(value, 'install_instructions')
    && hasOptionalBoolean(value, 'auto_installable')
    && hasOptionalBoolean(value, 'auto_uninstallable')
    && hasOptionalString(value, 'availability_error')
    && hasOptionalString(value, 'last_validation_status')
    && hasOptionalString(value, 'last_validation_error')
    && (!('last_validation_at' in value)
      || (typeof value.last_validation_at === 'number' && Number.isFinite(value.last_validation_at)))
    && hasOptionalString(value, 'delete_error')
    && hasOptionalBoolean(value, 'refreshing');
}

function normalizeCatalogAIProvider(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.definition) || value.definition.acp_args !== null) {
    return value;
  }
  return {
    ...value,
    definition: {
      ...value.definition,
      acp_args: [],
    },
  };
}

function readCatalogAIProviders(
  t: TFunction,
  data: Record<string, unknown>,
  context: string,
  raw: string,
  listShapeKey: string,
): CatalogAIProvider[] {
  if (!Array.isArray(data.aiProviders)) {
    throw invalidResponseShape(t, context, raw, { key: listShapeKey });
  }
  const aiProviders = data.aiProviders.map(normalizeCatalogAIProvider);
  if (!aiProviders.every(isCatalogAIProvider)) {
    throw invalidResponseShape(t, context, raw, {
      key: 'settings.aiProviders.diagnostics.shape.catalogAIProviderFields',
    });
  }
  return aiProviders;
}

function isVersionComponent(value: unknown): value is AIProviderVersionComponent {
  return isRecord(value)
    && typeof value.name === 'string'
    && (value.kind === 'npm' || value.kind === 'binary')
    && typeof value.update_available === 'boolean'
    && hasOptionalString(value, 'current_version')
    && hasOptionalString(value, 'latest_version')
    && hasOptionalString(value, 'error');
}

function isVersionInfo(value: unknown): value is AIProviderVersionInfo {
  return isRecord(value)
    && typeof value.ai_provider_id === 'string'
    && value.ai_provider_id.trim() !== ''
    && Array.isArray(value.components)
    && value.components.every(isVersionComponent)
    && typeof value.update_available === 'boolean'
    && typeof value.upgrade_supported === 'boolean'
    && hasOptionalString(value, 'executable_path')
    && hasOptionalString(value, 'upgrade_instructions')
    && (!('upgrade_commands' in value)
      || (Array.isArray(value.upgrade_commands) && value.upgrade_commands.every((command) => typeof command === 'string')));
}

function readVersionResponse(
  t: TFunction,
  data: Record<string, unknown>,
  context: string,
  raw: string,
): ParsedVersionResponse {
  if (!Array.isArray(data.aiProviders)) {
    throw invalidResponseShape(t, context, raw, {
      key: 'settings.aiProviders.diagnostics.shape.versionsAIProvidersArray',
    });
  }
  if (!data.aiProviders.every((item) => isRecord(item))) {
    throw invalidResponseShape(t, context, raw, {
      key: 'settings.aiProviders.diagnostics.shape.versionAIProviderFields',
    });
  }
  if (!data.aiProviders.every((item) => Array.isArray(item.components) && item.components.every(isVersionComponent))) {
    throw invalidResponseShape(t, context, raw, {
      key: 'settings.aiProviders.diagnostics.shape.versionComponentFields',
    });
  }
  const aiProviders: AIProviderVersionInfo[] = [];
  for (const item of data.aiProviders) {
    if (!isVersionInfo(item)) {
      throw invalidResponseShape(t, context, raw, {
        key: 'settings.aiProviders.diagnostics.shape.versionAIProviderFields',
      });
    }
    aiProviders.push(item);
  }
  if ('checked_at' in data && (typeof data.checked_at !== 'number' || !Number.isFinite(data.checked_at))) {
    throw invalidResponseShape(t, context, raw, {
      key: 'settings.aiProviders.diagnostics.shape.versionsCheckedAtNumber',
    });
  }
  return {
    aiProviders,
    checkedAt: typeof data.checked_at === 'number' ? data.checked_at : Date.now(),
  };
}

function readInstallResult(
  t: TFunction,
  data: Record<string, unknown>,
  expectedAIProviderId: string,
  action: InstallAction,
  context: string,
  raw: string,
): InstallResult {
  const result = data.result;
  let issue: ResponseShapeIssue | null = null;
  if (!isRecord(result)) {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeResultObject' };
  } else if (!Array.isArray(result.steps)) {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeStepsArray' };
  } else if (typeof result.installed !== 'boolean') {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeInstalledBoolean' };
  } else if (!result.steps.every((step) => isRecord(step))) {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeStepObjects' };
  } else if (typeof result.ai_provider_id !== 'string' || result.ai_provider_id.trim() === '') {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeAIProviderIdNonEmpty' };
  } else if (result.ai_provider_id !== expectedAIProviderId) {
    issue = {
      key: 'settings.aiProviders.diagnostics.shape.upgradeAIProviderIdMismatch',
      values: { aiProviderId: JSON.stringify(expectedAIProviderId) },
    };
  } else if ('install_error' in result && typeof result.install_error !== 'string') {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeInstallErrorString' };
  } else if (!result.steps.every((step) => (
    typeof step.display === 'string'
      && typeof step.stdout === 'string'
      && typeof step.stderr === 'string'
      && Number.isInteger(step.exit_code)
      && typeof step.timed_out === 'boolean'
      && typeof step.duration_ms === 'number'
      && Number.isInteger(step.duration_ms)
      && step.duration_ms >= 0
      && (!('error' in step) || typeof step.error === 'string')
  ))) {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeStepFields' };
  } else if ('validation' in result && (
    !isRecord(result.validation)
      || typeof result.validation.ok !== 'boolean'
      || !hasOptionalString(result.validation, 'error')
      || !hasOptionalBoolean(result.validation, 'authentication_required')
  )) {
    issue = { key: 'settings.aiProviders.diagnostics.shape.upgradeValidationShape' };
  }
  if (issue) {
    throw invalidResponseShape(t, context, raw, {
      ...issue,
      values: { ...issue.values, action: t('settings.aiProviders.request.action.' + action) },
    });
  }
  return result as unknown as InstallResult;
}

// AIProviderInstallSettings manages the full AI Provider catalog, checks installed
// component versions and runs catalog-controlled install/upgrade flows. The
// backend only accepts an ai_provider_id; complete step output, recheck and
// validation results remain visible in the UI.
export function AIProviderInstallSettings({ onSettingsChanged, environmentId, environmentName, initialProvider }: {
  onSettingsChanged?: () => void;
  environmentId?: string;
  environmentName?: string;
  initialProvider?: string;
}) {
  const { t } = useTranslation();
  const confirm = useConfirmation();
  const permissions = useAuthPrincipal()?.permissions;
  const canSyncLogin = permissions?.includes('system.manage') && permissions.includes('ai-provider.manage');
  const executionName = environmentName || environmentId || t('executionEnvironments.local');
  const [catalog, setCatalog] = useState<CatalogAIProvider[]>([]);
  const [accountProviders, setAccountProviders] = useState<AccountProvider[]>([]);
  const [accountCounts, setAccountCounts] = useState<Record<string, number> | null>(null);
  const [accountNamesError, setAccountNamesError] = useState('');
  const [loading, setLoading] = useState(true);
  const [hasLoadedCatalog, setHasLoadedCatalog] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [catalogRefreshError, setCatalogRefreshError] = useState('');
  // Which AI Provider is currently running an install or uninstall flow. The backend
  // serializes both under one lock, so all install/uninstall buttons disable
  // while any one runs.
  const [installBusy, setInstallBusy] = useState<{ id: string; action: InstallAction; component?: InstallComponent } | null>(null);
  // Results survive the catalog refresh so the user can still inspect the full
  // step output after the card's button state flips.
  const [results, setResults] = useState<Record<string, { action: InstallAction; result: InstallResult }>>({});
  const [requestErrors, setRequestErrors] = useState<Record<string, InstallRequestFailure | undefined>>({});
  const [form, setForm] = useState<CustomFormState | null>(null);
  const [managementPending, setManagementPending] = useState('');
  const [managementMessage, setManagementMessage] = useState('');
  const [authenticationAIProvider, setAuthenticationAIProvider] = useState<CatalogAIProvider | null>(null);
  const [loginTransfer, setLoginTransfer] = useState<{ provider: AccountProvider; mode: 'file' | 'sync' } | null>(null);
  const [transferredProviderId, setTransferredProviderId] = useState('');
  const requestScoped = useCallback(function <T = Record<string, unknown>>(
    url: string, init?: RequestInit, parse?: JSONResponseParser<T>,
  ) {
    return requestJSON(t, aiProviderSettingsPath(url, environmentId), init, parse);
  }, [t, environmentId]);
  const authRequest = requestScoped<Record<string, unknown>>;
  const [deleteResult, setDeleteResult] = useState<DeleteResult | null>(null);
  const [revisionMap, setRevisionMap] = useState<Record<string, Array<{ revision: string; definition: RuntimeDefinition }>>>({});
  const [validationFeedback, setValidationFeedback] = useState<Record<string, ValidationFeedback>>({});
  const [versions, setVersions] = useState<Record<string, AIProviderVersionInfo>>({});
  const [versionChecking, setVersionChecking] = useState(false);
  const [versionError, setVersionError] = useState('');
  const [versionsCheckedAt, setVersionsCheckedAt] = useState<number | null>(null);
  const [batchUpgrade, setBatchUpgrade] = useState<BatchUpgradeProgress | null>(null);
  const [expandedAIProviderId, setExpandedAIProviderId] = useState<string | null>(initialProvider ?? null);
  const [accountRefresh, setAccountRefresh] = useState(0);
  const [showMoreProviders, setShowMoreProviders] = useState<boolean | null>(null);
  const [showExtensions, setShowExtensions] = useState(false);
  const batchUpgradeRunningRef = useRef(false);
  const installActionRunningRef = useRef(false);
  const catalogRequest = useRef(0);
  const versionRequest = useRef(0);

  const loadData = useCallback(async (showLoading = true, preserveContentOnError = false) => {
    const request = ++catalogRequest.current;
    setLoading(showLoading);
    if (preserveContentOnError) {
      setCatalogRefreshError('');
    } else {
      setLoadError('');
    }
    try {
      const [catalogData, deletedData] = await Promise.all([
        requestScoped('/api/v1/ai-provider/catalog', undefined, (data, context, raw) => ({
          aiProviders: readCatalogAIProviders(t, data, context, raw, 'settings.aiProviders.diagnostics.shape.catalogAIProvidersArray'),
          accountProviders: Array.isArray(data.account_providers) ? data.account_providers as AccountProvider[] : [],
        })),
        requestScoped('/api/v1/ai-provider/catalog/deleted', undefined, (data, context, raw) => (
          readCatalogAIProviders(t, data, context, raw, 'settings.aiProviders.diagnostics.shape.catalogDeletedAIProvidersArray')
        )),
      ]);
      if (request !== catalogRequest.current) return;
      const accountOrder = new Map(catalogData.accountProviders.map((entry, index) => [entry.id, index]));
      const sorted = prioritizeCatalogAIProviders([...catalogData.aiProviders, ...deletedData]);
      sorted.sort((left, right) =>
        (accountOrder.get(left.ai_provider_id) ?? accountOrder.size) - (accountOrder.get(right.ai_provider_id) ?? accountOrder.size),
      );
      setCatalog(sorted);
      setAccountProviders(catalogData.accountProviders);
      setHasLoadedCatalog(true);
      setCatalogRefreshError('');
      if (catalogData.accountProviders.length) {
        void requestScoped('/api/v1/ai-provider/account-names').then((data) => {
          if (request !== catalogRequest.current || !isRecord(data.names)) return;
          setAccountCounts(Object.fromEntries(Object.entries(data.names).map(([id, names]) =>
            [id, Array.isArray(names) ? names.length : 0],
          )));
          setAccountNamesError('');
        }).catch((err: unknown) => {
          if (request === catalogRequest.current) setAccountNamesError(err instanceof Error ? err.message : String(err));
        });
      } else {
        setAccountCounts(null);
        setAccountNamesError('');
      }
    } catch (err) {
      if (request !== catalogRequest.current) return;
      if (preserveContentOnError) {
        setCatalogRefreshError(err instanceof Error ? err.message : String(err));
      } else {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (request === catalogRequest.current) setLoading(false);
    }
  }, [requestScoped, t]);

  const onCodexAccountsChanged = useCallback((affectsRuntime: boolean) => {
    if (affectsRuntime) onSettingsChanged?.();
    void loadData(false, true);
  }, [loadData, onSettingsChanged]);

  const loadVersions = useCallback(async (force = false) => {
    const request = ++versionRequest.current;
    setVersionChecking(true);
    setVersionError('');
    try {
      const query = force ? '?force=1' : '';
      const url = `/api/v1/ai-provider/versions${query}`;
      const data = await requestScoped(url, undefined, (response, context, raw) => (
        readVersionResponse(t, response, context, raw)
      ));
      if (request !== versionRequest.current) return;
      setVersions(Object.fromEntries(data.aiProviders.map((item) => [item.ai_provider_id, item])));
      setVersionsCheckedAt(data.checkedAt);
    } catch (err) {
      if (request !== versionRequest.current) return;
      setVersions({});
      setVersionsCheckedAt(null);
      setVersionError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === versionRequest.current) setVersionChecking(false);
    }
  }, [requestScoped, t]);

  useEffect(() => {
    void loadData();
    void loadVersions();
    return () => {
      catalogRequest.current += 1;
      versionRequest.current += 1;
    };
  }, [loadData, loadVersions]);

  const installedProviders = catalog.filter((aiProvider) =>
    (aiProvider.installed || aiProvider.cli_installed) && aiProvider.lifecycle === 'active' && !aiProvider.deprecated);
  const installedIds = new Set(installedProviders.map((aiProvider) => aiProvider.ai_provider_id));
  const catalogById = new Map(catalog.map(provider => [provider.ai_provider_id, provider]));
  const accountById = new Map(accountProviders.map(entry => [entry.id, entry]));
  const codexAccountEntry = accountById.get('codex');
  const directoryIds = accountProviders.length
    ? accountProviders.filter(entry => !entry.has_runtime || catalogById.has(entry.id)).map(entry => entry.id)
    : catalog.map(provider => provider.ai_provider_id);
  const showInMainList = (id: string) => id === 'codex' || installedIds.has(id) || !!accountById.get(id)?.usage;
  const primaryProviders = directoryIds.filter(showInMainList);
  const otherProviders = directoryIds.filter(id => !showInMainList(id));
  const extensions = accountProviders.length ? catalog.filter(provider => !accountById.has(provider.ai_provider_id)) : [];
  const moreProvidersExpanded = showMoreProviders ?? primaryProviders.length === 0;
  const operationPending = !!(installBusy || batchUpgrade || managementPending || form || authenticationAIProvider);
  const canUpgrade = (aiProvider: CatalogAIProvider) => {
    const version = versions[aiProvider.ai_provider_id];
    if (aiProvider.runtime_installed !== undefined) {
      return !!aiProvider.runtime_installed && version?.components.some((component) =>
        component.name === aiProvider.definition.acp_program && component.update_available) === true;
    }
    return installedIds.has(aiProvider.ai_provider_id) && aiProvider.source === 'builtin'
      && version?.update_available === true && version.upgrade_supported === true;
  };
  const batchUpgradeCandidates = installedProviders.filter(canUpgrade);

  const refreshDirectory = async () => {
    setAccountRefresh(value => value + 1);
    await Promise.all([loadData(false, true), loadVersions(true)]);
  };

  const revalidate = async (aiProvider: CatalogAIProvider) => {
    const id = aiProvider.ai_provider_id;
    if (operationPending || installActionRunningRef.current || batchUpgradeRunningRef.current) return;
    setManagementPending(id);
    setValidationFeedback((current) => ({ ...current, [id]: {
      status: 'checking', message: t('settings.aiProviders.checkInProgress'),
    } }));
    try {
      const data = await authRequest('/api/v1/ai-provider/' + encodeURIComponent(id) + '/revalidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: aiProvider.current_revision || '' }),
      });
      const validation = data.validation;
      if (!isRecord(validation) || typeof validation.success !== 'boolean') {
        throw new Error(JSON.stringify(data, null, 2));
      }
      const warning = typeof data.warning === 'string' ? data.warning : '';
      const feedback: ValidationFeedback | undefined = warning
        ? { status: 'warning', message: warning }
        : validation.success ? { status: 'success', message: t('settings.aiProviders.checkSucceeded') } : undefined;
      setValidationFeedback((current) => {
        const next = { ...current };
        if (feedback) next[id] = feedback;
        else delete next[id];
        return next;
      });
      window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', { detail: { aiProviderId: id } }));
    } catch (err) {
      setValidationFeedback((current) => ({ ...current, [id]: {
        status: 'error', message: err instanceof Error ? err.message : String(err),
      } }));
    } finally {
      await loadData(false, true);
      setManagementPending('');
    }
  };

  const openCustomForm = (aiProvider?: CatalogAIProvider, restore = false) => {
    if (installActionRunningRef.current || batchUpgradeRunningRef.current || installBusy !== null || batchUpgrade !== null || managementPending !== '') return;
    setManagementMessage('');
    setForm(aiProvider ? {
      aiProviderId: aiProvider.ai_provider_id,
      restore,
      displayName: aiProvider.display_name,
      iconUrl: aiProvider.icon_url,
      bin: aiProvider.definition.bin,
      acpProgram: aiProvider.definition.acp_program,
      argsText: aiProvider.definition.acp_args.join('\n'),
      supportsHeadlessPrint: aiProvider.supports_headless_print,
      environmentText: '',
    } : { ...emptyCustomForm });
  };

  const submitCustom = async () => {
    if (!form || installActionRunningRef.current || batchUpgradeRunningRef.current || batchUpgrade !== null || installBusy !== null || managementPending !== '') return;
    setManagementPending(form.aiProviderId || 'create');
    setManagementMessage('');
    try {
      const canEditEnvironment = !form.aiProviderId || form.restore;
      const environment = canEditEnvironment
        ? form.environmentText.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
            const separator = line.indexOf('=');
            if (separator < 1) throw new Error(`Invalid environment entry: ${line}`);
            return { key: line.slice(0, separator).trim(), value: line.slice(separator + 1), enabled: true };
          })
        : undefined;
      const body = {
        display_name: form.displayName,
        icon_url: form.iconUrl,
        supports_headless_print: form.supportsHeadlessPrint,
        definition: {
          bin: form.bin,
          acp_program: form.acpProgram,
          acp_args: form.argsText
            .split('\n')
            .map((value) => value.endsWith('\r') ? value.slice(0, -1) : value)
            .filter((value) => value !== ''),
        },
        ...(environment ? { environment } : {}),
      };
      const url = !form.aiProviderId
        ? '/api/v1/ai-provider/custom'
        : form.restore
          ? `/api/v1/ai-provider/custom/${encodeURIComponent(form.aiProviderId)}/restore`
          : `/api/v1/ai-provider/custom/${encodeURIComponent(form.aiProviderId)}`;
      const data = await requestScoped(url, {
        method: !form.aiProviderId || form.restore ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      setForm(null);
      setManagementMessage(
        typeof data.warning === 'string' && data.warning
          ? `${t('common.saveSuccess')}\n${data.warning}`
          : t('common.saveSuccess'),
      );
      window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', {
        detail: { aiProviderId: form.aiProviderId },
      }));
      await loadData();
      await loadVersions(true);
    } catch (err) {
      setManagementMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setManagementPending('');
    }
  };

  const loadRevisions = async (aiProviderId: string) => {
    if (revisionMap[aiProviderId]) return;
    try {
      const url = `/api/v1/ai-provider/catalog/${encodeURIComponent(aiProviderId)}`;
      const data = await requestScoped(url);
      setRevisionMap((current) => ({
        ...current,
        [aiProviderId]: Array.isArray(data.revisions) ? data.revisions : [],
      }));
    } catch (err) {
      setManagementMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteCustom = async (aiProvider: CatalogAIProvider, force = false) => {
    setManagementPending(aiProvider.ai_provider_id);
    setManagementMessage('');
    setDeleteResult(null);
    try {
      const impactURL = `/api/v1/ai-provider/custom/${encodeURIComponent(aiProvider.ai_provider_id)}/delete-impact`;
      const impactData = await requestScoped(impactURL);
      const impact = impactData.impact as DeleteImpact;
      const stopJobs = force || impact.blocking_job_ids.length > 0;
      const lines = [
        stopJobs
          ? t('settings.aiProviders.forceDeleteConfirm', { name: aiProvider.display_name })
          : t('settings.aiProviders.deleteConfirm', { name: aiProvider.display_name }),
        '',
        t('settings.aiProviders.deleteImpact.cleared', {
          value: impact.cleared_settings.length > 0 ? impact.cleared_settings.join(', ') : t('common.none'),
        }),
        t('settings.aiProviders.deleteImpact.workflows', { value: impact.retained_workflows.join(', ') || t('common.none') }),
        t('settings.aiProviders.deleteImpact.schedules', { value: impact.retained_schedules.join(', ') || t('common.none') }),
        t('settings.aiProviders.deleteImpact.jobs', { value: impact.retained_jobs.join(', ') || t('common.none') }),
        t('settings.aiProviders.deleteImpact.sessions', { value: impact.retained_sessions.join(', ') || t('common.none') }),
        t('settings.aiProviders.deleteImpact.blocking', { value: impact.blocking_job_ids.join(', ') || t('common.none') }),
      ];
      if (!(await confirm({
        title: t('common.delete'),
        message: lines.join('\n'),
        confirmLabel: t('common.delete'),
        destructive: true,
      }))) return;
      setCatalog((current) => current.map((item) => (
        item.ai_provider_id === aiProvider.ai_provider_id
          ? { ...item, lifecycle: 'deleting', availability: 'deleting' }
          : item
      )));
      setManagementMessage(t('settings.aiProviders.deleteProgress'));
      const deleteURL = `/api/v1/ai-provider/custom/${encodeURIComponent(aiProvider.ai_provider_id)}/delete`;
      const resultData = await requestScoped(deleteURL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: stopJobs }),
      });
      setDeleteResult(resultData.result as DeleteResult);
      setManagementMessage(t('settings.aiProviders.deleteSuccess'));
      window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', {
        detail: { aiProviderId: aiProvider.ai_provider_id },
      }));
      clearDeletedAIProviderLocalPreferences(aiProvider.ai_provider_id);
      await loadData();
      await loadVersions(true);
    } catch (err) {
      setManagementMessage(err instanceof Error ? err.message : String(err));
      await loadData();
    } finally {
      setManagementPending('');
    }
  };

  const upgradeChanges = (aiProvider: CatalogAIProvider, component?: InstallComponent) => {
    if (component === 'cli') return 'agy update';
    const version = versions[aiProvider.ai_provider_id];
    const components = version?.components
      .filter((item) => item.update_available && (component !== 'runtime' || item.name === aiProvider.definition.acp_program))
      .map((item) => item.name + ': ' + (item.current_version || '?') + ' → ' + (item.latest_version || '?')) ?? [];
    const commands = component === 'runtime'
      ? (version?.upgrade_commands ?? []).filter(command => command.includes('ACP Registry')) : version?.upgrade_commands ?? [];
    return [...components, ...commands].join('\n');
  };

  const runInstallRequest = async (
    id: string, action: InstallAction, component?: InstallComponent, force = false,
  ): Promise<InstallRequestOutcome> => {
    setRequestErrors((prev) => ({ ...prev, [id]: undefined }));
    setResults((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const url = '/api/v1/ai-provider/' + (action === 'install' ? 'install' : encodeURIComponent(id) + '/' + action);
    try {
      const result = await requestScoped(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'install' ? { ai_provider_id: id, component } : { component, force: force || undefined }),
      }, (data, context, raw) => readInstallResult(t, data, id, action, context, raw));
      setResults((prev) => ({ ...prev, [id]: { action, result } }));
      return 'result';
    } catch (err) {
      setRequestErrors((prev) => ({ ...prev, [id]: { ...toInstallRequestFailure(err, action), component } }));
      return err instanceof ResponseError && err.status === 409 ? 'conflict' : 'error';
    }
  };

  const runAction = async (
    aiProvider: CatalogAIProvider, action: InstallAction, confirmed = false, component?: InstallComponent,
  ) => {
    if (installActionRunningRef.current || batchUpgradeRunningRef.current || operationPending) return;
    if (action === 'upgrade') {
      if (versionChecking || (component === 'cli' ? !aiProvider.cli_installed : !canUpgrade(aiProvider))) return;
      if (!confirmed && !(await confirm({
        title: t('settings.aiProviders.version.upgrade'),
        message: t('settings.aiProviders.version.upgradeConfirm', {
          name: component === 'cli' ? 'agy CLI' : aiProvider.display_name,
          environment: executionName,
          changes: upgradeChanges(aiProvider, component),
        }),
        confirmLabel: t('settings.aiProviders.version.upgrade'),
      }))) return;
      if (installActionRunningRef.current || batchUpgradeRunningRef.current) return;
    }
    const id = aiProvider.ai_provider_id;
    installActionRunningRef.current = true;
    setInstallBusy({ id, action, component });
    try {
      let force = false;
      if (action === 'uninstall') {
        const path = '/api/v1/ai-provider/' + encodeURIComponent(id) + '/uninstall/preview'
          + (component ? '?component=' + component : '');
        const preview = await authRequest(path) as unknown as UninstallPreview;
        if (!Array.isArray(preview.commands) || !Array.isArray(preview.blocking_job_ids)) {
          throw new Error(JSON.stringify(preview, null, 2));
        }
        if (preview.manual_reason) throw new Error(preview.manual_reason);
        force = preview.blocking_job_ids.length > 0;
        const confirmation = t('settings.aiProviders.uninstallConfirm', {
          name: component === 'cli' ? 'agy CLI' : aiProvider.display_name,
          environment: executionName,
          commands: preview.commands.join('\n'),
        });
        const consequence = force ? t('settings.aiProviders.accounts.stopBeforeUninstall', {
          jobs: preview.blocking_job_ids.join(', '),
        }) : undefined;
        if (!(await confirm({
          title: t('common.uninstall'),
          message: confirmation,
          notice: consequence,
          confirmLabel: t('common.uninstall'),
          destructive: true,
        }))) return;
      }
      const outcome = await runInstallRequest(id, action, component, force);
      await refreshDirectory();
      if (outcome === 'result') {
        window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', {
          detail: { aiProviderId: aiProvider.ai_provider_id },
        }));
      }
    } catch (err) {
      setRequestErrors((prev) => ({ ...prev, [id]: { ...toInstallRequestFailure(err, action), component } }));
    } finally {
      setInstallBusy(null);
      installActionRunningRef.current = false;
    }
  };

  const upgradeAll = async () => {
    const candidates = [...batchUpgradeCandidates];
    if (batchUpgradeRunningRef.current || installActionRunningRef.current || candidates.length === 0 || versionChecking || operationPending) return;
    batchUpgradeRunningRef.current = true;

    const summary = candidates.map((aiProvider) => {
      const changes = upgradeChanges(aiProvider, aiProvider.runtime_installed === undefined ? undefined : 'runtime')
        .split('\n')
        .filter(Boolean)
        .map((change) => `  ${change}`)
        .join('\n');
      return `${aiProvider.display_name} (${aiProvider.ai_provider_id})${changes ? `\n${changes}` : ''}`;
    }).join('\n\n');
    if (!(await confirm({
      title: t('settings.aiProviders.version.upgradeAll'),
      message: t('settings.aiProviders.version.upgradeAllConfirm', {
        count: candidates.length,
        environment: executionName,
        aiProviders: summary,
      }),
      confirmLabel: t('settings.aiProviders.version.upgradeAll'),
    }))) {
      batchUpgradeRunningRef.current = false;
      return;
    }

    setBatchUpgrade({
      completed: 0,
      total: candidates.length,
      currentAIProviderId: candidates[0].ai_provider_id,
      currentAIProviderName: candidates[0].display_name,
    });
    try {
      for (let index = 0; index < candidates.length; index += 1) {
        const aiProvider = candidates[index];
        setInstallBusy({ id: aiProvider.ai_provider_id, action: 'upgrade' });
        setBatchUpgrade({
          completed: index,
          total: candidates.length,
          currentAIProviderId: aiProvider.ai_provider_id,
          currentAIProviderName: aiProvider.display_name,
        });
        const outcome = await runInstallRequest(aiProvider.ai_provider_id, 'upgrade',
          aiProvider.runtime_installed === undefined ? undefined : 'runtime');
        setBatchUpgrade({
          completed: index + 1,
          total: candidates.length,
          currentAIProviderId: aiProvider.ai_provider_id,
          currentAIProviderName: aiProvider.display_name,
        });
        if (outcome === 'conflict') break;
      }
    } finally {
      try {
        await refreshDirectory();
        window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed'));
      } finally {
        setInstallBusy(null);
        setBatchUpgrade(null);
        batchUpgradeRunningRef.current = false;
      }
    }
  };

  const dismissRequestError = (aiProviderId: string) => {
    setRequestErrors((prev) => ({ ...prev, [aiProviderId]: undefined }));
  };

  const dismissResult = (aiProviderId: string) => {
    setResults((prev) => {
      const next = { ...prev };
      delete next[aiProviderId];
      return next;
    });
  };

  const toggleAIProviderDetails = (id: string) => {
    setExpandedAIProviderId(expandedAIProviderId === id ? null : id);
  };

  const renderResult = (aiProviderId: string, action: InstallAction, result: InstallResult) => {
    const aiProviderName = result.component === 'cli' ? 'agy CLI'
      : catalog.find((aiProvider) => aiProvider.ai_provider_id === aiProviderId)?.display_name || aiProviderId;
    const stepsSucceeded = !result.install_error
      && result.steps.every((step) => step.exit_code === 0 && !step.error && !step.timed_out);
    const ok = action === 'uninstall'
      ? !result.installed && stepsSucceeded
      : result.installed && stepsSucceeded && (result.component === 'cli' || result.validation?.ok);
    const summaryKey = action === 'uninstall'
      ? (ok ? 'settings.aiProviders.result.uninstallSuccess' : 'settings.aiProviders.result.uninstallFailed')
      : action === 'upgrade'
        ? ok
          ? result.component === 'cli' ? 'settings.aiProviders.result.cliUpgradeSuccess' : 'settings.aiProviders.result.upgradeSuccess'
          : result.installed && stepsSucceeded
            ? 'settings.aiProviders.result.upgradeValidationFailed'
            : 'settings.aiProviders.result.upgradeFailed'
      : ok
        ? result.component === 'cli' ? 'settings.aiProviders.result.cliInstallSuccess' : 'settings.aiProviders.result.success'
        : result.validation?.authentication_required
          ? 'settings.aiProviders.result.authenticationRequired'
          : result.installed && stepsSucceeded
            ? 'settings.aiProviders.result.validationFailed'
            : 'settings.aiProviders.result.failed';
    return (
      <div
        key={aiProviderId}
        className={`ai-provider-install-result ${ok ? `success ${action}` : 'failure'}`}
        role={ok ? 'status' : 'alert'}
        aria-live={ok ? 'polite' : 'assertive'}
      >
        <div className="ai-provider-install-result-header">
          <span>{aiProviderName} · {t(summaryKey)}</span>
          <button className="ai-provider-install-result-dismiss" onClick={() => dismissResult(aiProviderId)}>×</button>
        </div>
        <details className="ai-provider-install-result-details">
          <summary>{t('settings.aiProviders.result.details')}</summary>
          {result.steps.map((step, i) => (
            <div key={i} className="ai-provider-install-step">
              <div className="ai-provider-install-step-title">
                <code>{step.display}</code>
                <span className="ai-provider-install-step-meta">
                  {t('settings.aiProviders.result.exitCode')}: {step.exit_code}
                  {step.timed_out ? ` · ${t('settings.aiProviders.result.timedOut')}` : ''}
                  {` · ${(step.duration_ms / 1000).toFixed(1)}s`}
                </span>
              </div>
              {step.error && <pre className="ai-provider-install-output error">{step.error}</pre>}
              {step.stdout && <pre className="ai-provider-install-output">{step.stdout}</pre>}
              {step.stderr && <pre className="ai-provider-install-output error">{step.stderr}</pre>}
            </div>
          ))}
          {result.install_error && (
            <div className="ai-provider-install-step">
              <div className="ai-provider-install-step-title">{t('settings.aiProviders.result.recheck')}</div>
              <pre className="ai-provider-install-output error">{result.install_error}</pre>
            </div>
          )}
          {result.validation && (
            <div className="ai-provider-install-step">
              <div className="ai-provider-install-step-title">
                {t('settings.aiProviders.result.validation')}: {result.validation.ok ? 'OK' : t('settings.aiProviders.result.failed')}
              </div>
              {result.validation.error && <pre className="ai-provider-install-output error">{result.validation.error}</pre>}
            </div>
          )}
        </details>
      </div>
    );
  };

  const renderVersionInfo = (aiProvider: CatalogAIProvider, info?: AIProviderVersionInfo, instructionsVisible = false) => {
    if (!aiProvider.installed && !aiProvider.cli_installed) return null;
    if (!info) {
      return versionChecking ? (
        <div className="ai-provider-version-panel checking">
          <span className="ai-provider-check-spinner" aria-hidden="true" />
          <span>{t('settings.aiProviders.version.checking')}</span>
        </div>
      ) : null;
    }
    const allCompared = info.components.length > 0
      && info.components.every((component) => component.current_version && component.latest_version && !component.error);
    const status = info.update_available ? 'update' : allCompared ? 'current' : 'local';
    return (
      <div className={`ai-provider-version-panel ${status}`}>
        <div className="ai-provider-version-panel-head">
          <strong>{t(`settings.aiProviders.version.status.${status}`)}</strong>
          {versionsCheckedAt && (
            <span>{t('settings.aiProviders.version.checkedAt', { value: new Date(versionsCheckedAt).toLocaleString() })}</span>
          )}
        </div>
        <div className="ai-provider-version-components">
          {info.components.map((component) => (
            <div key={`${component.kind}-${component.name}`} className="ai-provider-version-component">
              <div className="ai-provider-version-component-main">
                <code>{component.name}</code>
                <span className="ai-provider-version-kind">{component.kind}</span>
                <span>
                  {component.current_version || t('settings.aiProviders.version.unknown')}
                  {component.update_available && component.latest_version
                    ? ` → ${component.latest_version}`
                    : ''}
                </span>
                {component.update_available && (
                  <span className="ai-provider-version-update-badge">{t('settings.aiProviders.version.updateAvailable')}</span>
                )}
              </div>
            </div>
          ))}
        </div>
        {info.executable_path && (
          <div className="ai-provider-install-row">
            <span className="ai-provider-install-label">{t('settings.aiProviders.directory.executablePath')}</span>
            <code>{info.executable_path}</code>
          </div>
        )}
        {info.upgrade_instructions && !instructionsVisible && <pre className="ai-provider-install-output">{info.upgrade_instructions}</pre>}
        {!!info.upgrade_commands?.length && (
          <div className="ai-provider-install-row">
            <span className="ai-provider-install-label">{t('settings.aiProviders.directory.upgradeCommands')}</span>
            <div className="ai-provider-install-commands">
              {info.upgrade_commands.map((command) => <code key={command}>{command}</code>)}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderCard = (aiProvider: CatalogAIProvider) => {
    const command = [aiProvider.definition.acp_program, ...(aiProvider.definition.acp_args || [])]
      .filter(Boolean)
      .join(' ');
    const busy = installBusy?.id === aiProvider.ai_provider_id;
    const requestError = requestErrors[aiProvider.ai_provider_id];
    const checkFeedback = validationFeedback[aiProvider.ai_provider_id];
    const versionInfo = versions[aiProvider.ai_provider_id];
    const installedVersion = versionInfo?.components.find((component) => component.name === aiProvider.definition.bin && component.current_version)
      ?? versionInfo?.components.find((component) => component.current_version);
    const diagnostics = [aiProvider.availability_error, aiProvider.delete_error,
      ...(versionInfo?.components.flatMap((component) => component.error ? [`${component.name}\n${component.error}`] : []) ?? [])]
      .filter(Boolean);
    const expanded = expandedAIProviderId === aiProvider.ai_provider_id;
    const detailId = `ai-provider-install-details-${aiProvider.ai_provider_id}`;
    const accountEntry = accountById.get(aiProvider.ai_provider_id);
    const name = accountEntry?.name || aiProvider.display_name || aiProvider.ai_provider_id;
    const accountsCount = accountEntry?.profiles && accountCounts ? accountCounts[aiProvider.ai_provider_id] ?? 0 : undefined;
    const component: InstallComponent | undefined = aiProvider.runtime_installed !== undefined ? 'runtime' : undefined;
    const cliInstalled = aiProvider.cli_installed;
    const connects = aiProvider.installed && !aiProvider.deprecated && aiProvider.lifecycle === 'active';
    const uninstalls = aiProvider.source === 'builtin' && connects && aiProvider.auto_uninstallable;
    const connectionLabel = t(aiProvider.availability === 'needs_authentication' ? 'settings.aiProviders.auth.login' : 'settings.aiProviders.auth.manage');
    const showManual = aiProvider.source === 'builtin' && !aiProvider.deprecated
      && !aiProvider.installed && !aiProvider.auto_installable;
    const showManualUpdate = !!accountEntry && versionInfo?.update_available && !versionInfo.upgrade_supported && !!versionInfo.upgrade_instructions;
    return (
      <div key={aiProvider.ai_provider_id} className="ai-provider-install-card" data-testid="ai-provider-install-card"
        data-ai-provider-id={aiProvider.ai_provider_id} data-expanded={expanded}>
        <div className="ai-provider-install-card-head">
          <div className="ai-provider-install-card-actions">
            {aiProvider.source === 'builtin' && !aiProvider.deprecated && !aiProvider.installed && aiProvider.auto_installable && (
              <button
                type="button"
                className="ai-provider-quiet-button ai-provider-install-btn"
                disabled={operationPending}
                onClick={() => void runAction(aiProvider, 'install', false, component)}
                data-testid="ai-provider-install-button"
              >
                {busy && installBusy?.action === 'install'
                  ? <span className="ai-provider-check-spinner" aria-hidden="true" />
                  : <AIProviderDirectoryIcon name="download" />}
                {t('settings.aiProviders.install')}
              </button>
            )}
            {canUpgrade(aiProvider) && (
              <button
                type="button"
                className="ai-provider-quiet-button ai-provider-upgrade-btn"
                disabled={operationPending || versionChecking}
                onClick={() => void runAction(aiProvider, 'upgrade', false, component)}
                data-testid="ai-provider-upgrade-button"
              >
                {busy && installBusy?.action === 'upgrade'
                  ? <span className="ai-provider-check-spinner" aria-hidden="true" />
                  : <AIProviderDirectoryIcon name="upgrade" />}
                {t('settings.aiProviders.version.upgrade')}
              </button>
            )}
            {connects && (
              <AIProviderActionMenu label={t('settings.aiProviders.directory.providerActions', { name })}>
                <button type="button" disabled={operationPending} onClick={() => setAuthenticationAIProvider(aiProvider)}
                  data-testid="ai-provider-auth-button">
                  {connectionLabel}
                </button>
                <button type="button" disabled={operationPending} onClick={() => void revalidate(aiProvider)}>
                  {t('settings.aiProviders.checkAvailability')}
                </button>
                {uninstalls && (
                  <button type="button" className="ai-provider-destructive-action" disabled={operationPending}
                    onClick={() => void runAction(aiProvider, 'uninstall', false, component)} data-testid="ai-provider-uninstall-button">
                    {busy && installBusy?.action === 'uninstall' ? t('settings.aiProviders.uninstalling') : t('settings.aiProviders.uninstall')}
                  </button>
                )}
              </AIProviderActionMenu>
            )}
          </div>
          <button
            type="button"
            className="ai-provider-install-card-toggle"
            aria-expanded={expanded}
            aria-controls={detailId}
            aria-label={t(expanded ? 'settings.aiProviders.collapseDetails' : 'settings.aiProviders.expandDetails', { name })}
            onClick={() => toggleAIProviderDetails(aiProvider.ai_provider_id)}
            data-testid="ai-provider-install-card-toggle"
            aria-describedby={`${detailId}-status`}
          >
            <span className="ai-provider-install-card-summary">
              <span className="ai-provider-install-card-title">
                <AIProviderIdentityIcon iconUrl={aiProvider.display_icon_url ?? aiProvider.icon_url} displayName={name} className="ai-provider-install-icon" />
                <span className="ai-provider-install-name">{name}</span>
                {accountsCount !== undefined && (
                  <span className="ai-provider-account-count" title={t('settings.aiProviders.accounts.savedCount', { count: accountsCount })}>
                    <AIProviderDirectoryIcon name="accounts" />{accountsCount}
                  </span>
                )}
              </span>
              <span className="ai-provider-install-meta" id={`${detailId}-status`}>
                <span className={`ai-provider-status ai-provider-status-${aiProvider.availability}`}>
                  {t(`settings.aiProviders.status.${aiProvider.availability}`)}
                </span>
                {installedVersion && <code className="ai-provider-install-rev" title={installedVersion.name}>{installedVersion.current_version}</code>}
                {aiProvider.refreshing && <span className="ai-provider-auto-check-status" role="status">
                  <span className="ai-provider-check-spinner" aria-hidden="true" />{t('settings.aiProviders.checkingAvailability')}
                </span>}
                {versionInfo?.update_available && !canUpgrade(aiProvider) && (
                  <span className="ai-provider-status-manual">{t('settings.aiProviders.directory.manualUpdate')}</span>
                )}
              </span>
            </span>
            <span className="ai-provider-disclosure-icon">
              <AIProviderDirectoryIcon name="chevron" />
            </span>
          </button>
        </div>

        {diagnostics.length > 0 && <details className="ai-provider-directory-diagnostics">
          <summary>{t('settings.aiProviders.viewDiagnostics')}</summary>
          <pre className="ai-provider-directory-error">{diagnostics.join('\n\n')}</pre>
        </details>}

        {checkFeedback && (
          <div
            id={`ai-provider-check-feedback-${aiProvider.ai_provider_id}`}
            className={`ai-provider-check-feedback ${checkFeedback.status}`}
            role="status"
            aria-live="polite"
          >
            <span className="ai-provider-check-feedback-icon" aria-hidden="true">
              !
            </span>
            <div className="ai-provider-check-feedback-content">
              <strong>
                {t(`settings.aiProviders.checkStatus.${checkFeedback.status}`)}
              </strong>
              <pre>{checkFeedback.message}</pre>
            </div>
          </div>
        )}

        {busy && installBusy && (
          <div className={`ai-provider-install-progress ${installBusy.action}`} role="status" aria-live="polite">
            <span className="ai-provider-check-spinner" aria-hidden="true" />
            <div>
              <strong>{t(`settings.aiProviders.request.progress.${installBusy.action}`)}</strong>
              <span>{t('settings.aiProviders.request.progressHint')}</span>
            </div>
          </div>
        )}

        {expanded && (
          <div
            id={detailId}
            className="ai-provider-install-card-body"
            role="region"
            aria-label={t('settings.aiProviders.detailsFor', { name })}
            data-testid="ai-provider-install-card-details"
          >
            <div className="ai-provider-install-actions">
              {permissions?.includes('ai-provider.manage') && accountEntry?.login_import_file && (
                <button className="ai-provider-quiet-button" type="button" disabled={operationPending}
                  onClick={() => setLoginTransfer({ provider: accountEntry, mode: 'file' })} data-testid="ai-provider-login-import">
                  {t('settings.aiProviders.loginSync.importOpen')}
                </button>
              )}
              {canSyncLogin && accountEntry?.login_sync && (
                <button className="ai-provider-quiet-button" type="button" disabled={operationPending}
                  onClick={() => setLoginTransfer({ provider: accountEntry, mode: 'sync' })} data-testid="ai-provider-login-sync">
                  {t('settings.aiProviders.loginSync.open')}
                </button>
              )}
              {transferredProviderId === aiProvider.ai_provider_id && (
                <span role="status">{t(`settings.aiProviders.loginSync.${
                  aiProvider.ai_provider_id === 'codex' || aiProvider.ai_provider_id === 'claude' ? 'savedDone'
                    : aiProvider.ai_provider_id === 'opencode' ? 'openCodeDone' : 'currentDone'
                }`)}</span>
              )}
              {aiProvider.source === 'custom' && aiProvider.lifecycle === 'active' && (
                <>
                  <button className="ai-provider-quiet-button" disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null} onClick={() => openCustomForm(aiProvider)}>
                    {t('common.edit')}
                  </button>
                  <button className="ai-provider-quiet-button ai-provider-destructive-action" disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null} onClick={() => void deleteCustom(aiProvider)}>
                    {t('common.delete')}
                  </button>
                  <button className="ai-provider-quiet-button ai-provider-destructive-action" disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null} onClick={() => void deleteCustom(aiProvider, true)}>
                    {t('settings.aiProviders.forceDelete')}
                  </button>
                </>
              )}
              {aiProvider.source === 'custom' && aiProvider.lifecycle === 'deleting' && (
                <button className="settings-btn settings-btn-danger" disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null} onClick={() => void deleteCustom(aiProvider, true)}>
                  {t('common.retry')}
                </button>
              )}
              {aiProvider.source === 'custom' && aiProvider.lifecycle === 'deleted' && (
                <button className="settings-btn settings-btn-secondary" disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null} onClick={() => openCustomForm(aiProvider, true)}>
                  {t('common.restore')}
                </button>
              )}
            </div>

            {aiProvider.ai_provider_id === 'codex' ? (
              <>
                <CodexAccountsSettings environmentId={environmentId} onChanged={onCodexAccountsChanged} refreshKey={accountRefresh} />
                {accountEntry?.website && <a className="ai-provider-account-website" href={accountEntry.website}
                  target="_blank" rel="noopener noreferrer">
                  {t('settings.aiProviders.accounts.providerWebsite')}<AIProviderDirectoryIcon name="external" />
                </a>}
              </>
            ) : accountEntry && (
              <AIProviderAccountsPanel
                provider={accountEntry}
                request={authRequest}
                availability={aiProvider.availability}
                refreshKey={accountRefresh}
                onConnect={connects ? () => setAuthenticationAIProvider(aiProvider) : undefined}
                onChanged={(affectsRuntime) => {
                  if (affectsRuntime) window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', {
                    detail: { aiProviderId: aiProvider.ai_provider_id },
                  }));
                  void loadData(false, true);
                }}
              />
            )}
            {cliInstalled !== undefined && (
              <div className="ai-provider-account-row">
                <span className="ai-provider-runtime-name">
                  <strong>agy CLI</strong>
                  <span>{t(cliInstalled ? 'settings.aiProviders.accounts.installed' : 'settings.aiProviders.status.not_installed')}</span>
                </span>
                <div className="ai-provider-install-actions">
                  {cliInstalled && (
                    <button className="ai-provider-quiet-button" type="button" disabled={operationPending || versionChecking}
                      onClick={() => void runAction(aiProvider, 'upgrade', false, 'cli')}>
                      {t('settings.aiProviders.version.upgrade')}
                    </button>
                  )}
                  <button className={`ai-provider-quiet-button${cliInstalled ? ' ai-provider-destructive-action' : ''}`} type="button" disabled={operationPending}
                    onClick={() => void runAction(aiProvider, cliInstalled ? 'uninstall' : 'install', false, 'cli')}>
                    {t(cliInstalled ? 'settings.aiProviders.uninstall' : 'settings.aiProviders.install')}
                  </button>
                </div>
              </div>
            )}
            {showManual && (
              <div className="ai-provider-install-instructions">
                {aiProvider.install_instructions || t('settings.aiProviders.directory.manualInstall')}
              </div>
            )}
            {showManualUpdate && <pre className="ai-provider-install-instructions">{versionInfo?.upgrade_instructions}</pre>}
            <details className="ai-provider-runtime-details" open={accountEntry ? undefined : true}>
              <summary>
                {t('settings.aiProviders.directory.runtimeDetails')}
                <AIProviderDirectoryIcon name="chevron" />
              </summary>
              <div className="ai-provider-runtime-fields">
                {renderVersionInfo(aiProvider, versionInfo, showManualUpdate)}
                <div className="ai-provider-install-row">
                  <span className="ai-provider-install-label">AIProvider ID</span>
                  <code>{aiProvider.ai_provider_id}</code>
                  {aiProvider.current_revision && <code title={t('settings.aiProviders.revisions')}>{aiProvider.current_revision}</code>}
                </div>
                <div className="ai-provider-install-row">
                  <span className="ai-provider-install-label">{t('settings.aiProviders.launchDefinition')}</span>
                  <code>{command}</code>
                </div>
                {!!aiProvider.install_commands?.length && (
                  <div className="ai-provider-install-row">
                    <span className="ai-provider-install-label">{t('settings.aiProviders.installCommands')}</span>
                    <div className="ai-provider-install-commands">
                      {aiProvider.install_commands.map((cmd) => <code key={cmd}>{cmd}</code>)}
                    </div>
                  </div>
                )}
                {!!aiProvider.uninstall_commands?.length && (
                  <div className="ai-provider-install-row">
                    <span className="ai-provider-install-label">{t('settings.aiProviders.uninstallCommands')}</span>
                    <div className="ai-provider-install-commands">
                      {aiProvider.uninstall_commands.map((cmd) => <code key={cmd}>{cmd}</code>)}
                    </div>
                  </div>
                )}
                {aiProvider.installed && aiProvider.last_validation_status && aiProvider.last_validation_at ? (
                  <div className="ai-provider-install-row">
                    <span className="ai-provider-install-label">{t('settings.aiProviders.lastValidation')}</span>
                    <span>{t(`settings.aiProviders.status.${aiProvider.last_validation_status}`)}</span>
                    <span>{new Date(aiProvider.last_validation_at).toLocaleString()}</span>
                  </div>
                ) : null}
                <details className="ai-provider-directory-revisions" onToggle={(event) => {
                  if (event.currentTarget.open) void loadRevisions(aiProvider.ai_provider_id);
                }}>
                  <summary>{t('settings.aiProviders.revisions')}</summary>
                  {(revisionMap[aiProvider.ai_provider_id] || []).map((revision) => (
                    <div key={revision.revision} className="ai-provider-directory-revision">
                      <code>{revision.revision}</code>
                      <span>{revision.definition.acp_program}</span>
                      {revision.definition.acp_args.map((arg, index) => (
                        <code key={`${revision.revision}-${index}`}>{arg}</code>
                      ))}
                    </div>
                  ))}
                </details>
              </div>
            </details>
          </div>
        )}

        {requestError && (
          <div
            className={`ai-provider-install-request-feedback ${requestError.kind} ${requestError.action}`}
            role="alert"
            data-testid="ai-provider-install-request-feedback"
          >
            <span className="ai-provider-install-request-icon" aria-hidden="true">
              {requestError.kind === 'busy' ? '…' : '×'}
            </span>
            <div className="ai-provider-install-request-content">
              <strong>
                {t(`settings.aiProviders.request.${requestError.kind}Title`, {
                  action: t(`settings.aiProviders.request.action.${requestError.action}`),
                })}
              </strong>
              <p>{t(`settings.aiProviders.request.${requestError.kind}Hint`, {
                action: t(`settings.aiProviders.request.action.${requestError.action}`),
              })}</p>
              <pre>{requestError.detail}</pre>
            </div>
            <div className="ai-provider-install-request-actions">
              <button
                type="button"
                className="settings-btn settings-btn-secondary"
                onClick={() => dismissRequestError(aiProvider.ai_provider_id)}
              >
                {t('common.close')}
              </button>
              <button
                type="button"
                className={'settings-btn ai-provider-' + requestError.action + '-retry-btn'}
                disabled={operationPending || (requestError.action === 'upgrade' && (versionChecking
                  || (requestError.component === 'cli' ? !cliInstalled : !canUpgrade(aiProvider))))}
                onClick={() => void runAction(aiProvider, requestError.action, true, requestError.component)}
              >
                {t('settings.aiProviders.request.retry')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderAccountOnly = (entry: AccountProvider) => {
    const expanded = expandedAIProviderId === entry.id;
    const detailsId = `ai-provider-install-details-${entry.id}`;
    return (
      <div key={entry.id} className="ai-provider-install-card" data-expanded={expanded} data-ai-provider-id={entry.id}>
        <div className="ai-provider-install-card-head">
          <button className="ai-provider-install-card-toggle" type="button" aria-expanded={expanded} aria-controls={detailsId}
            aria-label={t(expanded ? 'settings.aiProviders.collapseDetails' : 'settings.aiProviders.expandDetails', { name: entry.name })}
            onClick={() => toggleAIProviderDetails(entry.id)}>
            <span className="ai-provider-install-card-summary">
              <span className="ai-provider-install-card-title">
                <AIProviderIdentityIcon displayName={entry.name} className="ai-provider-install-icon" />
                <span className="ai-provider-install-name">{entry.name}</span>
              </span>
              <span className="ai-provider-install-meta">{t('settings.aiProviders.accounts.usageOnly')}</span>
            </span>
            <span className="ai-provider-disclosure-icon"><AIProviderDirectoryIcon name="chevron" /></span>
          </button>
        </div>
        {expanded && <div className="ai-provider-install-card-body" id={detailsId}>
          <AIProviderAccountsPanel provider={entry} request={authRequest} refreshKey={accountRefresh} />
        </div>}
      </div>
    );
  };

  const renderDirectoryProvider = (id: string) => {
    const account = accountById.get(id);
    if (account && !account.has_runtime) return renderAccountOnly(account);
    const item = catalogById.get(id);
    return item ? renderCard(item) : null;
  };

  if (loading) {
    return <div className="ai-provider-install-loading">{t('common.loading')}</div>;
  }
  if (loadError && !hasLoadedCatalog) {
    return (
      <div className="ai-provider-install-load-error">
        <span>{t('common.loadFailed')}: {loadError}</span>
        <button className="ai-provider-install-retry" onClick={() => void loadData()}>{t('common.retry')}</button>
      </div>
    );
  }

  return (
    <div className="ai-provider-install">
      <header className="ai-provider-directory-header">
        <h2>{t('settings.aiProviders.directory.title')}</h2>
        <div className="ai-provider-directory-overview">
          <span>{t('settings.aiProviders.installedCount', { count: installedProviders.length })}</span>
          {batchUpgradeCandidates.length > 0 && (
            <span className="ai-provider-version-count">
              {t('settings.aiProviders.version.aiProviderUpdateCount', {
                count: batchUpgradeCandidates.length,
              })}
            </span>
          )}
        </div>
        <div className="ai-provider-directory-toolbar-actions">
          <button
            className="ai-provider-quiet-button ai-provider-upgrade-all-btn"
            type="button"
            disabled={batchUpgradeCandidates.length === 0 || versionChecking || operationPending}
            onClick={() => void upgradeAll()}
            data-testid="ai-provider-upgrade-all-button"
          >
            {batchUpgrade ? <span className="ai-provider-check-spinner" aria-hidden="true" /> : <AIProviderDirectoryIcon name="upgrade" />}
            <span className="ai-provider-toolbar-label">{t('settings.aiProviders.version.upgradeAll')}</span>
          </button>
          <button
            className="ai-provider-quiet-button icon-only"
            type="button"
            aria-label={t(versionChecking ? 'settings.aiProviders.version.checking' : 'settings.aiProviders.version.check')}
            title={t(versionChecking ? 'settings.aiProviders.version.checking' : 'settings.aiProviders.version.check')}
            disabled={versionChecking || operationPending}
            onClick={() => void refreshDirectory()}
          >
            {versionChecking ? <span className="ai-provider-check-spinner" aria-hidden="true" /> : <RefreshIcon />}
          </button>
          {!environmentId && <button
            className="ai-provider-quiet-button icon-only"
            type="button"
            aria-label={t('settings.aiProviders.addCustom')}
            title={t('settings.aiProviders.addCustom')}
            disabled={operationPending}
            onClick={() => openCustomForm()}
            data-testid="ai-provider-add-button"
          >
            <AIProviderDirectoryIcon name="plus" />
          </button>}
        </div>
      </header>

      {batchUpgrade && (
        <div className="ai-provider-batch-upgrade-progress" role="status" aria-live="polite" data-testid="ai-provider-batch-upgrade-progress">
          <span className="ai-provider-check-spinner" aria-hidden="true" />
          <div>
            <strong>{t('settings.aiProviders.version.batchProgress', {
              completed: batchUpgrade.completed,
              total: batchUpgrade.total,
            })}</strong>
            <span>{t('settings.aiProviders.version.batchCurrent', { name: batchUpgrade.currentAIProviderName })}</span>
            <code>{batchUpgrade.currentAIProviderId}</code>
          </div>
        </div>
      )}

      {catalogRefreshError && (
        <pre className="ai-provider-install-request-error" role="alert">{catalogRefreshError}</pre>
      )}
      {loadError && hasLoadedCatalog && (
        <pre className="ai-provider-install-request-error" role="alert">{loadError}</pre>
      )}

      {Object.entries(results).map(([aiProviderId, entry]) => renderResult(aiProviderId, entry.action, entry.result))}

      {versionError && (
        <pre className="ai-provider-install-request-error">{versionError}</pre>
      )}

      {managementMessage && (
        <pre className="ai-provider-install-request-error">{managementMessage}</pre>
      )}
      {loginTransfer && <AIProviderLoginDialog {...loginTransfer} targetId={environmentId ?? 'local'}
        targetName={executionName} request={authRequest} onClose={() => setLoginTransfer(null)} onCompleted={() => {
          const id = loginTransfer.provider.id;
          setTransferredProviderId(id);
          setLoginTransfer(null);
          setAccountRefresh(current => current + 1);
          void loadData(false, true);
          if (id !== 'codex' && id !== 'claude') {
            onSettingsChanged?.();
            window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', { detail: { aiProviderId: id } }));
          }
        }} />}
      {authenticationAIProvider && <AIProviderAuthenticationPanel
        key={authenticationAIProvider.ai_provider_id}
        aiProviderId={authenticationAIProvider.ai_provider_id}
        name={authenticationAIProvider.display_name}
        environmentName={environmentId ? executionName : undefined}
        request={authRequest}
        onClose={() => setAuthenticationAIProvider(null)}
        onChanged={() => {
          setValidationFeedback((current) => {
            const next = { ...current };
            delete next[authenticationAIProvider.ai_provider_id];
            return next;
          });
          window.dispatchEvent(new CustomEvent('quartet:ai-provider-catalog-changed', { detail: { aiProviderId: authenticationAIProvider.ai_provider_id } }));
          void loadData(false);
        }}
      />}
      {deleteResult && (
        <details className="ai-provider-install-result-details" open>
          <summary>{t('settings.aiProviders.deleteResult')}</summary>
          <pre className="ai-provider-install-output">
            {t('settings.aiProviders.deleteImpact.cleared', {
              value: deleteResult.impact.cleared_settings.join(', ') || t('common.none'),
            })}
            {'\n'}
            {t('settings.aiProviders.deleteImpact.workflows', {
              value: deleteResult.impact.retained_workflows.join(', ') || t('common.none'),
            })}
            {'\n'}
            {t('settings.aiProviders.deleteImpact.schedules', {
              value: deleteResult.impact.retained_schedules.join(', ') || t('common.none'),
            })}
            {'\n'}
            {t('settings.aiProviders.deleteImpact.jobs', {
              value: deleteResult.impact.retained_jobs.join(', ') || t('common.none'),
            })}
            {'\n'}
            {t('settings.aiProviders.deleteImpact.sessions', {
              value: deleteResult.impact.retained_sessions.join(', ') || t('common.none'),
            })}
          </pre>
          {(deleteResult.stop_results || []).map((result) => (
            <pre key={result.job_id} className={`ai-provider-install-output ${result.error ? 'error' : ''}`}>
              {result.job_id}: {result.stopped ? t('settings.aiProviders.stopSucceeded') : result.error}
            </pre>
          ))}
        </details>
      )}

      {codexAccountEntry?.profiles === 'codex' && (
        <AIProviderAccountsPanel provider={codexAccountEntry} request={authRequest} refreshKey={accountRefresh} />
      )}
      {catalog.length === 0 && directoryIds.length === 0 && Object.keys(results).length === 0 && (
        <div className="ai-provider-install-empty">{t('settings.aiProviders.empty')}</div>
      )}

      {accountNamesError && <pre className="ai-provider-install-request-error" role="alert">{accountNamesError}</pre>}
      <div className="ai-provider-directory-group">
        {primaryProviders.map(renderDirectoryProvider)}
        {otherProviders.length > 0 && (
          <>
            <button
              className="ai-provider-more-toggle"
              aria-controls="ai-provider-more-list"
              aria-expanded={moreProvidersExpanded}
              onClick={() => {
                if (moreProvidersExpanded && expandedAIProviderId && otherProviders.includes(expandedAIProviderId)) {
                  setExpandedAIProviderId(null);
                }
                setShowMoreProviders(!moreProvidersExpanded);
              }}
              type="button"
            >
              {t('settings.aiProviders.directory.more')}
              <AIProviderDirectoryIcon name="chevron" />
            </button>
            <div id="ai-provider-more-list" className="ai-provider-install-list">
              {otherProviders.filter(id =>
                moreProvidersExpanded || installBusy?.id === id || !!requestErrors[id],
              ).map(renderDirectoryProvider)}
            </div>
          </>
        )}
      </div>
      {extensions.length > 0 && (
        <div className="ai-provider-directory-group">
          <button className="ai-provider-more-toggle" type="button"
            aria-expanded={showExtensions} aria-controls="ai-provider-extensions"
            onClick={() => {
              if (showExtensions && extensions.some(item => item.ai_provider_id === expandedAIProviderId)) setExpandedAIProviderId(null);
              setShowExtensions(value => !value);
            }}>
            {t('settings.aiProviders.accounts.extensions')}
            <AIProviderDirectoryIcon name="chevron" />
          </button>
          <div id="ai-provider-extensions" className="ai-provider-install-list">
            {extensions.filter(item => showExtensions || installBusy?.id === item.ai_provider_id || requestErrors[item.ai_provider_id])
              .map(renderCard)}
          </div>
        </div>
      )}

      {form && (
        <div className="ai-provider-custom-form-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setForm(null);
        }}>
          <div className="ai-provider-custom-form-modal">
            <div className="ai-provider-custom-form-modal-header">
              <strong>{form.aiProviderId ? (form.restore ? t('common.restore') : t('common.edit')) : t('common.add')}</strong>
              <button className="ai-provider-install-result-dismiss" onClick={() => setForm(null)}>×</button>
            </div>
            <div className="ai-provider-custom-form">
              <div className="settings-form-group">
                <label className="settings-label">{t('settings.aiProviders.form.displayName')}</label>
                <input className="settings-input" value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} />
              </div>
              <div className="settings-form-group">
                <label className="settings-label">{t('settings.aiProviders.form.iconUrl')}</label>
                <input className="settings-input" value={form.iconUrl} onChange={(event) => setForm({ ...form, iconUrl: event.target.value })} />
              </div>
              <div className="settings-form-group">
                <label className="settings-label">{t('settings.aiProviders.form.bin')}</label>
                <input className="settings-input" value={form.bin} onChange={(event) => setForm({ ...form, bin: event.target.value })} />
              </div>
              <div className="settings-form-group">
                <label className="settings-label">{t('settings.aiProviders.form.acpProgram')}</label>
                <input className="settings-input" value={form.acpProgram} onChange={(event) => setForm({ ...form, acpProgram: event.target.value })} />
              </div>
              <div className="settings-form-group">
                <label className="settings-label">{t('settings.aiProviders.form.arguments')}</label>
                <textarea className="settings-input" rows={4} value={form.argsText} onChange={(event) => setForm({ ...form, argsText: event.target.value })} />
              </div>
              {(!form.aiProviderId || form.restore) && (
                <div className="settings-form-group">
                  <label className="settings-label">{t('settings.aiProviders.form.environment')}</label>
                  <textarea className="settings-input" rows={4} value={form.environmentText} onChange={(event) => setForm({ ...form, environmentText: event.target.value })} placeholder="KEY=value" />
                </div>
              )}
              <label className="ai-provider-custom-checkbox">
                <input type="checkbox" checked={form.supportsHeadlessPrint} onChange={(event) => setForm({ ...form, supportsHeadlessPrint: event.target.checked })} />
                <span>bin -p prompt</span>
              </label>
              <div className="settings-btn-group">
                <button className="settings-btn settings-btn-secondary" onClick={() => setForm(null)}>{t('common.cancel')}</button>
                <button
                  className="settings-btn settings-btn-primary"
                  disabled={managementPending !== '' || batchUpgrade !== null || installBusy !== null}
                  onClick={() => void submitCustom()}
                  data-testid="ai-provider-custom-save-button"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
