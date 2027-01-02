import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { GroupMessage } from '../components/GroupChatReply';
import { MessageRoleEnum } from '../types';
import { flashChatBackground, focusTimelineRow } from '../utils/chatTimelineScroll';
import { readGroupChatCache, subscribeToChatDeletions, writeGroupChatCache } from '../utils/groupChatCache';
import { useChatSessionCards, type RunningChatSession } from './useChatSessionCards';
import type { MessageQueueItem } from './useJobChat';

export interface HomeQueuedMessage {
  jobId: string;
  message: MessageQueueItem;
  paused?: boolean;
  pauseReason?: string;
}

export interface GroupChatPage {
  messages: GroupMessage[];
  locatedMessage?: GroupMessage;
  nextCursor: string;
  revision: string;
  unchanged?: boolean;
  runningSessions?: RunningChatSession[];
  endedSessions?: RunningChatSession[];
  homeQueue?: HomeQueuedMessage[];
  serverTime?: number;
  jobVersions?: Record<string, string>;
  jobChanges?: Record<string, { replace?: boolean; removed?: Array<{ sessionId: string; id: string }> }>;
  deletedJobs?: string[];
}

export interface GroupChatReadOptions {
  before?: string;
  revision?: string;
  session?: RunningChatSession;
  knownJobs?: Record<string, string>;
  signal: AbortSignal;
}

type ReadPage = (options: GroupChatReadOptions) => Promise<GroupChatPage>;
type History = { live: GroupChatPage[]; browsing?: GroupChatPage[]; locatedMessage?: GroupMessage; cached?: boolean };
type WindowStart = { id: string; earlierRows: number };
type TimelineJump = { id: string; highlight: boolean };

const PAGE_ROWS = 80;
const MAX_PAGES_AT_EDGE = 3;
const INITIAL_EDGES = { top: false, bottom: true, scrollable: undefined as boolean | undefined };

export const groupChatRowID = (row: GroupMessage) => `group-${row.jobId}:${row.sessionId}:${row.id}`;

function compareRows(a: GroupMessage, b: GroupMessage) {
  return a.timestamp - b.timestamp ||
    Number(a.role === MessageRoleEnum.ASSISTANT) - Number(b.role === MessageRoleEnum.ASSISTANT) ||
    a.id.localeCompare(b.id) || groupChatRowID(a).localeCompare(groupChatRowID(b));
}

function pageJobIDs(page: GroupChatPage) {
  return new Set(page.jobVersions ? Object.keys(page.jobVersions) : page.messages.map(row => row.jobId));
}

function mergeHead(previous: GroupChatPage | undefined, update: GroupChatPage): GroupChatPage {
  const versions = update.jobVersions;
  if (!previous || !versions) return update;
  const changed = new Set(update.messages.map(groupChatRowID));
  for (const [jobId, change] of Object.entries(update.jobChanges ?? {})) {
    for (const row of change.removed ?? []) changed.add(`group-${jobId}:${row.sessionId}:${row.id}`);
  }
  const retained = previous.messages.filter(row =>
    Object.hasOwn(versions, row.jobId) && previous.jobVersions?.[row.jobId] !== '' &&
    !update.jobChanges?.[row.jobId]?.replace && !changed.has(groupChatRowID(row)));
  return { ...update, messages: [...retained, ...update.messages].sort(compareRows) };
}

function removeRows(page: GroupChatPage, ids: ReadonlySet<string>, rows: ReadonlySet<string>): GroupChatPage {
  return {
    ...page,
    messages: page.messages.filter(row => !ids.has(row.jobId) && !rows.has(groupChatRowID(row))),
    jobVersions: page.jobVersions && Object.fromEntries(Object.entries(page.jobVersions).filter(([id]) => !ids.has(id))),
    runningSessions: page.runningSessions?.filter(session => !ids.has(session.jobId)),
    endedSessions: page.endedSessions?.filter(session => !ids.has(session.jobId)),
  };
}

function replaceHead(pages: GroupChatPage[], head: GroupChatPage): GroupChatPage[] {
  const [previous, firstOlder, ...rest] = pages;
  if (!previous || !head.nextCursor) return [head];
  if (head.nextCursor === previous.nextCursor) return [head, ...pages.slice(1)];

  const jobs = pageJobIDs(head);
  const overflow = previous.messages.filter(row => !jobs.has(row.jobId));
  // Without an overlapping job we cannot establish continuity across the new cursor.
  if (previous.messages.length > 0 && overflow.length === previous.messages.length) return [head];
  const overflowJobs = new Set(overflow.map(row => row.jobId));
  return [head, {
    messages: [...overflow, ...(firstOlder?.messages.filter(row => !overflowJobs.has(row.jobId)) ?? [])],
    nextCursor: firstOlder?.nextCursor ?? previous.nextCursor,
    revision: firstOlder?.revision ?? previous.revision,
  }, ...rest];
}

function projectRows(pages: GroupChatPage[], locatedMessage?: GroupMessage) {
  const messages = new Map<string, GroupMessage>();
  const seenJobs = new Set<string>();
  for (const page of pages) {
    // A page contains the complete snapshot of each included job. Prefer it as a whole
    // so a stale queue entry cannot reappear after the same job gets a session ID.
    for (const row of page.messages) {
      if (!seenJobs.has(row.jobId)) messages.set(groupChatRowID(row), row);
    }
    for (const jobId of pageJobIDs(page)) seenJobs.add(jobId);
  }
  if (locatedMessage) messages.set(groupChatRowID(locatedMessage), locatedMessage);
  return [...messages.values()].sort(compareRows);
}

function reconcileActiveRows(rows: GroupMessage[], head: GroupChatPage) {
  const currentRows = new Map(head.messages.map(row => [groupChatRowID(row), row]));
  const jobs = pageJobIDs(head);
  const running = new Map(head.runningSessions?.map(session => [session.jobId, session]));
  return rows.map(row => {
    if (row.state !== 'streaming' && row.state !== 'processing') return row;
    const current = currentRows.get(groupChatRowID(row));
    if (current) {
      return current.state === row.state ? row
        : { ...row, state: current.state, finishedAt: current.finishedAt, error: current.error };
    }
    if (row.state === 'processing') {
      // Queue processing can begin before the session appears in the running list.
      if (!jobs.has(row.jobId)) return row;
    } else {
      const session = running.get(row.jobId);
      if (session?.sessionId === row.sessionId && session.status !== 'pending' &&
          session.startedAt <= (row.startedAt ?? row.timestamp)) return row;
    }
    return { ...row, state: undefined };
  });
}

function messagesChanged(previous: GroupChatPage | undefined, latest: GroupChatPage | undefined) {
  if (previous === latest || !latest) return false;
  if (!previous || latest.messages.length !== previous.messages.length) return true;
  return latest.messages.some((row, index) => {
    const old = previous.messages[index];
    const activity = row.activity?.at(-1);
    const oldActivity = old.activity?.at(-1);
    return groupChatRowID(row) !== groupChatRowID(old) || row.title !== old.title || row.content !== old.content ||
      row.state !== old.state || row.finishedAt !== old.finishedAt || row.replying !== old.replying ||
      row.tokenUsage?.totalTokens !== old.tokenUsage?.totalTokens || row.tokenUsage?.estimated !== old.tokenUsage?.estimated ||
      row.roundUsage?.cost?.amount !== old.roundUsage?.cost?.amount ||
      row.roundUsage?.cost?.delta !== old.roundUsage?.cost?.delta ||
      row.roundUsage?.cost?.currency !== old.roundUsage?.cost?.currency ||
      row.roundUsage?.tokensPerSecond !== old.roundUsage?.tokensPerSecond ||
      row.roundUsage?.tokensPerSecondEstimated !== old.roundUsage?.tokensPerSecondEstimated ||
      row.activity?.length !== old.activity?.length || activity?.content !== oldActivity?.content ||
      activity?.toolCallStatus !== oldActivity?.toolCallStatus || activity?.inProgress !== oldActivity?.inProgress;
  });
}

function scrollEdges(node: HTMLElement) {
  const range = Math.max(0, node.scrollHeight - node.clientHeight);
  return {
    top: node.scrollTop <= 1,
    bottom: range - node.scrollTop <= Math.min(16, range / 2) + 1,
    scrollable: range > 1,
  };
}

interface TimelineAnchor {
  element: Element;
  top: number;
  reveal?: boolean;
}

function timelineRowElement(content: HTMLElement | null, id: string) {
  return document.getElementById(id) ??
    content?.querySelector<HTMLElement>(`[data-reply-row-id="${CSS.escape(id)}"]`);
}

function viewportAnchor(node: HTMLElement, content: HTMLElement | null, excludedJobs?: ReadonlySet<string>, excludedRows?: ReadonlySet<string>): TimelineAnchor | undefined {
  const viewportTop = node.getBoundingClientRect().top;
  for (const child of content?.children ?? []) {
    if (excludedJobs?.has(child.getAttribute('data-job-id') ?? '') || excludedRows?.has(child.id)) continue;
    const bounds = child.getBoundingClientRect();
    if (bounds.bottom > viewportTop) return { element: child, top: bounds.top - viewportTop };
  }
}

export function useGroupChatTimeline(active: boolean, canRead: boolean, readPage: ReadPage, layoutKey: string, userId: string | undefined,
  onRemoved: (removed: (row: GroupMessage) => boolean) => void) {
  const { sessionCards, syncSessionCards, removeSessionCards } = useChatSessionCards(userId);
  const [history, setHistory] = useState<History>({ live: [] });
  const [windowStart, setWindowStart] = useState<WindowStart>();
  const [followingRowCount, setFollowingRowCount] = useState(PAGE_ROWS);
  const [edges, setEdges] = useState(INITIAL_EDGES);
  const [pagesAtEdge, setPagesAtEdge] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierFailure, setEarlierFailure] = useState<{ cursor: string; error: string }>();
  const [loadError, setLoadError] = useState('');
  const timeline = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const reading = useRef(false);
  const scrollTop = useRef(0);
  const viewportHeight = useRef(0);
  const edgeSnapshot = useRef(INITIAL_EDGES);
  const pendingAnchor = useRef<TimelineAnchor>(undefined);
  const pendingJump = useRef<TimelineJump>(undefined);
  const jumpHighlight = useRef<Animation>(undefined);
  const connection = useRef<AbortController>(null);
  const earlierRequest = useRef<AbortController>(null);
  const polledHead = useRef<GroupChatPage>(undefined);
  const refreshGeneration = useRef(0);
  const locateGeneration = useRef(0);
  const serverClock = useRef<{ serverTime: number; receivedAt: number }>(undefined);

  const pages = history.browsing ?? history.live;
  const displayedPages = useRef(pages);
  const livePages = useRef(history.live);
  useLayoutEffect(() => {
    displayedPages.current = pages;
    livePages.current = history.live;
  }, [history.live, pages]);
  const head = history.live[0];
  const nextCursor = history.cached ? '' : pages.at(-1)?.nextCursor || '';
  const rows = useMemo(() => projectRows(pages, history.locatedMessage), [pages, history.locatedMessage]);
  const hidden = useMemo(() => {
    const index = windowStart ? rows.findIndex(row => groupChatRowID(row) === windowStart.id) : -1;
    return index >= 0
      ? Math.max(0, index - (windowStart?.earlierRows ?? 0))
      : Math.max(0, rows.length - followingRowCount);
  }, [followingRowCount, rows, windowStart]);
  const visibleRows = useMemo(() => {
    const visible = rows.slice(hidden);
    // Keep the reading window fixed while syncing execution state from the latest page.
    return head && (pages.length > 1 || pages[0] !== head || history.locatedMessage)
      ? reconcileActiveRows(visible, head) : visible;
  }, [rows, hidden, head, pages, history.locatedMessage]);
  const browsingHead = history.browsing?.[0];
  const hasPendingUpdates = useMemo(() => !!browsingHead && messagesChanged(browsingHead, head), [browsingHead, head]);
  const getServerNow = useCallback(() => {
    const anchor = serverClock.current;
    return anchor ? anchor.serverTime + performance.now() - anchor.receivedAt : Date.now();
  }, []);

  const cancelEarlier = useCallback(() => {
    earlierRequest.current?.abort();
    earlierRequest.current = null;
    pendingAnchor.current = undefined;
    setLoadingEarlier(false);
  }, []);

  useLayoutEffect(() => {
    if (!canRead) {
      setHistory({ live: [] });
      setWindowStart(undefined);
      setFollowingRowCount(PAGE_ROWS);
      setPagesAtEdge(0);
      setEarlierFailure(undefined);
      setLoadError('');
      serverClock.current = undefined;
      polledHead.current = undefined;
      reading.current = false;
      scrollTop.current = 0;
      return;
    }
    if (!active) return;
    const controller = new AbortController();
    connection.current = controller;
    const node = timeline.current;
    if (node && reading.current) node.scrollTop = scrollTop.current;
    return () => {
      controller.abort();
      connection.current = null;
      cancelEarlier();
      pendingJump.current = undefined;
      jumpHighlight.current?.cancel();
      jumpHighlight.current = undefined;
    };
  }, [active, canRead, cancelEarlier]);

  const purge = useCallback((jobs: Set<string>, rows: Set<string>) => {
    if (!jobs.size && !rows.size) return;
    cancelEarlier();
    locateGeneration.current++;
    const removed = (row: GroupMessage) => jobs.has(row.jobId) || rows.has(groupChatRowID(row));
    onRemoved(removed);
    const node = timeline.current;
    const rowsNode = content.current;
    if (reading.current && node && rowsNode) {
      const first = Array.from(rowsNode.children).find(row => {
        const id = row.getAttribute('data-job-id');
        return id && !jobs.has(id) && !rows.has(row.id);
      });
      setWindowStart(first ? { id: first.id, earlierRows: 0 } : undefined);
      pendingAnchor.current = viewportAnchor(node, rowsNode, jobs, rows);
      if (!first && !displayedPages.current.some(page => page.messages.some(row => !removed(row)))) {
        reading.current = false;
        setFollowingRowCount(PAGE_ROWS);
      }
    }
    const filterPage = (page: GroupChatPage) => removeRows(page, jobs, rows);
    if (polledHead.current) polledHead.current = filterPage(polledHead.current);
    const keepBrowsing = reading.current;
    setHistory(previous => ({
      ...previous,
      live: previous.live.map(filterPage),
      browsing: keepBrowsing ? previous.browsing?.map(filterPage) : undefined,
      locatedMessage: keepBrowsing && previous.locatedMessage && !removed(previous.locatedMessage) ? previous.locatedMessage : undefined,
    }));
  }, [cancelEarlier, onRemoved]);

  const refresh = useCallback(async () => {
    const signal = connection.current?.signal;
    if (!signal || signal.aborted) return;
    const generation = ++refreshGeneration.current;
    try {
      if (!polledHead.current && userId) {
        const cached = await readGroupChatCache(userId);
        if (signal.aborted || generation !== refreshGeneration.current) return;
        if (cached) {
          polledHead.current = { ...cached, revision: '' };
          setHistory({ live: [cached], cached: true });
        }
      }
      const previous = polledHead.current;
      const page = await readPage({ revision: previous?.revision || undefined, knownJobs: previous?.jobVersions ?? {}, signal });
      if (signal.aborted || generation !== refreshGeneration.current) return;
      if (page.serverTime) serverClock.current = { serverTime: page.serverTime, receivedAt: performance.now() };
      setLoadError('');
      if (page.unchanged) {
        setHistory(history => history.cached ? { ...history, cached: false } : history);
        return;
      }
      syncSessionCards(page.runningSessions ?? [], page.endedSessions ?? []);
      const head = mergeHead(previous, page);
      const deleted = new Set(page.deletedJobs);
      const removed = new Set<string>();
      if (previous) {
        const remaining = pageJobIDs(head);
        if (!head.nextCursor) {
          for (const loaded of displayedPages.current) {
            for (const id of pageJobIDs(loaded)) if (!remaining.has(id)) deleted.add(id);
          }
        }
        const currentRows = new Set(head.messages.map(groupChatRowID));
        for (const row of previous.messages) {
          if (remaining.has(row.jobId) && !currentRows.has(groupChatRowID(row))) removed.add(groupChatRowID(row));
        }
      }
      purge(deleted, removed);
      polledHead.current = head;
      setHistory(previous => ({ ...previous, cached: false, live: previous.cached ? [head] : replaceHead(previous.live, head) }));
      if (userId) void writeGroupChatCache(userId, head);
    } catch (error) {
      if (!signal.aborted && generation === refreshGeneration.current) setLoadError(String(error));
    }
  }, [purge, readPage, syncSessionCards, userId]);

  useEffect(() => subscribeToChatDeletions(jobId => {
    refreshGeneration.current++;
    if (jobId) {
      removeSessionCards(card => card.session.jobId === jobId);
      purge(new Set([jobId]), new Set());
      if (userId && polledHead.current) void writeGroupChatCache(userId, polledHead.current);
    } else {
      cancelEarlier();
      locateGeneration.current++;
      reading.current = false;
      setFollowingRowCount(PAGE_ROWS);
      setPagesAtEdge(0);
      setEarlierFailure(undefined);
      setWindowStart(undefined);
      polledHead.current = undefined;
      setHistory({ live: [] });
      removeSessionCards(() => true);
      onRemoved(() => true);
    }
    void refresh();
  }), [cancelEarlier, onRemoved, purge, refresh, removeSessionCards, userId]);

  useEffect(() => {
    if (!active || !canRead) return;
    let cancelled = false;
    let refreshing = false;
    let timer = 0;
    async function tick() {
      window.clearTimeout(timer);
      if (cancelled || document.hidden || refreshing) return;
      refreshing = true;
      await refresh();
      refreshing = false;
      if (!cancelled && !document.hidden) {
        const hasRunning = polledHead.current?.runningSessions?.some(session => session.status !== 'pending');
        timer = window.setTimeout(tick, hasRunning ? 1200 : 5000);
      }
    }
    document.addEventListener('visibilitychange', tick);
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active, canRead, refresh]);

  const measure = useCallback((node: HTMLElement, next = scrollEdges(node)) => {
    if (!node.clientHeight) return;
    viewportHeight.current = node.clientHeight;
    const previous = edgeSnapshot.current;
    if (previous.top && !next.top) setPagesAtEdge(0);
    if (next.top === previous.top && next.bottom === previous.bottom && next.scrollable === previous.scrollable) return;
    edgeSnapshot.current = next;
    setEdges(next);
  }, []);

  const follow = useCallback(() => {
    cancelEarlier();
    locateGeneration.current++;
    pendingJump.current = undefined;
    if (reading.current) {
      setFollowingRowCount(PAGE_ROWS);
      setWindowStart(undefined);
    }
    reading.current = false;
    setHistory(previous => previous.browsing ? { live: previous.live, cached: previous.cached } : previous);
    const node = timeline.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    scrollTop.current = node.scrollTop;
    measure(node);
  }, [cancelEarlier, measure]);

  const beginBrowsing = useCallback((allowShortTimeline = false) => {
    const node = timeline.current;
    if (reading.current || !connection.current || !node || (!allowShortTimeline && !scrollEdges(node).scrollable)) return;
    cancelEarlier();
    reading.current = true;
    const snapshot = displayedPages.current;
    setHistory(previous => ({ ...previous, browsing: snapshot }));
  }, [cancelEarlier]);

  const preserveLayoutPosition = useCallback((target?: { id: string; reveal: boolean }) => {
    const node = timeline.current;
    if (!node) return;
    const row = target && timelineRowElement(content.current, target.id);
    if (row) beginBrowsing(true);
    if (!reading.current) return;
    if (row) {
      pendingAnchor.current = {
        element: row,
        top: row.getBoundingClientRect().top - node.getBoundingClientRect().top,
        reveal: target.reveal,
      };
    } else {
      const anchor = viewportAnchor(node, content.current);
      // The first visible message may become shorter than its clipped portion.
      pendingAnchor.current = anchor && { ...anchor, top: Math.max(0, anchor.top) };
    }
  }, [beginBrowsing]);

  const centerRow = useCallback((node: HTMLElement, row: HTMLElement, highlight = false) => {
    focusTimelineRow(node, row);
    scrollTop.current = node.scrollTop;
    measure(node);
    jumpHighlight.current?.cancel();
    const animation = highlight ? flashChatBackground(row) : undefined;
    jumpHighlight.current = animation;
    if (animation) {
      animation.onfinish = () => {
        if (jumpHighlight.current === animation) jumpHighlight.current = undefined;
      };
    }
  }, [measure]);

  useLayoutEffect(() => {
    const node = timeline.current;
    if (!active || !node) return;
    const anchor = pendingAnchor.current;
    pendingAnchor.current = undefined;
    const jump = pendingJump.current;
    pendingJump.current = undefined;
    const target = jump && timelineRowElement(content.current, jump.id);
    // Switching views can replace a reply's row with its turn, or restore the two rows.
    const previousReplyId = anchor?.element.getAttribute('data-reply-row-id');
    const anchoredRow = anchor?.element.isConnected ? anchor.element : anchor && (
      timelineRowElement(content.current, anchor.element.id) ??
      (previousReplyId ? timelineRowElement(content.current, previousReplyId) : undefined)
    );
    if (target) {
      centerRow(node, target, jump?.highlight);
    } else if (anchor && anchoredRow) {
      const bounds = anchoredRow.getBoundingClientRect();
      const top = anchor.reveal ? Math.max(0, Math.min(anchor.top, node.clientHeight - bounds.height)) : anchor.top;
      node.scrollTop += bounds.top - node.getBoundingClientRect().top - top;
    } else if (!reading.current) {
      node.scrollTop = node.scrollHeight;
    }
    scrollTop.current = node.scrollTop;
    measure(node);
  }, [active, centerRow, history.browsing, layoutKey, measure, visibleRows, windowStart]);

  const reconcileResize = useCallback((node: HTMLElement) => {
    if (!node.clientHeight) return;
    if (!reading.current) node.scrollTop = node.scrollHeight;
    scrollTop.current = node.scrollTop;
    measure(node);
  }, [measure]);

  useLayoutEffect(() => {
    const node = timeline.current;
    const rowsNode = content.current;
    if (!active || !node || !rowsNode || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => reconcileResize(node));
    observer.observe(node);
    observer.observe(rowsNode);
    return () => observer.disconnect();
  }, [active, reconcileResize]);

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    // A viewport resize can clamp the offset before ResizeObserver runs.
    if (node.clientHeight !== viewportHeight.current) {
      reconcileResize(node);
      return;
    }
    const delta = node.scrollTop - scrollTop.current;
    scrollTop.current = node.scrollTop;
    const next = scrollEdges(node);
    if (delta > 0 && next.bottom && reading.current) {
      follow();
      return;
    }
    if (delta < 0 && !next.bottom) beginBrowsing();
    measure(node, next);
  }, [beginBrowsing, follow, measure, reconcileResize]);

  const jumpToRow = useCallback((row: GroupMessage, options?: {
    snapshot: GroupChatPage[];
    locatedMessage?: GroupMessage;
  }) => {
    locateGeneration.current++;
    cancelEarlier();
    const id = groupChatRowID(row);
    if (options) {
      reading.current = true;
      pendingJump.current = { id, highlight: true };
      setHistory(previous => ({ ...previous, browsing: options.snapshot, locatedMessage: options.locatedMessage }));
      setWindowStart({ id, earlierRows: PAGE_ROWS - 1 });
      return;
    }
    beginBrowsing();
    const element = timelineRowElement(content.current, id);
    const node = timeline.current;
    if (node && element) {
      centerRow(node, element);
    } else {
      pendingJump.current = { id, highlight: false };
      setWindowStart({ id, earlierRows: 0 });
    }
  }, [beginBrowsing, cancelEarlier, centerRow]);

  const jumpToSessionMessage = useCallback(async (session: RunningChatSession) => {
    const signal = connection.current?.signal;
    if (!signal) return;
    const generation = ++locateGeneration.current;
    const matches = (row: GroupMessage) => row.jobId === session.jobId && row.sessionId === session.sessionId
      && row.role === MessageRoleEnum.ASSISTANT && row.state === 'streaming';
    const liveReply = () => session.completionVersion ? undefined
      : livePages.current.find(page => page.messages.some(row => row.jobId === session.jobId))
      ?.messages.find(matches);
    try {
      const row = liveReply();
      if (row) {
        jumpToRow(row, { snapshot: livePages.current });
        return true;
      }
      const page = await readPage({ session, signal });
      if (signal.aborted || generation !== locateGeneration.current) return;
      const latest = liveReply();
      const located = session.completionVersion ? page.locatedMessage : page.messages.find(matches);
      const target = latest ?? located;
      if (!target) return false;
      jumpToRow(target, { snapshot: livePages.current, locatedMessage: latest ? undefined : located });
      return true;
    } catch (error) {
      if (!signal.aborted && generation === locateGeneration.current) throw error;
    }
  }, [jumpToRow, readPage]);

  const loadEarlier = useCallback(async (mode: 'automatic' | 'manual' | 'navigator' = 'automatic') => {
    const node = timeline.current;
    if (!connection.current || !node || earlierRequest.current || pendingAnchor.current) return;
    const manual = mode !== 'automatic';
    const fromNavigator = mode === 'navigator';
    const edge = scrollEdges(node);
    if (!manual && (!edge.top || (edge.scrollable && !reading.current) ||
      pagesAtEdge >= MAX_PAGES_AT_EDGE || earlierFailure?.cursor === nextCursor)) return;
    if (!nextCursor && (!hidden || fromNavigator)) return;
    if (mode === 'manual') beginBrowsing();
    else if (!fromNavigator) setPagesAtEdge(count => count + 1);
    if (hidden && !fromNavigator) {
      if (reading.current) {
        pendingAnchor.current = viewportAnchor(node, content.current);
        setWindowStart({ id: groupChatRowID(rows[Math.max(0, hidden - PAGE_ROWS)]), earlierRows: 0 });
      } else {
        setFollowingRowCount(count => count + PAGE_ROWS);
      }
      return;
    }

    const controller = new AbortController();
    earlierRequest.current = controller;
    setLoadingEarlier(true);
    setEarlierFailure(undefined);
    try {
      const page = await readPage({ before: nextCursor, signal: controller.signal });
      if (earlierRequest.current !== controller || displayedPages.current.at(-1)?.nextCursor !== nextCursor) return;
      if (page.nextCursor === nextCursor) {
        throw new Error(`GET /api/v1/job/group-chat?before=${encodeURIComponent(nextCursor)} — nextCursor: ${page.nextCursor}`);
      }
      // Capture the current viewport: the user may have kept scrolling while the page loaded.
      if (reading.current && page.messages.length) pendingAnchor.current = viewportAnchor(node, content.current);
      const first = rows[fromNavigator ? hidden : 0];
      if (reading.current && first && page.messages.length) {
        setWindowStart({ id: groupChatRowID(first), earlierRows: fromNavigator ? 0 : PAGE_ROWS });
      }
      setHistory(previous => {
        const append = (existing: GroupChatPage[]) =>
          existing.at(-1)?.nextCursor === nextCursor ? [...existing, page] : existing;
        return { ...previous, live: append(previous.live), browsing: previous.browsing && append(previous.browsing) };
      });
    } catch (error) {
      if (earlierRequest.current === controller && displayedPages.current.at(-1)?.nextCursor === nextCursor) {
        setEarlierFailure({ cursor: nextCursor, error: String(error) });
      }
    } finally {
      if (earlierRequest.current === controller) {
        earlierRequest.current = null;
        setLoadingEarlier(false);
      }
    }
  }, [beginBrowsing, earlierFailure, hidden, nextCursor, pagesAtEdge, readPage, rows]);

  const hasEarlier = hidden > 0 || !!nextCursor;
  const mayLoadAtEdge = edges.top && (edges.scrollable === false || !!history.browsing);
  const showEarlierButton = hasEarlier && mayLoadAtEdge &&
    (pagesAtEdge >= MAX_PAGES_AT_EDGE || (!!earlierFailure && earlierFailure.cursor === nextCursor));
  useEffect(() => {
    if (active && hasEarlier && mayLoadAtEdge && !loadingEarlier && !showEarlierButton) {
      void loadEarlier();
    }
  }, [active, hasEarlier, loadEarlier, loadingEarlier, mayLoadAtEdge, showEarlierButton]);

  return {
    timeline, content, rows, visibleRows, head, hasEarlier, hasEarlierPage: !!nextCursor, loadError, earlierFailure, loadingEarlier, showEarlierButton,
    showBackToBottom: !!history.browsing && (!edges.bottom || hasPendingUpdates || !!history.locatedMessage), hasPendingUpdates,
    sessionCards, removeSessionCards,
    cached: history.cached, getServerNow, refresh, onScroll, follow, beginBrowsing, preserveLayoutPosition, jumpToRow, jumpToSessionMessage, loadEarlier,
  };
}
