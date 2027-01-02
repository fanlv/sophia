import { useCallback, useContext, useEffect, useState } from 'react';
import { useConnectionStatus } from '../contexts/ConnectionStatus';
import { SidebarContext } from '../contexts/Sidebar';
import { useJobList } from './useJobList';

const AGENT_FILTER_KEY = 'home_filter_agent_id';

export function useTaskList(enabled: boolean, { prefetch = false, refreshKey }: {
  prefetch?: boolean;
  refreshKey?: number;
} = {}) {
  const { connected } = useConnectionStatus();
  const setJobListCache = useContext(SidebarContext)?.setJobListCache;
  const [open, setOpen] = useState(false);
  const [filterAgentId, setFilterAgentId] = useState(() => {
    try { return localStorage.getItem(AGENT_FILTER_KEY) || ''; } catch { return ''; }
  });
  const isOpen = enabled && open;
  const list = useJobList({
    agentId: filterAgentId || undefined,
    excludeScheduled: true,
    // The sidebar shows task sync status while the task dialog is closed.
    disabled: !enabled || !connected || !(setJobListCache || prefetch || isOpen),
    refreshKey,
  });
  const { status, lastError, lastSuccessfulSyncAt } = list.cache;

  useEffect(() => {
    if (!setJobListCache || !enabled) return;
    setJobListCache({ status, lastError, lastSuccessfulSyncAt });
    return () => setJobListCache(undefined);
  }, [setJobListCache, enabled, status, lastError, lastSuccessfulSyncAt]);

  const selectAgentFilter = (agentId: string) => {
    setFilterAgentId(agentId);
    try { localStorage.setItem(AGENT_FILTER_KEY, agentId); } catch { /* ignore */ }
  };
  const close = useCallback(() => setOpen(false), []);

  return {
    ...list,
    connected,
    filterAgentId,
    selectAgentFilter,
    isOpen,
    open: () => setOpen(true),
    close,
  };
}
