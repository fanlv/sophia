import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
  const options = modelOptions(models);
  const selectedLabel = modelDisplayName(valueLabel) || options.find(option => option.value === value)?.label || modelDisplayName(value);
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
  const [field, setField] = useState<ConfigurationField>('model');
  const fieldsId = useId();
  const title = t('chat.modelConfiguration');
  const providers = providerOptions(aiProviders);
  const selectedProvider = aiProviders.find(provider => (provider.ai_provider_id || provider.type) === providerId);
  const modelChoices = modelOptions(models);
  const thoughtChoices = thoughtOptions(levels);
  if (includeDefaultThoughtLevel && levels.length) thoughtChoices.unshift({ value: '', label: t('common.default') });
  const sections: ConfigurationSection[] = [{
    id: 'provider', label: t('groupChat.provider'), value: providerId, options: providers, select: onSelectProvider,
    name: providerLabel || providers.find(option => option.value === providerId)?.label || providerId,
  }, {
    id: 'model', label: t('groupChat.model'), value: modelId, options: modelChoices, select: onSelectModel,
    name: modelChoices.find(option => option.value === modelId)?.label || modelDisplayName(modelId),
  }, {
    id: 'thought', label: t('groupChat.thoughtLevel'), value: thoughtLevelId, options: thoughtChoices, select: onSelectThoughtLevel,
    name: loadingThoughtLevels ? undefined : thoughtChoices.find(option => option.value === thoughtLevelId)?.label || thoughtLevelId,
    loading: loadingThoughtLevels,
  }];
  if (device) {
    const selected = device.options.find(option => option.value === device.value);
    sections.push({
      id: 'device', label: t('chat.manusDevice'), ...device,
      name: selected?.label, fullName: selected?.title,
    });
  }
  const canBrowse = (section: ConfigurationSection) => section.loading || (!!section.select && section.options.length > 0);
  const visible = sections.filter(section => section.id === 'provider' || section.name || canBrowse(section));
  const active = visible.find(section => section.id === field && canBrowse(section)) || visible.find(canBrowse);
  const summary = visible.map(section => section.name).filter(Boolean).join(' · ');

  return (
    <ChoicePicker
      label={title}
      value={active?.value ?? ''}
      valueLabel={summary || title}
      valueTitle={visible.map(section => section.fullName ?? section.name).filter(Boolean).join(' · ') || title}
      leading={selectedProvider?.icon_url ? <AIProviderIcon url={selectedProvider.icon_url} /> : <ConfigurationIcon kind="model" />}
      options={active?.loading ? [] : active?.options ?? []}
      disabled={disabled || (!active && !error)}
      optionsLocked={updating}
      className={active?.id === 'device' ? 'chat-model-configuration chat-model-configuration-device' : 'chat-model-configuration'}
      mobileTitle={title}
      confirmLabel={t('common.confirm')}
      dismissOnSelection={false}
      onChange={value => {
        if (value !== active?.value) active?.select?.(value);
      }}
      menuHeader={
        <div className="chat-model-configuration-fields" role="group" aria-label={title}>
          {visible.map(section => {
            const valueId = `${fieldsId}-${section.id}`;
            return (
              <button key={section.id} type="button" className="chat-model-configuration-field"
                aria-label={section.label} aria-pressed={section.id === active?.id} aria-describedby={section.name ? valueId : undefined}
                disabled={!canBrowse(section)} onClick={() => setField(section.id)}>
                <span>{section.label}</span>
                {section.name && <strong id={valueId} title={section.fullName ?? section.name}>{section.name}</strong>}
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
    />
  );
}
