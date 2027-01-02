import { useId, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Star } from 'lucide-react';
import { useAuthPrincipal } from '../auth';
import type { ACPThoughtLevel, AIProviderInfo, ModelInfoACP } from '../types';
import { modelDisplayName } from '../utils/aiProviderDisplay';
import { isImageUrl, resolveIconSrc } from '../utils/url';
import { ChoicePicker, type ChoiceOption, type ChoicePickerProps } from './ChoicePicker';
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

function modelOptions(models: ModelInfoACP[]) {
  return models.map(model => ({
    value: model.modelId,
    label: modelDisplayName(model.name) || modelDisplayName(model.modelId),
    description: model.description,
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
      id: 'device', label: t('chat.manusDevice'), ...device,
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
  const modelRow = (option: ChoiceOption, secondary?: string): ChoiceOption => ({
    ...option,
    description: secondary,
    action: favoritesKey ? {
      label: t('chat.favoriteModel', { model: option.label }),
      pressed: favoriteIds.includes(option.value),
      icon: <Star size={16} aria-hidden="true" />,
      run: () => toggleFavoriteModel(favoritesKey, option.value),
    } : undefined,
  });
  const allModels = modelRows.map(option => modelRow(option, option.description));
  if (defaultOption) {
    allModels.unshift({ value: defaultOption.value, label: t('common.default'), description: t('chat.followProvider') });
  }
  const favoriteModels = favoriteIds.flatMap(id => {
    const option = modelRows.find(row => row.value === id);
    return option ? [modelRow(option, id === modelId ? thoughtName : undefined)] : [];
  });
  const hasManusCustomModels = models.some(model => model.group === 'manus_custom');
  const modelGroups = hasManusCustomModels ? new Map(models.map(model => [model.modelId, model.group])) : undefined;
  const manusModelGroups = hasManusCustomModels ? (() => {
    const profileModels = modelRows
      .filter(option => modelGroups?.get(option.value) !== 'manus_custom')
      .map(option => modelRow(option, option.description));
    if (defaultOption) {
      profileModels.unshift({ value: defaultOption.value, label: t('common.default'), description: t('chat.followProvider') });
    }
    const customModels = modelRows
      .filter(option => modelGroups?.get(option.value) === 'manus_custom')
      .map(option => modelRow(option, option.description));
    return [
      ...(profileModels.length ? [{ id: 'manus-profiles', label: t('chat.manusProfilesGroup'), options: profileModels }] : []),
      { id: 'manus-custom', label: t('chat.manusCustomModelsGroup'), options: customModels },
    ];
  })() : undefined;
  const groups = active?.id === 'model' ? [
    ...(favoriteModels.length ? [{ id: 'favorites', label: t('chat.favoriteModels'), options: favoriteModels }] : []),
    ...(manusModelGroups ?? [{ id: 'models', label: t('chat.allModels'), options: allModels }]),
  ] : active && !active.loading ? [{ id: active.id, options: active.options }] : [];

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
      disabled={disabled || (!active && !error)}
      optionsLocked={updating}
      className="chat-model-configuration"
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
        <div className="segmented-control chat-model-configuration-fields" role="group" aria-label={title}>
          {sections.map(section => {
            const valueId = `${fieldsId}-${section.id}`;
            const fullName = section.fullName ?? section.name;
            return (
              <button key={section.id} type="button" className="segmented-control-option chat-model-configuration-field"
                aria-label={section.label} aria-pressed={section.id === active?.id} aria-describedby={fullName ? valueId : undefined}
                title={fullName}
                disabled={!canBrowse(section)} onClick={() => setField(section.id)}>
                <span>{section.label}</span>
                {section.name && <span className="chat-model-configuration-field-value" aria-hidden="true">{section.name}</span>}
                {fullName && <span id={valueId} hidden>{fullName}</span>}
              </button>
            );
          })}
        </div>
      }
      menuStatus={error ? <p className="chat-model-configuration-status" role="alert">{error}</p>
        : updating || active?.loading ? (
          <p className="chat-model-configuration-status" role="status">
            {t(updating ? 'chat.updatingModelConfiguration' : 'chat.loadingThoughtLevels')}
          </p>
        ) : undefined}
      menuFooter={active?.id === 'model' ? <p className="chat-model-configuration-note">{t('chat.modelSwitchHint')}</p> : undefined}
    />
  );
}
