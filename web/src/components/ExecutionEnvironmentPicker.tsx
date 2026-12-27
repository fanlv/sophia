import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { environmentDeviceSummary } from '../utils/executionEnvironments';
import { ChoicePicker, type ChoicePickerProps } from './ChoicePicker';
import './ExecutionEnvironmentPicker.css';

export function ExecutionEnvironmentIcon({ id }: { id: string }) {
  return (
    <svg className="execution-environment-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {id === 'local' ? <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M12 16v4m-4 0h8" />
      </> : id ? <>
        <rect x="3" y="4" width="18" height="7" rx="2" />
        <rect x="3" y="13" width="18" height="7" rx="2" />
        <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6m-6 9h6" />
      </> : <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>}
    </svg>
  );
}

export function ExecutionEnvironmentStatus({ status, language }: { status: ExecutionEnvironment['status']; language?: string }) {
  const { t } = useTranslation(undefined, { lng: language });
  return <span className="execution-environment-status" data-status={status}>{t(`executionEnvironments.status.${status}`)}</span>;
}

export function ExecutionEnvironmentLabel({ id, environment, language }: {
  id: string;
  environment?: ExecutionEnvironment;
  language?: string;
}) {
  const { t } = useTranslation(undefined, { lng: language });
  const title = id === 'local' ? t('executionEnvironments.local') : environment?.name || id;
  return (
    <span className="execution-environment-label">
      <ExecutionEnvironmentIcon id={id} />
      <span className="execution-environment-label-name" title={title}>{title}</span>
      {environment && <ExecutionEnvironmentStatus status={environment.status} language={language} />}
    </span>
  );
}

export function ExecutionEnvironmentPicker({
  id, label, environments, value, onChange, disabled, allowAll, canSelect, compact, className, language,
  placeholder, includeUnlistedLocal = true,
}: Omit<ChoicePickerProps, 'label' | 'emptyLabel' | 'valueLabel'> & {
  label?: string;
  environments: ExecutionEnvironment[];
  allowAll?: boolean;
  canSelect?: (environment: ExecutionEnvironment) => boolean;
  compact?: boolean;
  className?: string;
  language?: string;
  placeholder?: string;
  includeUnlistedLocal?: boolean;
}) {
  const { t } = useTranslation(undefined, { lng: language });
  const selected = environments.find(environment => environment.id === value);
  const local = environments.find(environment => environment.id === 'local');
  const options = [
    ...(allowAll ? [{ id: '', name: t('executionEnvironments.all'), environment: undefined }] : []),
    ...(local || includeUnlistedLocal ? [{ id: 'local', name: t('executionEnvironments.local'), environment: local }] : []),
    ...environments.filter(environment => environment.id !== 'local').map(environment => ({
      id: environment.id, name: environment.name, environment,
    })),
    ...(value && value !== 'local' && !selected ? [{ id: value, name: value, environment: undefined }] : []),
  ].map(({ id, name, environment }) => ({
    value: id,
    label: name || id,
    description: environment && environmentDeviceSummary(environment),
    leading: <span className="execution-environment-option-icon"><ExecutionEnvironmentIcon id={id} /></span>,
    trailing: environment && <ExecutionEnvironmentStatus status={environment.status} language={language} />,
    disabled: !!environment && id !== value && canSelect?.(environment) === false,
  }));

  const title = label ?? t('executionEnvironments.title');
  const isPlaceholder = !value && placeholder !== undefined;
  return (
    <ChoicePicker id={id} label={title} mobileTitle={title} value={value} options={options}
      className={['execution-environment-picker', compact && 'execution-environment-picker-compact',
        isPlaceholder && 'execution-environment-picker-placeholder', className].filter(Boolean).join(' ')}
      valueLabel={isPlaceholder ? placeholder : undefined}
      leading={!isPlaceholder && <ExecutionEnvironmentIcon id={value} />}
      trailing={selected && <ExecutionEnvironmentStatus status={selected.status} language={language} />}
      disabled={disabled} preferBelow
      onChange={next => { if (next !== value) onChange(next); }} />
  );
}

export function ExecutionEnvironmentScope({ environments, value, onChange, disabled }: {
  environments: ExecutionEnvironment[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const selected = environments.find(environment => environment.id === value);
  const canSwitch = environments.some(environment => environment.id !== 'local') || value !== 'local';
  return (
    <div className="execution-environment-scope">
      {canSwitch ? <>
        <label htmlFor={labelId}>{t('executionEnvironments.title')}</label>
        <ExecutionEnvironmentPicker id={labelId} environments={environments} value={value}
          onChange={onChange} disabled={disabled} />
      </> : <>
        <span>{t('executionEnvironments.title')}</span>
        <ExecutionEnvironmentLabel id={value} environment={selected} />
      </>}
    </div>
  );
}
