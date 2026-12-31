import { createContext } from 'react';
import type { JobListCache } from '../hooks/useJobList';

interface SidebarToolAction {
  onClick: () => void;
  open?: boolean;
  disabled?: boolean;
  title?: string;
}

export interface SidebarToolActions {
  compactView?: { pressed: boolean; onClick: () => void };
  onOpenTaskList?: () => void;
  onOpenTerminal?: () => void;
  files?: SidebarToolAction;
  instructions?: SidebarToolAction;
}

export const SidebarContext = createContext<{
  closeDrawer: () => void;
  setToolActions: (actions: SidebarToolActions | undefined) => void;
  setJobListCache: (cache: JobListCache | undefined) => void;
} | null>(null);
