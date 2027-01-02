import { useId, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Cloud, Laptop, Loader2, Star } from 'lucide-react';
import { useAuthPrincipal } from '../auth';
import type { ACPThoughtLevel, AIProviderInfo, ModelInfoACP } from '../types';
import { modelDisplayName } from '../utils/aiProviderDisplay';
import { isImageUrl, resolveIconSrc } from '../utils/url';
import { ChoicePicker, type ChoiceGroup, type ChoiceOption, type ChoicePickerProps } from './ChoicePicker';
import type { useManusDevice } from '../hooks/useManusDevice';
import { ConfigurationIcon } from './ComposerIcons';

export function AIProviderIcon({ url, inMenu = false }: { url?: string; inMenu?: boolean }) {
  if (!url) return inMenu ? <span className="model-dropdown-icon-placeholder" aria-hidden="true" /> : null;
  const prefix = inMenu ? 'model-dropdown' : 'model-tag';
  return isImageUrl(url)
    ? <img className={`${prefix}-icon`} src={resolveIconSrc(url)} alt="" referrerPolicy="no-referrer" />
    : <span className={`${prefix}-emoji`} aria-hidden="true">{url}</span>;
}

function providerOptions(aiProviders: AIProviderInfo[]) {
  return aiProviders.map(aiProvider => ({
    value: aiProvider.ai_provider_id || aiProvider.type,
    label: aiProvider.display_name || aiProvider.ai_provider_id || aiProvider.type,
    leading: <AIProviderIcon url={aiProvider.icon_url} inMenu />,
  }));
}

const manusTierPattern = /^[SABCD][+-]?$/;
const manusScorePattern = /^\d{1,3}(?:\.\d+)?$/;
const manusContextPattern = /^\d+(?:\.\d+)?[KM]$/i;

function parseManusModelMetadata(description?: string) {
  if (!description) return undefined;
  const parts = description.split(' · ').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  let tier: string | undefined;
  let score: string | undefined;
  let context: string | undefined;
  const extras: string[] = [];
  for (const part of parts) {
    if (!tier && manusTierPattern.test(part)) {
      tier = part;
    } else if (!score && manusScorePattern.test(part)) {
      score = part;
    } else if (!context && manusContextPattern.test(part)) {
      context = part.toUpperCase();
    } else {
      extras.push(part);
    }
  }
  if (!tier && !score && !context) return undefined;
  return { tier, score, context, extras };
}

function renderManusModelDescription(description?: string, thoughtBadge?: string): ReactNode | undefined {
  const parsed = parseManusModelMetadata(description);
  if (!parsed && !thoughtBadge) return undefined;
  const ratingText = [parsed?.tier, parsed?.score].filter(Boolean).join(' ');
  const isTopTier = parsed?.tier === 'S+' || parsed?.tier === 'S';
  return (
    <span className="model-meta">
      {thoughtBadge && (
        <span className="model-meta-badge model-meta-thought">{thoughtBadge}</span>
      )}
      {ratingText && (
        <span className="model-meta-badge model-meta-rating" data-tier={isTopTier ? 'top' : undefined}>
          {ratingText}
        </span>
      )}
      {parsed?.context && (
        <span className="model-meta-badge model-meta-context">{parsed.context}</span>
      )}
      {parsed && parsed.extras.length > 0 && (
        <span className="model-meta-id">{parsed.extras.join(' · ')}</span>
      )}
    </span>
  );
}

function describeManusDevice(title?: string): { description?: string; leading: ReactNode } {
  const separator = ' · ';
  const desktopPrefix = `Desktop${separator}`;
  const cloudPrefix = `Cloud Computer${separator}`;
  if (title?.startsWith(desktopPrefix)) {
    const rest = title.slice(desktopPrefix.length);
    const divider = rest.indexOf(separator);
    const path = divider < 0 ? undefined : rest.slice(divider + separator.length);
    return {
      description: path ? `Desktop · ${path}` : 'Desktop',
      leading: <span className="choice-picker-option-icon" aria-hidden="true"><Laptop size={14} /></span>,
    };
  }
  if (title?.startsWith(cloudPrefix)) {
    return {
      description: 'Cloud Computer',
      leading: <span className="choice-picker-option-icon" aria-hidden="true"><Cloud size={14} /></span>,
    };
  }
  return {
    leading: <span className="choice-picker-option-icon" aria-hidden="true"><Box size={14} /></span>,
  };
}

function modelOptions(models: ModelInfoACP[]) {
  return models.map(model => ({
    value: model.modelId,
    label: modelDisplayName(model.name) || modelDisplayName(model.modelId),
    description: model.description,
    descriptionNode: model.group === 'manus_custom' ? renderManusModelDescription(model.description) : undefined,
  }));
}

function thoughtOptions(levels: ACPThoughtLevel[]): ChoiceOption[] {
  return levels.map(level => ({ value: level.id, label: level.name || level.id, description: level.description }));
}

export function AIProviderPicker({ aiProviders, ...props }: ChoicePickerProps & { aiProviders: AIProviderInfo[] }) {
  const selected = aiProviders.find(provider => (provider.ai_provider_id || provider.type) === props.value);
  return <ChoicePicker {...props} leading={<AIProviderIcon url={selected?.icon_url} />} options={providerOptions(aiProviders)} />;
}

export function ModelPicker({ models, value, valueLabel, ...props }: ChoicePickerProps & { models: ModelInfoACP[] }) {
  const { t } = useTranslation();
  const options = modelOptions(models);
  const selectedLabel = modelDisplayName(valueLabel) || options.find(option => option.value === value)?.label || modelDisplayName(value);
  const hasManusCustomModels = models.some(model => model.group === 'manus_custom');
  if (hasManusCustomModels) {
    const modelGroups = new Map(models.map(model => [model.modelId, model.group]));
    const profileOptions = options.filter(option => modelGroups.get(option.value) !== 'manus_custom');
    const customOptions = options.filter(option => modelGroups.get(option.value) === 'manus_custom');
    const leadingOptions: ChoiceOption[] = [];
    if (props.emptyLabel !== undefined) leadingOptions.push({ value: '', label: props.emptyLabel });
    if (value && !options.some(option => option.value === value)) {
      leadingOptions.push({ value, label: selectedLabel || value });
    }
    const groups = [
      ...(leadingOptions.length || profileOptions.length
        ? [{ id: 'manus-profiles', label: t('chat.manusProfilesGroup'), options: [...leadingOptions, ...profileOptions] }]
        : []),
      { id: 'manus-custom', label: t('chat.manusCustomModelsGroup'), options: customOptions },
    ];
    return <ChoicePicker {...props} value={value} valueLabel={selectedLabel} leading={<ConfigurationIcon kind="model" />} groups={groups} />;
  }
  return <ChoicePicker {...props} value={value} valueLabel={selectedLabel} leading={<ConfigurationIcon kind="model" />} options={options} />;
}

export function ThoughtLevelPicker({ levels, emptyLabel, includeDefault = true, ...props }: ChoicePickerProps & {
  levels: ACPThoughtLevel[];
  includeDefault?: boolean;
}) {
  const { t } = useTranslation();
  return <ChoicePicker {...props} emptyLabel={includeDefault ? (emptyLabel ?? t('common.default')) : undefined}
    leading={<ConfigurationIcon kind="thought" />} options={thoughtOptions(levels)} />;
}

type ConfigurationField = 'provider' | 'model' | 'thought' | 'device';

interface ConfigurationSection {
  id: ConfigurationField;
  label: string;
  value: string;
  name?: string;
  fullName?: string;
  options: ChoiceOption[];
  select?: (value: string) => void;
  loading?: boolean;
}

const modelFavoritesChanged = 'sophia:chat-model-favorites-changed';
const temporaryModelFavorites = new Map<string, string>();
const providerDefaultOption = 'sophia:provider-default';

function subscribeToModelFavorites(listener: () => void) {
  window.addEventListener('storage', listener);
  window.addEventListener(modelFavoritesChanged, listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(modelFavoritesChanged, listener);
  };
}

function modelFavoritesSnapshot(key?: string) {
  if (!key) return '[]';
  try {
    return temporaryModelFavorites.get(key) ?? localStorage.getItem(key) ?? '[]';
  } catch {
    return temporaryModelFavorites.get(key) ?? '[]';
  }
}

function parseModelFavorites(snapshot: string): string[] {
  try {
    const ids: unknown = JSON.parse(snapshot);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function toggleFavoriteModel(key: string, id: string) {
  const favorites = parseModelFavorites(modelFavoritesSnapshot(key));
  const snapshot = JSON.stringify(favorites.includes(id) ? favorites.filter(value => value !== id) : [id, ...favorites]);
  try {
    localStorage.setItem(key, snapshot);
    temporaryModelFavorites.delete(key);
  } catch {
    temporaryModelFavorites.set(key, snapshot);
  }
  window.dispatchEvent(new Event(modelFavoritesChanged));
}

function isDefaultModelOption(value: string) {
  return value === '' || value === 'default';
}

export function ChatModelConfigurationPicker({
  aiProviders, providerId, providerLabel, modelId = '', thoughtLevelId = '', models = [], levels = [],
  includeDefaultThoughtLevel = false, disabled, updating, loadingThoughtLevels, error,
  onSelectProvider, onSelectModel, onSelectThoughtLevel, device,
}: {
  device?: ReturnType<typeof useManusDevice>;
  aiProviders: AIProviderInfo[];
  providerId: string;
  providerLabel?: string;
  modelId?: string;
  thoughtLevelId?: string;
  models?: ModelInfoACP[];
  levels?: ACPThoughtLevel[];
  includeDefaultThoughtLevel?: boolean;
  disabled?: boolean;
  updating?: boolean;
  loadingThoughtLevels?: boolean;
  error?: string | null;
  onSelectProvider?: (value: string) => void;
  onSelectModel?: (value: string) => void;
  onSelectThoughtLevel?: (value: string) => void;
}) {
  const { t } = useTranslation();
  const userId = useAuthPrincipal()?.user.id;
  const [field, setField] = useState<ConfigurationField>('model');
  const fieldsId = useId();
  const title = t('chat.modelConfiguration');
  const providers = providerOptions(aiProviders);
  const selectedProvider = aiProviders.find(provider => (provider.ai_provider_id || provider.type) === providerId);
  const providerName = providerLabel || providers.find(option => option.value === providerId)?.label || providerId;
  const favoritesKey = userId && providerId ? `sophia:chat-model-favorites:${JSON.stringify([userId, providerId])}` : undefined;
  const favoritesSnapshot = useSyncExternalStore(subscribeToModelFavorites, () => modelFavoritesSnapshot(favoritesKey));
  const favoriteIds = parseModelFavorites(favoritesSnapshot);
  const modelChoices = modelOptions(models);
  const thoughtChoices = thoughtOptions(levels);
  if (includeDefaultThoughtLevel && levels.length) thoughtChoices.unshift({ value: '', label: t('common.default') });
  const thoughtName = loadingThoughtLevels ? undefined : thoughtChoices.find(option => option.value === thoughtLevelId)?.label || thoughtLevelId;
  const sections: ConfigurationSection[] = [{
    id: 'provider', label: t('groupChat.provider'), value: providerId, options: providers, select: onSelectProvider,
    name: providerName,
  }, {
    id: 'model', label: t('groupChat.model'), value: modelId, options: modelChoices, select: onSelectModel,
    name: modelChoices.find(option => option.value === modelId)?.label || modelDisplayName(modelId),
  }, {
    id: 'thought', label: t('groupChat.thoughtLevel'), value: thoughtLevelId, options: thoughtChoices, select: onSelectThoughtLevel,
    name: thoughtName,
    loading: loadingThoughtLevels,
  }];
  if (device) {
    const selected = device.options.find(option => option.value === device.value);
    sections.push({
      id: 'device',
      label: t('chat.manusDevice'),
      value: device.value,
      select: device.select,
      options: device.options.map(option => {
        const details = describeManusDevice(option.title);
        return {
          value: option.value,
          label: option.label,
          description: details.description,
          title: option.title,
          leading: details.leading,
        };
      }),
      name: selected?.label ?? device.currentName, fullName: selected?.title,
    });
  }
  const canBrowse = (section: ConfigurationSection) => section.loading || (!!section.select && section.options.length > 0);
  const active = sections.find(section => section.id === field && canBrowse(section)) || sections.find(canBrowse);
  const summary = sections.filter(section => section.name);
  const modelRows = modelChoices.filter(option => !isDefaultModelOption(option.value));
  const nativeDefault = modelChoices.find(option => isDefaultModelOption(option.value));
  const providerDefaultModel = selectedProvider?.providerDefaultModelId;
  const defaultOption = nativeDefault ?? (providerDefaultModel && modelRows.some(option => option.value === providerDefaultModel)
    && !modelRows.some(option => option.value === providerDefaultOption) ? { value: providerDefaultOption } : undefined);
  const modelRow = (option: ChoiceOption, secondary?: string, secondaryNode?: ReactNode): ChoiceOption => ({
    ...option,
    description: secondary,
    descriptionNode: secondaryNode,
    action: favoritesKey ? {
      label: t('chat.favoriteModel', { model: option.label }),
      pressed: favoriteIds.includes(option.value),
      icon: <Star size={14} aria-hidden="true" />,
      run: () => toggleFavoriteModel(favoritesKey, option.value),
    } : undefined,
  });
  const allModels = modelRows.map(option => modelRow(option, option.description, option.descriptionNode));
  if (defaultOption) {
    allModels.unshift({
      value: defaultOption.value,
      label: t('common.default'),
      description: t('chat.followProvider'),
      inlineDescription: true,
    });
  }
  const favoriteModels = favoriteIds.flatMap(id => {
    const option = modelRows.find(row => row.value === id);
    if (!option) return [];
    const activeThought = id === modelId ? thoughtName : undefined;
    const isManusCustom = option.descriptionNode !== undefined;
    const secondary = [activeThought, isManusCustom ? option.description : undefined].filter(Boolean).join(' · ') || undefined;
    const secondaryNode = isManusCustom
      ? renderManusModelDescription(option.description, activeThought)
      : activeThought
        ? renderManusModelDescription(undefined, activeThought)
        : undefined;
    return [modelRow(option, secondary, secondaryNode)];
  });
  const hasManusCustomModels = models.some(model => model.group === 'manus_custom');
  const modelGroups = hasManusCustomModels ? new Map(models.map(model => [model.modelId, model.group])) : undefined;
  const manusModelGroups = hasManusCustomModels ? (() => {
    const profileModels = modelRows
      .filter(option => modelGroups?.get(option.value) !== 'manus_custom')
      .map(option => modelRow(option, option.description, option.descriptionNode));
    if (defaultOption) {
      profileModels.unshift({
        value: defaultOption.value,
        label: t('common.default'),
        description: t('chat.followProvider'),
        inlineDescription: true,
        spanFull: true,
      });
    }
    const customModels = modelRows
      .filter(option => modelGroups?.get(option.value) === 'manus_custom')
      .map(option => modelRow(option, option.description, option.descriptionNode));
    return [
      ...(profileModels.length
        ? [{ id: 'manus-profiles', label: t('chat.manusProfilesGroup'), layout: 'compact-grid' as const, options: profileModels }]
        : []),
      { id: 'manus-custom', label: t('chat.manusCustomModelsGroup'), count: customModels.length, options: customModels },
    ];
  })() : undefined;
  const groups: ChoiceGroup[] = active?.id === 'model' ? [
    ...(favoriteModels.length
      ? [{ id: 'favorites', label: t('chat.favoriteModels'), count: favoriteModels.length, options: favoriteModels }]
      : []),
    ...(manusModelGroups ?? [{ id: 'models', label: t('chat.allModels'), count: modelRows.length > 1 ? allModels.length : undefined, options: allModels }]),
  ] : active && !active.loading ? [{ id: active.id, options: active.options }] : [];

  const spacious = hasManusCustomModels || sections.some(section => section.options.length >= 6);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.chat-model-configuration-field:not(:disabled)'));
    if (tabs.length < 2) return;
    const index = tabs.findIndex(tab => tab === event.target);
    if (index < 0) return;
    event.preventDefault();
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break;
      default: next = (index + 1) % tabs.length;
    }
    const targetTab = tabs[next];
    targetTab?.focus();
    targetTab?.click();
  };

  return (
    <ChoicePicker
      label={title}
      value={active?.value ?? ''}
      valueLabel={summary[0]?.name || title}
      trailing={summary.slice(1).map(section => (
        <span className="chat-model-detail" key={section.id} data-field={section.id}>
          {' · '}{section.name}
        </span>
      ))}
      valueTitle={sections.map(section => section.fullName ?? section.name).filter(Boolean).join(' · ') || title}
      leading={selectedProvider?.icon_url ? <AIProviderIcon url={selectedProvider.icon_url} /> : <ConfigurationIcon kind="model" />}
      groups={groups}
      activeSectionId={active?.id}
      disabled={disabled || (!active && !error)}
      optionsLocked={updating}
      className={`chat-model-configuration${spacious ? ' chat-model-configuration--spacious' : ''}`}
      mobileTitle={title}
      closeLabel={t('common.close')}
      dismissOnSelection={false}
      onOpen={() => setField('model')}
      onChange={option => {
        const value = active?.id === 'model' && option === providerDefaultOption && defaultOption?.value === option
          ? providerDefaultModel ?? option : option;
        if (value !== active?.value) active?.select?.(value);
      }}
      menuHeader={
        <div className="chat-model-configuration-header">
          <div
            className="segmented-control chat-model-configuration-fields"
            role="group"
            aria-label={title}
            onKeyDown={handleTabKeyDown}
          >
            {sections.map(section => {
              const valueId = `${fieldsId}-${section.id}`;
              const fullName = section.fullName ?? section.name;
              return (
                <button key={section.id} type="button" className="segmented-control-option chat-model-configuration-field"
                  aria-label={section.label} aria-pressed={section.id === active?.id} aria-describedby={fullName ? valueId : undefined}
                  title={fullName}
                  disabled={!canBrowse(section)} onClick={() => setField(section.id)}>
                  <span className="chat-model-configuration-field-label">{section.label}</span>
                  {section.name && <span className="chat-model-configuration-field-value" aria-hidden="true">{section.name}</span>}
                  {fullName && <span id={valueId} hidden>{fullName}</span>}
                </button>
              );
            })}
          </div>
        </div>
      }
      menuStatus={error ? <p className="chat-model-configuration-status" role="alert">{error}</p>
        : updating || active?.loading ? (
          <p className="chat-model-configuration-status" role="status">
            <Loader2 size={14} className="chat-model-configuration-spinner" aria-hidden="true" />
            {t(updating ? 'chat.updatingModelConfiguration' : 'chat.loadingThoughtLevels')}
          </p>
        ) : undefined}
      menuFooter={active?.id === 'model' ? <p className="chat-model-configuration-note">{t('chat.modelSwitchHint')}</p> : undefined}
    />
  );
}
