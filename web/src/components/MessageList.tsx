import { Fragment, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useCallback, useState, type UIEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { useMessageListScrollbarGutter } from '../hooks/useMessageListScrollbarGutter';
import { Message, MessageRoleEnum, type JobAgentIdentity } from '../types';
import type { MessageReplyTarget, SessionMessageTarget } from '../types/message';
import { createChatTimelineProjector, timelineTurnStart } from '../utils/chatTimeline';
import { flashChatBackground, focusTimelineRow } from '../utils/chatTimelineScroll';
import type { IconShareInfo } from '../utils/url';
import { AIProviderIdentityIcon } from './AIProviderIdentityIcon';
import { AgentAvatar } from './AgentAvatar';
import { ExecutionEnvironmentIcon, ReplyExecutionEnvironment } from './ExecutionEnvironmentPicker';
import { ReplyProcessSummary, ToolActivityGroup } from './ChatExecution';
import { MessageItem } from './MessageItem';
import { UserMessageNavigator } from './UserMessageNavigator';
import { WelcomeHero } from './WelcomeHero';
import './MessageList.css';

interface MessageListProps {
  messages: Message[];
  isLoading: boolean;
  /** Preparation label before there is model output. */
  loadingLabel?: string;
  onSendMessage?: (message: string, imageUrls?: string[]) => void;
  onReply?: (reply: MessageReplyTarget) => void;
  onSelectSession?: (id: string) => void;
  focusedSession?: boolean;
  aiProviderIconUrl?: string;
  aiProviderDisplayName?: string;
  resolveAIProviderForSession?: (sessionId?: string) => { iconUrl?: string; displayName?: string; modelName?: string; thoughtLevelName?: string };
  resolveHandoffProvider?: (reference: string) => { iconUrl?: string; displayName: string };
  executionEnvironments?: ExecutionEnvironment[];
  resolveSessionLocation?: (sessionId: string) => { environmentId?: string; workdir?: string; manusEnvironment?: string } | null;
  agent?: JobAgentIdentity;
  jobId?: string;
  environmentId?: string;
  workdir?: string;
  shareToken?: string;
  followBottom?: boolean;
  timelineSessionId?: string;
  activeRoundStartedAt?: number;
  scrollContextKey?: string;
  hasMoreEarlier?: boolean;
  onNeedEarlier?: (minimumTurns: number, pageLimit?: number, signal?: AbortSignal, target?: SessionMessageTarget) => Promise<number>;
  messageTarget?: SessionMessageTarget;
  controlsRef?: React.RefObject<MessageListHandle | null>;
  onTimelineViewChange?: (state: TimelineViewState) => void;
}

/**
 * Timeline mode published to the parent. Mirrors the iOS split: browsing
 * (= free reading, auto-scroll off) vs following (= pinned to the latest
 * message). `hasPending` distinguishes the two floating-button labels:
 * "回到底部" when nothing moved below the fold, "有新消息" once it did.
 */
export interface TimelineViewState {
  browsing: boolean;
  hasPending: boolean;
}

/**
 * Imperative commands exposed to the parent (JobChat) so a single event
 * handler can leave browsing mode and scroll in one go — without waiting for
 * a state round-trip through props. The mode itself travels the other way,
 * through `onTimelineViewChange`.
 */
export interface MessageListHandle {
  /**
   * Leave browsing mode AND scroll to the bottom unconditionally — the
   * explicit "take me to the newest content" gesture (send, floating button).
   */
  forceFollowAndScrollToBottom: () => void;
  jumpToMessage: (messageId: string, thinking?: boolean) => void;
  focusRecentMessage: (sessionId?: string) => boolean;
}

const INITIAL_MESSAGE_COUNT = 80;
const EARLIER_TURN_COUNT = 4;
const AUTOMATIC_HISTORY_PAGE_LIMIT = 8;
const TOP_LOAD_THRESHOLD_PX = 48;

interface TimelineWindowState {
  contextKey?: string;
  skippedMessageCount?: number;
  firstMessageId?: string;
}

interface PrependAnchor {
  element: HTMLElement | null;
  messageId?: string;
  top: number;
  scrollHeight: number;
  scrollTop: number;
}

interface EarlierPageRequest {
  anchor: PrependAnchor | null;
  automatic: boolean;
  controller: AbortController;
}

/**
 * First message node that a prepended page pushes down. Pinned round heads are
 * skipped: they stand for a message above the window and stay put across a
 * prepend, so anchoring on one would measure a zero delta and let the reading
 * position jump by the height of the newly inserted page.
 */
function firstMessageElement(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-message-id]:not([data-round-head-pinned]), [data-timeline-anchor]');
}

function findMessageElement(container: HTMLElement, messageId: string): HTMLElement | null {
  const id = CSS.escape(messageId);
  return container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    ?? container.querySelector(`[data-collapsed-message-id="${id}"]`)
      ?.parentElement?.querySelector<HTMLElement>('[data-timeline-anchor]')
    ?? null;
}

interface MessageJump {
  messageId: string;
  thinking: boolean;
  browse: boolean;
  highlight: boolean;
}

function findJumpTarget(container: HTMLElement, { messageId, thinking }: MessageJump) {
  const message = `[data-message-id="${CSS.escape(messageId)}"]`;
  return container.querySelector<HTMLElement>(thinking ? `${message} .thinking-header` : message);
}

function providerHandoffEndpoint(
  provider: { iconUrl?: string; displayName?: string } | undefined,
  sessionId: string | undefined,
  shareInfo: IconShareInfo | null,
) {
  const name = provider?.displayName;
  const shortId = sessionId?.slice(-6);
  const label = (id?: string) => name && id ? `${name} (${id})` : name || id || '';
  return {
    label: label(shortId),
    fullLabel: label(sessionId),
    content: (
      <span className="chat-handoff-endpoint" aria-hidden="true">
        {name && <AIProviderIdentityIcon {...provider} shareInfo={shareInfo} className="chat-handoff-icon" />}
        <span className="chat-handoff-label">
          {name}{name && shortId && ' '}
          {shortId && <span className="chat-handoff-session-id">{name ? `(${shortId})` : shortId}</span>}
        </span>
      </span>
    ),
  };
}

export function MessageList({
  messages,
  isLoading,
  loadingLabel,
  onSendMessage,
  onReply,
  onSelectSession,
  focusedSession,
  aiProviderIconUrl,
  aiProviderDisplayName,
  resolveAIProviderForSession,
  resolveHandoffProvider,
  executionEnvironments,
  resolveSessionLocation,
  agent,
  jobId,
  environmentId,
  workdir,
  shareToken,
  followBottom = true,
  timelineSessionId,
  activeRoundStartedAt,
  scrollContextKey,
  hasMoreEarlier = false,
  onNeedEarlier,
  messageTarget,
  controlsRef,
  onTimelineViewChange,
}: MessageListProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const historyControlRef = useRef<HTMLDivElement>(null);
  const lastScrollTopRef = useRef(0);
  const prevIsLoadingRef = useRef(isLoading);
  const prevFollowBottomRef = useRef(followBottom);
  const prevScrollContextKeyRef = useRef<string | undefined>(undefined);
  // Track whether the user has intentionally scrolled away from the bottom.
  // When true, we stop auto-scrolling so the user can read history in peace.
  const userScrolledUpRef = useRef(false);
  const pendingPrependAnchorRef = useRef<PrependAnchor | null>(null);
  const earlierPageRequestRef = useRef<EarlierPageRequest | null>(null);
  // Latest-bubble fingerprint taken the moment browsing started; any drift
  // means new content arrived while the user was reading history.
  const browsingFingerprintRef = useRef<string | null>(null);
  const hasPendingNewMessagesRef = useRef(false);
  // Re-render trigger for the floating-button state; the scroll positions
  // themselves live in refs so scrolling never re-renders the timeline.
  const [, setScrollUiVersion] = useState(0);
  const [timelineWindow, setTimelineWindow] = useState<TimelineWindowState>({
    contextKey: scrollContextKey,
  });
  const [timelineScrollable, setTimelineScrollable] = useState<boolean>();
  const [automaticHistoryPages, setAutomaticHistoryPages] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [openToolGroups, setOpenToolGroups] = useState(() => new Set<string>());
  const [openToolCalls, setOpenToolCalls] = useState(() => new Set<string>());
  const [openProcesses, setOpenProcesses] = useState(() => new Set<string>());
  const [projectTimeline] = useState(createChatTimelineProjector);
  const pendingJumpRef = useRef<MessageJump | null>(null);
  const jumpHighlightRef = useRef<Animation>(undefined);
  const revealedTargetRef = useRef<SessionMessageTarget | undefined>(undefined);
  const [seekResult, setSeekResult] = useState<{ target: SessionMessageTarget; error?: string }>();
  const hasTarget = !!messageTarget && messages.some(message => message.id === messageTarget.messageId
    && message.sessionId === messageTarget.sessionId && !message.roundHeadPinned);
  const locatingTarget = !!messageTarget && !hasTarget && hasMoreEarlier && !!onNeedEarlier && seekResult?.target !== messageTarget;

  useMessageListScrollbarGutter(containerRef);

  // A pinned round head stands for a message that lives ABOVE the loaded
  // window, and pinning exists precisely so the user can still see the message
  // that started the round. It sits at the very front, which is exactly what a
  // tail-anchored window drops first, so keep it out of the quota and always
  // render it. It is not "hidden earlier history" either — the counter below
  // drives the load-earlier affordance and must ignore it.
  let pinnedHeadCount = 0;
  while (pinnedHeadCount < messages.length && messages[pinnedHeadCount].roundHeadPinned === true) pinnedHeadCount++;
  const bodyMessageCount = messages.length - pinnedHeadCount;
  // While reading revealed history, hold the start across streaming updates.
  const currentWindow = timelineWindow.contextKey === scrollContextKey ? timelineWindow : undefined;
  const anchoredIndex = currentWindow?.firstMessageId
    ? messages.findIndex((message) => message.id === currentWindow.firstMessageId)
    : -1;
  const fixedSkip = anchoredIndex >= pinnedHeadCount
    ? anchoredIndex - pinnedHeadCount
    : currentWindow?.skippedMessageCount;
  const skippedMessageCount = fixedSkip != null && fixedSkip < bodyMessageCount
    ? fixedSkip
    : Math.max(0, bodyMessageCount - INITIAL_MESSAGE_COUNT);
  const firstVisibleMessageIndex = timelineTurnStart(
    messages, pinnedHeadCount + skippedMessageCount, pinnedHeadCount, timelineSessionId,
  );
  const hiddenMessageCount = firstVisibleMessageIndex - pinnedHeadCount;
  const hasEarlierHistory = hiddenMessageCount > 0 || (hasMoreEarlier && !!onNeedEarlier);
  const hasTimelineContent = messages.length > 0 || hasEarlierHistory;
  const canScrollTimeline = useCallback(() => {
    const el = containerRef.current;
    if (!el?.clientHeight) return undefined;
    // A history control can itself create overflow in an otherwise short list.
    const controlHeight = historyControlRef.current?.offsetHeight ?? 0;
    return el.scrollHeight - el.clientHeight - controlHeight > 1;
  }, []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setTimelineScrollable(canScrollTimeline());
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [canScrollTimeline, hasTimelineContent]);

  const { rows: timelineRows, phase, hasLiveProcess } = useMemo(() => projectTimeline([
    ...messages.slice(0, pinnedHeadCount),
    ...messages.slice(firstVisibleMessageIndex),
  ], openProcesses, {
    defaultSessionId: timelineSessionId,
    hasUnloadedEarlier: hasMoreEarlier && firstVisibleMessageIndex === pinnedHeadCount,
    isRunning: isLoading,
    activeRoundStartedAt,
  }), [activeRoundStartedAt, firstVisibleMessageIndex, hasMoreEarlier, isLoading, messages, openProcesses, pinnedHeadCount, projectTimeline, timelineSessionId]);
  const userMessages = useMemo(() => messages.filter((message) => message.role === MessageRoleEnum.USER), [messages]);
  const shareInfo = useMemo(() => shareToken && jobId ? { shareToken, jobId } : null, [jobId, shareToken]);

  function resolveHandoffEndpoint(sessionId?: string, providerId?: string) {
    const provider = sessionId ? resolveAIProviderForSession?.(sessionId) : undefined;
    return provider?.displayName ? provider : providerId ? resolveHandoffProvider?.(providerId) : undefined;
  }

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  /**
   * Fingerprint of the latest visible round: which message is last plus how
   * far along it is. New appends change the id; streaming into the same
   * bubble changes the length. Compared against the snapshot taken when the
   * user started browsing to decide between "回到底部" and "有新消息".
   */
  const latestFingerprint = useCallback(() => {
    const last = messages[messages.length - 1];
    if (!last) return '';
    const progress = last.content.length
      + (last.role === MessageRoleEnum.TOOL ? last.toolCallArgs.length : 0)
      + (last.role === MessageRoleEnum.ASSISTANT ? (last.thinkingContent?.length ?? 0) : 0);
    return `${last.id}:${progress}`;
  }, [messages]);

  const markFollowing = useCallback(() => {
    userScrolledUpRef.current = false;
    browsingFingerprintRef.current = null;
    hasPendingNewMessagesRef.current = false;
    pendingPrependAnchorRef.current = null;
    if (earlierPageRequestRef.current) earlierPageRequestRef.current.anchor = null;
    setScrollUiVersion((v) => v + 1);
  }, []);

  const beginBrowsing = useCallback(() => {
    if (userScrolledUpRef.current) return;
    userScrolledUpRef.current = true;
    const request = earlierPageRequestRef.current;
    if (request?.automatic) {
      request.controller.abort();
      earlierPageRequestRef.current = null;
      setLoadingEarlier(false);
    }
    if (fixedSkip !== hiddenMessageCount) {
      setTimelineWindow({ contextKey: scrollContextKey, skippedMessageCount: hiddenMessageCount });
    }
    browsingFingerprintRef.current = latestFingerprint();
    hasPendingNewMessagesRef.current = false;
    setScrollUiVersion((v) => v + 1);
  }, [fixedSkip, hiddenMessageCount, latestFingerprint, scrollContextKey]);

  const forceFollowAndScrollToBottom = useCallback(() => {
    markFollowing();
    scrollToBottom();
  }, [markFollowing, scrollToBottom]);

  const revealJump = useCallback((container: HTMLElement, element: HTMLElement, jump: MessageJump) => {
    if (jump.browse) {
      if (jump.highlight && !element.hasAttribute('tabindex')) element.tabIndex = -1;
      focusTimelineRow(container, element);
      lastScrollTopRef.current = container.scrollTop;
    } else {
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (jump.highlight) {
      jumpHighlightRef.current?.cancel();
      jumpHighlightRef.current = flashChatBackground(element);
    }
  }, []);

  const jumpToMessage = useCallback((messageId: string, thinking = false, browse = false, highlight = !browse) => {
    const el = containerRef.current;
    if (!el) return;
    const jump = { messageId, thinking, browse, highlight };
    const visible = findJumpTarget(el, jump);
    if (browse) {
      earlierPageRequestRef.current?.controller.abort();
      earlierPageRequestRef.current = null;
      pendingPrependAnchorRef.current = null;
      setLoadingEarlier(false);
      if (!visible || el.scrollHeight - el.clientHeight > 1) beginBrowsing();
    }
    if (visible) {
      revealJump(el, visible, jump);
      return;
    }

    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    pendingJumpRef.current = jump;
    const isTool = messages[index].role === MessageRoleEnum.TOOL;
    if (thinking || isTool) setOpenProcesses((current) => new Set(current).add(messageId));
    if (isTool) {
      setOpenToolGroups((current) => new Set(current).add(messageId));
    }
    if (index < firstVisibleMessageIndex) {
      setTimelineWindow({ contextKey: scrollContextKey, skippedMessageCount: Math.max(0, index - pinnedHeadCount) });
    }
  }, [beginBrowsing, firstVisibleMessageIndex, messages, pinnedHeadCount, revealJump, scrollContextKey]);

  const focusRecentMessage = useCallback((sessionId?: string) => {
    const rows = Array.from(contentRef.current?.querySelectorAll<HTMLElement>(
      '[data-message-role="assistant"], [data-message-role="user"]:not([data-round-head-pinned])',
    ) ?? []);
    const row = (sessionId ? rows.filter(element => element.dataset.sessionId === sessionId).at(-1) : undefined) ?? rows.at(-1);
    if (!row?.dataset.messageId) return false;
    jumpToMessage(row.dataset.messageId, false, true, true);
    return true;
  }, [jumpToMessage]);

  useLayoutEffect(() => {
    const jump = pendingJumpRef.current;
    const container = containerRef.current;
    if (!jump || !container) return;
    const target = findJumpTarget(container, jump);
    pendingJumpRef.current = null;
    if (target) revealJump(container, target, jump);
  });

  // Synchronous command API for the send gesture and the floating button.
  useImperativeHandle(controlsRef, () => ({
    forceFollowAndScrollToBottom,
    jumpToMessage,
    focusRecentMessage,
  }), [focusRecentMessage, forceFollowAndScrollToBottom, jumpToMessage]);

  // Render-time pending-flag maintenance: while browsing, drift between the
  // latest-bubble fingerprint and the browsing snapshot means new content
  // arrived (or kept streaming) below the fold; toggle the flag and request a
  // render so the parent's floating button can swap labels. Runs only when
  // the inputs can actually change: browsing active, fingerprint taken.
  if (userScrolledUpRef.current && browsingFingerprintRef.current != null) {
    const pending = latestFingerprint() !== browsingFingerprintRef.current;
    if (pending !== hasPendingNewMessagesRef.current) {
      hasPendingNewMessagesRef.current = pending;
      setScrollUiVersion((v) => v + 1);
    }
  }

  // Publish the mode to the parent. The refs above are the source of truth
  // and every write to them is paired with a re-render, so reading them here
  // yields the value of the paint being prepared. Notifying through an effect
  // (rather than letting the parent read the refs) is what makes the floating
  // button appear on a conversation that is otherwise idle: a scroll
  // re-renders this component only, never its parent.
  const timelineBrowsing = userScrolledUpRef.current;
  const timelineHasPending = timelineBrowsing && hasPendingNewMessagesRef.current;
  useEffect(() => {
    onTimelineViewChange?.({ browsing: timelineBrowsing, hasPending: timelineHasPending });
  }, [onTimelineViewChange, timelineBrowsing, timelineHasPending]);

  const loadEarlierMessages = useCallback((mode: 'manual' | 'automatic' | 'navigator' = 'manual') => {
    const el = containerRef.current;
    const fromNavigator = mode === 'navigator';
    if (!el || !(fromNavigator ? hasMoreEarlier && onNeedEarlier : hasEarlierHistory)
      || locatingTarget || pendingPrependAnchorRef.current || earlierPageRequestRef.current) return;
    const automatically = mode === 'automatic';
    if (automatically) setAutomaticHistoryPages((count) => count + 1);

    const element = mode === 'manual' ? firstMessageElement(el) : null;
    const anchor: PrependAnchor | null = mode !== 'manual' ? null : {
      element,
      messageId: element?.dataset.messageId ?? element?.dataset.timelineAnchor,
      top: element ? element.getBoundingClientRect().top - el.getBoundingClientRect().top : 0,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
    };

    // Reveal whole turns already in memory before spending the network budget.
    let remainingTurns = automatically ? 1 : EARLIER_TURN_COUNT;
    // The navigator already lists every loaded user message.
    let nextIndex = fromNavigator ? pinnedHeadCount : firstVisibleMessageIndex;
    while (nextIndex > pinnedHeadCount && remainingTurns > 0) {
      nextIndex--;
      if (messages[nextIndex].role === MessageRoleEnum.USER) remainingTurns--;
    }
    const nextSkip = nextIndex - pinnedHeadCount;
    const revealHistory = (restoreAnchor: PrependAnchor | null) => {
      pendingPrependAnchorRef.current = restoreAnchor;
      setTimelineWindow({ contextKey: scrollContextKey, skippedMessageCount: nextSkip });
    };

    if (remainingTurns === 0 || !hasMoreEarlier || !onNeedEarlier) {
      if (nextSkip < hiddenMessageCount) revealHistory(anchor);
      return;
    }
    const request = { anchor, automatic: automatically, controller: new AbortController() };
    if (fromNavigator) {
      // Prepending options keeps the first rendered row in place until the reader selects a target.
      setTimelineWindow({
        contextKey: scrollContextKey,
        skippedMessageCount: hiddenMessageCount,
        firstMessageId: messages[firstVisibleMessageIndex]?.id,
      });
    }
    earlierPageRequestRef.current = request;
    setLoadingEarlier(true);
    const finish = (loadedCount: number) => {
      if (earlierPageRequestRef.current !== request) return;
      earlierPageRequestRef.current = null;
      setLoadingEarlier(false);
      if (!fromNavigator && (loadedCount > 0 || nextSkip < hiddenMessageCount)) revealHistory(request.anchor);
    };
    void onNeedEarlier(remainingTurns, automatically ? 1 : undefined, request.controller.signal).then(finish, () => {
      if (automatically && earlierPageRequestRef.current === request) {
        setAutomaticHistoryPages(AUTOMATIC_HISTORY_PAGE_LIMIT);
      }
      finish(0);
    });
  }, [firstVisibleMessageIndex, hasEarlierHistory, hasMoreEarlier, hiddenMessageCount, locatingTarget, messages, onNeedEarlier, pinnedHeadCount, scrollContextKey]);

  // Restore the viewport after prepending a page. Prefer the first existing
  // message as a real DOM anchor because message heights are variable; fall
  // back to the scroll-height delta if that message did not render a node.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const pending = pendingPrependAnchorRef.current;
    if (pending) {
      const element = pending.element?.isConnected
        ? pending.element
        : pending.messageId && findMessageElement(el, pending.messageId);
      if (element) {
        el.scrollTop += element.getBoundingClientRect().top - el.getBoundingClientRect().top - pending.top;
      } else {
        el.scrollTop = pending.scrollTop + el.scrollHeight - pending.scrollHeight;
      }
      lastScrollTopRef.current = el.scrollTop;
      pendingPrependAnchorRef.current = null;
    }
  }, [timelineWindow]);

  // Listen to user scroll events to detect manual scroll-up.
  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const { scrollTop, scrollHeight, clientHeight } = el;
    if (scrollTop === lastScrollTopRef.current) return;
    const movedUp = scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = scrollTop;
    const anchor = earlierPageRequestRef.current?.anchor;
    if (anchor && anchor.scrollTop !== scrollTop) {
      anchor.top += anchor.scrollTop - scrollTop;
      anchor.scrollTop = scrollTop;
    }
    const scrollRange = scrollHeight - clientHeight;
    if (scrollRange <= 1) return;
    if (movedUp && hasEarlierHistory && scrollTop <= Math.min(TOP_LOAD_THRESHOLD_PX, scrollRange / 2)) {
      beginBrowsing();
      loadEarlierMessages();
    } else if (scrollRange - scrollTop <= Math.min(80, scrollRange / 2)) {
      if (userScrolledUpRef.current) markFollowing();
    } else if (movedUp) {
      beginBrowsing();
    }
  }, [beginBrowsing, hasEarlierHistory, loadEarlierMessages, markFollowing]);

  useEffect(() => {
    if (timelineScrollable !== false || !hasEarlierHistory || automaticHistoryPages >= AUTOMATIC_HISTORY_PAGE_LIMIT
      || loadingEarlier || userScrolledUpRef.current) return;
    if (canScrollTimeline() === false) loadEarlierMessages('automatic');
  }, [automaticHistoryPages, canScrollTimeline, hasEarlierHistory, loadingEarlier, loadEarlierMessages, timelineScrollable]);

  const showEarlierControl = hasEarlierHistory && (timelineScrollable === true || timelineBrowsing
    || (automaticHistoryPages >= AUTOMATIC_HISTORY_PAGE_LIMIT && !loadingEarlier));

  // When switching jobs/sessions, always land at the bottom once so the latest
  // content in that context is visible immediately.
  useLayoutEffect(() => {
    if (prevScrollContextKeyRef.current === scrollContextKey) return;
    prevScrollContextKeyRef.current = scrollContextKey;
    userScrolledUpRef.current = false;
    browsingFingerprintRef.current = null;
    hasPendingNewMessagesRef.current = false;
    pendingPrependAnchorRef.current = null;
    earlierPageRequestRef.current?.controller.abort();
    earlierPageRequestRef.current = null;
    setAutomaticHistoryPages(0);
    setLoadingEarlier(false);
    pendingJumpRef.current = null;
    setOpenToolGroups(new Set());
    setOpenToolCalls(new Set());
    setOpenProcesses(new Set());
    setTimelineWindow({ contextKey: scrollContextKey });
    scrollToBottom();
  }, [scrollContextKey, scrollToBottom]);

  const seekEarlier = useEffectEvent((target: SessionMessageTarget, signal: AbortSignal) => (
    onNeedEarlier?.(Infinity, Infinity, signal, target)
  ));

  useEffect(() => {
    if (!messageTarget || !locatingTarget) return;
    const controller = new AbortController();
    earlierPageRequestRef.current?.controller.abort();
    earlierPageRequestRef.current = null;
    pendingPrependAnchorRef.current = null;
    setLoadingEarlier(false);
    void seekEarlier(messageTarget, controller.signal)?.then(
      () => {
        if (!controller.signal.aborted) setSeekResult({ target: messageTarget });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setSeekResult({ target: messageTarget, error: String(error) });
      },
    );
    return () => controller.abort();
  }, [locatingTarget, messageTarget]);

  useLayoutEffect(() => {
    if (!messageTarget || !hasTarget || revealedTargetRef.current === messageTarget) return;
    revealedTargetRef.current = messageTarget;
    jumpToMessage(messageTarget.messageId, false, true, true);
  }, [hasTarget, jumpToMessage, messageTarget]);

  // Scroll to bottom when streaming starts (isLoading becomes true),
  // so users entering a page with an active SSE stream see the latest output.
  // This also resets the scrolled-up flag because a new stream is starting.
  useEffect(() => {
    if (followBottom && !prevIsLoadingRef.current && isLoading && !locatingTarget &&
        !(messageTarget && userScrolledUpRef.current)) {
      forceFollowAndScrollToBottom();
    }
    prevIsLoadingRef.current = isLoading;
  }, [followBottom, isLoading, forceFollowAndScrollToBottom, locatingTarget, messageTarget]);

  // Auto-scroll on message updates, but only if the user hasn't scrolled up.
  useEffect(() => {
    if (followBottom && !userScrolledUpRef.current) {
      scrollToBottom();
    }
  }, [followBottom, scrollToBottom, timelineRows]);

  // `followBottom=false` (Graph viewing a pre-latest session) freezes the
  // timeline: the auto-scroll effect above skips it, and the user may have
  // scrolled around inside it. What's left here is the grant-back
  // transition: the list must return to follow so the latest session's
  // stream can take the scroll position over again.
  useEffect(() => {
    if (!scrollContextKey) return;
    if (followBottom && userScrolledUpRef.current && prevFollowBottomRef.current === false) {
      forceFollowAndScrollToBottom();
    }
    prevFollowBottomRef.current = followBottom;
  }, [followBottom, forceFollowAndScrollToBottom, scrollContextKey]);

  return (
    <>
    <div
      className="message-list"
      ref={containerRef}
      data-testid="message-list"
      data-loading={isLoading ? 'true' : 'false'}
      onScroll={handleScroll}
    >
      {messageTarget && !hasTarget && (
        <div className="message-target-status" role={locatingTarget ? 'status' : 'alert'}>
          {t(locatingTarget ? 'sessionSearch.locating' : 'sessionSearch.messageMissing')}
          {!locatingTarget && seekResult?.target === messageTarget && seekResult.error && <div>{seekResult.error}</div>}
        </div>
      )}
      {showEarlierControl && (
        <div className="message-history-loader" ref={historyControlRef} data-testid="message-history-loader">
          <button type="button" disabled={loadingEarlier || locatingTarget} onClick={() => { beginBrowsing(); loadEarlierMessages(); }}>
            {loadingEarlier ? t('chat.loadingEarlierMessages') : t('chat.loadEarlierMessages')}
          </button>
        </div>
      )}
      {!hasTimelineContent ? (
        <div className="empty-state" data-testid="message-list-empty">
          <WelcomeHero
            agent={agent}
            onSuggestionClick={onSendMessage}
            disabled={isLoading}
          />
        </div>
      ) : (
        <div className="message-list-content" ref={contentRef}>
          {timelineRows.map((row) => {
            if ('handoff' in row) {
              const { id, sessions, providers } = row.handoff;
              const from = providerHandoffEndpoint(
                resolveHandoffEndpoint(sessions?.from, providers?.fromAIProviderId), sessions?.from, shareInfo,
              );
              const to = providerHandoffEndpoint(
                resolveHandoffEndpoint(sessions?.to, providers?.toAIProviderId), sessions?.to, shareInfo,
              );
              if (!from.label || !to.label) return null;
              const description = sessions ? 'chat.sessionSwitchDescription' : 'chat.providerHandoff';
              return (
                <div className="chat-handoff chat-handoff--provider" key={`handoff:${id}`} role="img"
                  data-testid={sessions ? 'session-switch' : 'provider-handoff'}
                  aria-label={t(description, { from: from.label, to: to.label })}
                  title={t(description, { from: from.fullLabel, to: to.fullLabel })}>
                  {from.content}
                  <span aria-hidden="true">→</span>
                  {to.content}
                </div>
              );
            }
            if ('replyProvider' in row) {
              const { id, sessionId, environmentId: messageEnvironmentId } = row.replyProvider;
              const resolved = resolveAIProviderForSession?.(sessionId);
              const displayName = resolved?.displayName ?? aiProviderDisplayName;
              const session = sessionId ? resolveSessionLocation?.(sessionId) : undefined;
              const replyEnvironmentId = messageEnvironmentId || session?.environmentId || environmentId || 'local';
              return (
                <div className="assistant-reply-provider" key={'provider:' + id}>
                  {agent ? (
                    <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} color={agent.color} size={22} />
                  ) : (
                    <AIProviderIdentityIcon
                      iconUrl={resolved?.iconUrl ?? aiProviderIconUrl}
                      displayName={displayName}
                      shareInfo={shareInfo}
                      className="assistant-bubble-icon-img"
                    />
                  )}
                  <span>
                    {agent?.name && `${agent.name} · `}
                    {!shareToken && (executionEnvironments || session?.manusEnvironment !== undefined) && <>
                      <ReplyExecutionEnvironment id={replyEnvironmentId}
                        environment={executionEnvironments?.find(environment => environment.id === replyEnvironmentId)}
                        manusEnvironment={session?.manusEnvironment} />
                      {' · '}
                    </>}
                    {[displayName || t('chat.assistant'), resolved?.modelName, resolved?.thoughtLevelName].filter(Boolean).join(' · ')}
                  </span>
                </div>
              );
            }
            if ('process' in row) {
              const { process, expanded } = row;
              return (
                <ReplyProcessSummary
                  key={'process:' + process.messageIds[0]}
                  process={process}
                  expanded={expanded}
                  onToggle={() => {
                    beginBrowsing();
                    setOpenProcesses((current) => {
                      const next = new Set(current);
                      if (expanded) process.messageIds.forEach((id) => next.delete(id));
                      else next.add(process.messageIds[0]);
                      return next;
                    });
                  }}
                />
              );
            }
            if ('tools' in row) {
              return (
                <ToolActivityGroup
                  key={row.tools[0].id}
                  tools={row.tools}
                  openToolGroups={openToolGroups}
                  setOpenToolGroups={setOpenToolGroups}
                  openToolCalls={openToolCalls}
                  setOpenToolCalls={setOpenToolCalls}
                  jobId={jobId}
                  workdir={workdir}
                  shareToken={shareToken}
                />
              );
            }
            const { message } = row;
            const session = message.sessionId && resolveSessionLocation?.(message.sessionId);
            const environmentHandoff = message.role === MessageRoleEnum.USER && executionEnvironments ? message.environmentHandoff : undefined;
            const fromEnvironment = environmentHandoff && executionEnvironments?.find(item => item.id === environmentHandoff.fromEnvironmentId);
            const toEnvironment = environmentHandoff && executionEnvironments?.find(item => item.id === environmentHandoff.toEnvironmentId);
            const fromName = environmentHandoff?.fromEnvironmentId === 'local' ? t('executionEnvironments.local')
              : fromEnvironment?.name || environmentHandoff?.fromEnvironmentId;
            const toName = environmentHandoff?.toEnvironmentId === 'local' ? t('executionEnvironments.local')
              : toEnvironment?.name || environmentHandoff?.toEnvironmentId;
            return (
              <Fragment key={message.id}>
                {environmentHandoff && (
                  <div className="chat-handoff" role="img" data-testid="environment-handoff"
                    aria-label={t('executionEnvironments.chatHandoff', { from: fromName, to: toName })}>
                    <span className="chat-handoff-endpoint" aria-hidden="true">
                      <ExecutionEnvironmentIcon id={environmentHandoff.fromEnvironmentId} environment={fromEnvironment} />
                      <span className="chat-handoff-name">{fromName}</span>
                    </span>
                    <span aria-hidden="true">→</span>
                    <span className="chat-handoff-endpoint" aria-hidden="true">
                      <ExecutionEnvironmentIcon id={environmentHandoff.toEnvironmentId} environment={toEnvironment} />
                      <span className="chat-handoff-name">{toName}</span>
                    </span>
                  </div>
                )}
                <MessageItem message={message} showThinking={row.showThinking} jobId={jobId}
                  showSessionId={!focusedSession} onSelectSession={onSelectSession}
                  onReply={message.sessionOrder || focusedSession ? onReply : undefined}
                  workdir={message.workdir || (session && session.workdir) || workdir}
                  environmentId={message.environmentId || (session && session.environmentId) || environmentId} shareToken={shareToken}
                  showReplyFooter={row.showReplyFooter} roundStartedAt={row.roundElapsed?.startedAt} roundFinishedAt={row.roundElapsed?.finishedAt}
                  navigationTarget />
              </Fragment>
            );
          })}
          {isLoading && messages.length > 0 && !hasLiveProcess && (
            <div className="loading-indicator" data-testid="message-loading-indicator">
              <div className="loading-dots">
                <span />
                <span />
                <span />
              </div>
              <span>{phase ? t(`chat.replyProcess.${phase}`) : loadingLabel ?? t('chat.thinking')}</span>
            </div>
          )}
        </div>
      )}
    </div>
    <UserMessageNavigator key={scrollContextKey} entries={userMessages} timeline={containerRef} content={contentRef}
      onJump={(id) => jumpToMessage(id, false, true)} loadingEarlier={loadingEarlier}
      onLoadEarlier={hasMoreEarlier && onNeedEarlier ? () => loadEarlierMessages('navigator') : undefined} />
    </>
  );
}
