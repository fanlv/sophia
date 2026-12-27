export type TerminalTarget =
  | { jobId: string; environmentId?: string; agentId?: never; workdir?: never }
  | { agentId: string; environmentId?: string; workdir?: string; jobId?: never }
  | { environmentId: string; jobId?: never; agentId?: never; workdir?: string };

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalTicket {
  id: string;
  workdir: string;
  environmentId?: string;
}

export type TerminalServerMessage =
  | { type: 'ready'; workdir: string; shell: string }
  | { type: 'exit'; exitCode: number }
  | { type: 'error'; message: string };
