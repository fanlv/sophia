import { lazy, Suspense } from 'react';
import { useAuthPrincipal } from '../auth';
import { useTaskList } from '../hooks/useTaskList';
import type { AgentSummary } from '../types';
import { HomeHeader } from './HomeHeader';

const TaskListDialog = lazy(() =>
  import('./TaskListDialog').then(module => ({ default: module.TaskListDialog })),
);

interface AgentViewHeaderProps {
  viewTitle?: string;
  agent?: AgentSummary;
  agents: AgentSummary[];
  refreshKey: number;
  onSelectJob: (jobId: string, agentId?: string) => void;
  onDeleteJob: (jobId: string) => void;
}

export function AgentViewHeader({ viewTitle, agent, agents, refreshKey, onSelectJob, onDeleteJob }: AgentViewHeaderProps) {
  const canReadJobs = useAuthPrincipal()?.permissions.includes('job.read') ?? false;
  const taskList = useTaskList(canReadJobs, { refreshKey });

  return (
    <>
      <HomeHeader
        viewTitle={viewTitle}
        agents={agents}
        workdir={agent?.workdir}
        environmentId={agent?.environmentId}
        terminalTarget={agent?.workdir ? { agentId: agent.id } : undefined}
        jobListCache={canReadJobs ? taskList.cache : undefined}
        onOpenTaskList={canReadJobs ? taskList.open : undefined}
      />
      {taskList.isOpen && (
        <Suspense fallback={null}>
          <TaskListDialog
            taskList={taskList}
            agents={agents}
            aiProviders={[]}
            onSelectJob={onSelectJob}
            onDeleteJob={onDeleteJob}
          />
        </Suspense>
      )}
    </>
  );
}
