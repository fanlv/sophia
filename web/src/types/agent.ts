export interface AgentSummary {
  id: string;
  title: string;
  description: string;
  workdir: string;
  workdirTemplate?: string;
  workdirError?: string;
  environmentId?: string;
  bindingVersion?: number;
  defaultAIProvider?: string;
  defaultModel?: string;
  defaultAcpMode?: string;
  defaultThoughtLevel?: string;
  avatarUrl?: string;
  isMain?: boolean;
  color?: string;
  favorite?: boolean;
  sortOrder?: number;
}

export interface AgentRecord extends AgentSummary {
  version: number;
  favorite: boolean;
  sortOrder: number;
}

export interface JobAgentIdentity {
  id: string;
  name: string;
  color?: string;
  avatarUrl?: string;
  deleted?: boolean;
}
