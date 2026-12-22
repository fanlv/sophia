import { createContext } from 'react';

export const SidebarContext = createContext<{
  toolsTarget: HTMLDivElement | null;
  closeDrawer: () => void;
} | null>(null);
