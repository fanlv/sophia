import { MessageRoleEnum, MessageStatusEnum, ToolCallStatusEnum } from './protocol';

interface BaseMessage {
  id: string;
  role: MessageRoleEnum;
  createdAt: number;
  status: MessageStatusEnum;
  content: string;
  sessionId?: string;
  sessionOrder?: number;
  environmentId?: string;
  workdir?: string;
  clientMessageId?: string;
  pending?: boolean;
  /**
   * True for the stand-in copy of the user message that opened the round the
   * loaded window is showing. The real record is already on disk but sits
   * above the newest page, so no page can position this copy: it is pinned to
   * the front of the window until backwards paging brings the real record in.
   */
  roundHeadPinned?: boolean;
}

export interface FileAttachment {
  path: string;
  name: string;
  mimeType?: string;
  size?: number;
}

export interface TokenUsage {
  totalTokens: number;
  estimated: boolean;
}

export interface RoundUsage extends TokenUsage {
  cost?: { amount: number; currency: string; delta?: number };
  providerAccountId?: string;
  id: string;
  startedAt?: number;
  finishedAt?: number;
  tokensPerSecond?: number;
  tokensPerSecondEstimated?: boolean;
}

export interface HandoffPromptReference {
  sessionId: string;
  messageId: string;
}

export interface AIProviderHandoff {
  fromAIProviderId: string;
  toAIProviderId: string;
}

export interface ExecutionEnvironmentHandoff {
  fromEnvironmentId: string;
  toEnvironmentId: string;
}

export interface UserMessage extends BaseMessage {
  role: MessageRoleEnum.USER;
  deliveryStatus?: 'sending' | 'sent' | 'failed';
  sendError?: string;
  imageUrls?: string[];
  fileAttachments?: FileAttachment[];
  handoffPrompt?: HandoffPromptReference;
  providerHandoff?: AIProviderHandoff;
  environmentHandoff?: ExecutionEnvironmentHandoff;
  reply?: MessageReplyTarget;
  // True for the script of a Graph Shell node's display session. Rendered as
  // preformatted text (not markdown) so newlines and shell syntax survive.
  isShellOutput?: boolean;
}

export interface AssistantMessage extends BaseMessage {
  role: MessageRoleEnum.ASSISTANT;
  name?: string;
  thinkingContent?: string;
  isThinking?: boolean;
  isShellOutput?: boolean;
  /** Server timestamp; createdAt can fall back to nearby history entries. */
  startedAt?: number;
  /** Timestamp when the assistant bubble finished (TEXT_MESSAGE_END). */
  finishedAt?: number;
  /** Timestamp when deep thinking ended (first non-thinking delta or isThinking flip). */
  thinkingFinishedAt?: number;
  roundUsage?: RoundUsage;
}

export interface ToolMessage extends BaseMessage {
  role: MessageRoleEnum.TOOL;
  toolCallId: string;
  toolCallName: string;
  toolCallArgs: string;
  toolCallStatus: ToolCallStatusEnum;
  parentMessageId?: string;
  startedAt?: number;
  finishedAt?: number;
  // placeholderReason carries the reason string (canceled /
  // interrupted / superseded) the server included when the backend
  // synthesised a placeholder tool result. Only populated when
  // toolCallStatus === Placeholder.
  placeholderReason?: string;
}

/**
 * System messages are transient UI feedback — e.g. slash-command results
 * pushed as a COMMAND_SYSTEM_MESSAGE SSE event. They are not saved to the
 * Job's message history and disappear on page refresh.
 */
export interface SystemMessage extends BaseMessage {
  role: MessageRoleEnum.SYSTEM;
  // Canonical command that produced this message (e.g. "/agent", "/job").
  // The renderer uses this to turn list items in /ws list / /job list output
  // into clickable "run /ws N" / "run /job N" links. Empty for messages that
  // shouldn't be parsed.
  commandSource?: string;
}

export type Message = UserMessage | AssistantMessage | ToolMessage | SystemMessage;

export interface SessionMessageTarget {
  sessionId: string;
  messageId: string;
}

export interface MessageReplyTarget extends SessionMessageTarget {
  quote: string;
}

export interface TimerJobReference {
  jobId: string;
  executionId: string;
  agentId?: string;
}

export interface ScheduleInfo {
  kind?: 'graph' | 'prompt';
  prompt?: string;
  aiProviderId?: string;
  modelId?: string;
  runAt?: string;
  timeZone?: string;
  endDate?: string;
  maxRuns?: number;
  planState?: string;
  stateReason?: string;
  workflowVersion?: string;
  approvalPreview?: string;
  id: string;
  name: string;
  enabled: boolean;
  cronExpr: string;
  graphWorkflowId?: string;
  agentId: string;
  environmentId?: string;
  providerRevision?: string;
  workdir?: string;
  maxConcurrent?: number;
  timeout?: number;
  lastRunAt?: number;
  lastRunJobID?: string;
  lastStatus?: string;
  latestJob?: TimerJobReference;
  lastTriggerError?: string;
  nextRunAt?: number;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

