import { useTranslation } from 'react-i18next';
import type { ACPThoughtLevel, AIProviderInfo, ModelInfoACP } from '../types';
import { isImageUrl, resolveIconSrc } from '../utils/url';
import { ChoicePicker, type ChoicePickerProps } from './ChoicePicker';
import { ConfigurationIcon } from './ComposerIcons';

export function AIProviderIcon({ url, inMenu = false }: { url?: string; inMenu?: boolean }) {
  if (!url) return inMenu ? <span className="model-dropdown-icon-placeholder" aria-hidden="true" /> : null;
  const prefix = inMenu ? 'model-dropdown' : 'model-tag';
  return isImageUrl(url)
    ? <img className={`${prefix}-icon`} src={resolveIconSrc(url)} alt="" referrerPolicy="no-referrer" />
    : <span className={`${prefix}-emoji`} aria-hidden="true">{url}</span>;
}

export function AIProviderPicker({ aiProviders, ...props }: ChoicePickerProps & { aiProviders: AIProviderInfo[] }) {
  const options = aiProviders.map(aiProvider => ({
    value: aiProvider.ai_provider_id || aiProvider.type,
    label: aiProvider.display_name || aiProvider.ai_provider_id || aiProvider.type,
    leading: <AIProviderIcon url={aiProvider.icon_url} inMenu />,
  }));
  const selected = aiProviders.find(provider => (provider.ai_provider_id || provider.type) === props.value);
  return <ChoicePicker {...props} leading={<AIProviderIcon url={selected?.icon_url} />} options={options} />;
}

export function ModelPicker({ models, ...props }: ChoicePickerProps & { models: ModelInfoACP[] }) {
  const options = models.map(model => ({
    value: model.modelId,
    label: model.name || model.modelId,
    description: model.description,
  }));
  return <ChoicePicker {...props} leading={<ConfigurationIcon kind="model" />} options={options} />;
}

export function ThoughtLevelPicker({ levels, emptyLabel, includeDefault = true, ...props }: ChoicePickerProps & {
  levels: ACPThoughtLevel[];
  includeDefault?: boolean;
}) {
  const { t } = useTranslation();
  const options = levels.map(level => ({ value: level.id, label: level.name || level.id, description: level.description }));
  return <ChoicePicker {...props} emptyLabel={includeDefault ? (emptyLabel ?? t('common.default')) : undefined}
    leading={<ConfigurationIcon kind="thought" />} options={options} />;
}
