import { useTranslation } from 'react-i18next';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { ExecutionEnvironmentPicker } from './ExecutionEnvironmentPicker';

export function ChatExecutionEnvironmentPicker({
  environments, value, defaultEnvironmentId, reply, disabled, onChange,
}: {
  environments: ExecutionEnvironment[];
  value: string;
  defaultEnvironmentId: string;
  reply?: boolean;
  disabled?: boolean;
  onChange: (environmentId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <ExecutionEnvironmentPicker composer environments={environments} value={value} disabled={disabled}
      defaultChoice={{ label: t(reply ? 'executionEnvironments.followConversation' : 'executionEnvironments.followAgent'), environmentId: defaultEnvironmentId }}
      canSelect={environment => environment.canExecute !== false && environment.status === 'online'}
      onChange={onChange} />
  );
}
