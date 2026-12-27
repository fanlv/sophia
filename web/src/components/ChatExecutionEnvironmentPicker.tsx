import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { DirPicker } from './DirPicker';
import { ExecutionEnvironmentPicker } from './ExecutionEnvironmentPicker';

export function ChatExecutionEnvironmentPicker({
  environments, value, defaultEnvironmentId, reply, disabled, onChange, folder,
}: {
  environments: ExecutionEnvironment[];
  value: string;
  defaultEnvironmentId: string;
  reply?: boolean;
  disabled?: boolean;
  onChange: (environmentId: string) => void;
  folder?: { environmentId: string; workdir: string; onChange: (workdir: string) => void };
}) {
  const { t } = useTranslation();
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const directoryLabel = t('executionEnvironments.chatWorkdir');
  return <>
    <ExecutionEnvironmentPicker composer environments={environments} value={value} disabled={disabled}
      defaultChoice={{ label: t(reply ? 'executionEnvironments.followConversation' : 'executionEnvironments.followAgent'), environmentId: defaultEnvironmentId }}
      canSelect={environment => environment.canExecute !== false && environment.status === 'online'}
      onChange={onChange} />
    {folder && <button className="model-tag chat-execution-directory" type="button" disabled={disabled}
      aria-label={directoryLabel} title={folder.workdir || directoryLabel} onClick={() => setPickingDirectory(true)}>
      <FolderOpen size={15} aria-hidden />
      <span>{folder.workdir || directoryLabel}</span>
    </button>}
    {pickingDirectory && folder && <DirPicker key={folder.environmentId} environmentId={folder.environmentId}
      initialPath={folder.workdir} onCancel={() => setPickingDirectory(false)}
      onConfirm={path => { folder.onChange(path); setPickingDirectory(false); }} />}
  </>;
}
