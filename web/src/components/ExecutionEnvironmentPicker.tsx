import {
  Cloud, Computer, Container, Cpu, Database, Globe, HardDrive, HardDriveDownload, LaptopMinimal, Layers,
  LayoutGrid, Monitor, Network, PcCase, Router, Server, Shield, Smartphone, Sparkles, SquareTerminal, Tablet, Wifi, type LucideIcon,
} from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { environmentDeviceSummary } from '../utils/executionEnvironments';
import { ChoicePicker, type ChoicePickerProps } from './ChoicePicker';
import './ExecutionEnvironmentPicker.css';

const environmentIcons: Partial<Record<string, LucideIcon>> = {
  'server-rack': Server,
  'server-tower': PcCase,
  cloud: Cloud,
  'virtual-machine': Layers,
  database: Database,
  nas: HardDriveDownload,
  desktop: Monitor,
  workstation: Computer,
  'mac-mini': HardDrive,
  'macbook-pro': LaptopMinimal,
  tablet: Tablet,
  phone: Smartphone,
  linux: SquareTerminal,
  router: Router,
  network: Network,
  wifi: Wifi,
  globe: Globe,
  gateway: Shield,
  cpu: Cpu,
  container: Container,
};

export function ExecutionEnvironmentIcon({ id, environment, choice }: {
  id: string;
  environment?: ExecutionEnvironment;
  choice?: string;
}) {
  const icon = (choice ?? environment?.icon) || environment?.defaultIcon;
  const Icon = icon && Object.hasOwn(environmentIcons, icon) ? environmentIcons[icon] : undefined;
  const Glyph = Icon ?? (id === 'local' ? Monitor : id ? Server : LayoutGrid);
  return <Glyph className="execution-environment-icon" strokeWidth={1.7} aria-hidden="true" />;
}

export function ExecutionEnvironmentIconPicker({ id, environment, disabled, onChange }: {
  id: string;
  environment: ExecutionEnvironment;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const label = t('executionEnvironments.icon');
  const icon = environment.icon ?? '';
  const options = [
    { value: '', label: t('executionEnvironments.automaticIcon'),
      leading: <Sparkles className="execution-environment-icon" strokeWidth={1.7} aria-hidden="true" /> },
    ...Object.keys(environmentIcons).map(value => ({
      value, label: t(`executionEnvironments.iconChoices.${value}`),
      leading: <ExecutionEnvironmentIcon id={environment.id} choice={value} />,
    })),
  ];
  return (
    <div className="form-picker-field">
      <label htmlFor={id}>{label}</label>
      <ChoicePicker id={id} label={label} value={icon} options={options} disabled={disabled} iconGrid
        leading={<ExecutionEnvironmentIcon id={environment.id} environment={environment} />}
        onChange={value => { if (value !== icon) onChange(value); }} />
    </div>
  );
}

export function ReplyExecutionEnvironment({ id, environment, manusEnvironment }: {
  id: string;
  environment?: ExecutionEnvironment;
  manusEnvironment?: string;
}) {
  const { t } = useTranslation();
  if (manusEnvironment !== undefined) {
    const Icon = manusEnvironment.includes(' • ') ? Monitor : Cloud;
    return <span className="assistant-reply-environment" title={t('chat.manusDevice')}>
      <Icon className="execution-environment-icon" strokeWidth={1.7} aria-hidden="true" />
      {manusEnvironment || t('executionEnvironments.unknown')}
    </span>;
  }
  const name = id === 'local' ? t('executionEnvironments.local') : environment?.name || t('executionEnvironments.unknown');
  return <span className="assistant-reply-environment">
    <ExecutionEnvironmentIcon id={id} environment={environment} />{name}
  </span>;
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
      <ExecutionEnvironmentIcon id={id} environment={environment} />
      <span className="execution-environment-label-name" title={title}>{title}</span>
      {environment && <ExecutionEnvironmentStatus status={environment.status} language={language} />}
    </span>
  );
}

export function ExecutionEnvironmentPicker({
  id, label, environments, value, onChange, disabled, allowAll, canSelect, compact, className, language,
  placeholder, includeUnlistedLocal = true, defaultChoice, composer,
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
  defaultChoice?: { label?: string; environmentId: string };
  composer?: boolean;
}) {
  const { t } = useTranslation(undefined, { lng: language });
  const displayedId = value || defaultChoice?.environmentId || '';
  const selectedValue = defaultChoice?.label === undefined ? displayedId : value;
  const selected = environments.find(environment => environment.id === displayedId);
  const local = environments.find(environment => environment.id === 'local');
  const options = [
    ...(allowAll ? [{ id: '', name: t('executionEnvironments.all'), environment: undefined }] : []),
    ...(local || includeUnlistedLocal ? [{ id: 'local', name: t('executionEnvironments.local'), environment: local }] : []),
    ...environments.filter(environment => environment.id !== 'local').map(environment => ({
      id: environment.id, name: environment.name, environment,
    })),
    ...(selectedValue && selectedValue !== 'local' && !selected
      ? [{ id: selectedValue, name: selectedValue, environment: undefined }] : []),
  ].map(({ id, name, environment }) => ({
    value: id,
    label: name || id,
    description: environment && environmentDeviceSummary(environment),
    leading: <span className="execution-environment-option-icon"><ExecutionEnvironmentIcon id={id} environment={environment} /></span>,
    trailing: environment && <ExecutionEnvironmentStatus status={environment.status} language={language} />,
    disabled: !!environment && id !== value && canSelect?.(environment) === false,
  }));
  let defaultName: string | undefined;
  if (defaultChoice?.label !== undefined) {
    const { environmentId, label: defaultLabel } = defaultChoice;
    const environment = environments.find(item => item.id === environmentId);
    defaultName = environmentId === 'local' ? t('executionEnvironments.local') : environment?.name || environmentId;
    options.unshift({
      value: '', label: defaultLabel, description: defaultName,
      leading: <span className="execution-environment-option-icon">
        <ExecutionEnvironmentIcon id={environmentId} environment={environment} />
      </span>,
      trailing: environment && <ExecutionEnvironmentStatus status={environment.status} language={language} />,
      disabled: false,
    });
  }

  const title = label ?? t('executionEnvironments.title');
  const isPlaceholder = !value && placeholder !== undefined;
  const valueLabel = isPlaceholder ? placeholder : !value ? defaultName : undefined;
  const valueTitle = composer ? (valueLabel ?? options.find(option => option.value === selectedValue)?.label) : undefined;
  return (
    <ChoicePicker id={id} label={title} mobileTitle={title} value={selectedValue} options={options}
      className={['execution-environment-picker', compact && 'execution-environment-picker-compact',
        isPlaceholder && 'execution-environment-picker-placeholder', composer && 'execution-environment-picker-composer', className].filter(Boolean).join(' ')}
      valueLabel={valueLabel}
      valueTitle={valueTitle}
      leading={!isPlaceholder && <ExecutionEnvironmentIcon id={displayedId} environment={selected} />}
      trailing={!composer && selected ? <ExecutionEnvironmentStatus status={selected.status} language={language} /> : undefined}
      disabled={disabled} preferBelow={!composer}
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
