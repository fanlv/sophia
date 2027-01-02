import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentList } from '../api/agents';
import { requestJSON } from '../api/requestJSON';
import { AUTH_EXPIRED_EVENT, setAuthPrincipal } from '../auth';
import { useJobChat } from '../hooks/useJobChat';
import { useJobList } from '../hooks/useJobList';
import { useLocalComposerDraft } from '../hooks/useLocalComposerDraft';
import type { AgentSummary } from '../types';
import type { MessageReplyTarget, SessionMessageTarget } from '../types/message';
import { claimJobCreateIntent, clearJobCreateIntent } from '../utils/jobCreateIntent';
import { getJobIdFromUrl, getMessageTargetFromUrl } from '../utils/appRoute';
import { ServerClockProvider } from '../contexts/ServerClock';
import { MessageList } from './MessageList';
import { JobSessionBar, SessionDestination } from './JobSessionBar';
import { ChatLoadingSkeleton } from './LoadingSkeleton';
import { QueuedMessagePreview } from './ChatMessageQueue';
import { MessageReplyPreview } from './MessageItem';
import { ManusPanel } from './ManusPanel';
import { SessionSearch } from './SessionSearch';
import './ChatOnlyApp.css';

export function ChatOnlyApp({ userID }: { userID: string }) {
  const { t } = useTranslation();
  const jobs = useJobList({ excludeScheduled: true });
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentID, setAgentID] = useState('');
  const [jobID, setJobID] = useState(getJobIdFromUrl);
  const [messageTarget, setMessageTarget] = useState<SessionMessageTarget | undefined>(getMessageTargetFromUrl);
  const [creating, setCreating] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const createInProgress = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAgentList(controller.signal).then((items) => {
      setAgents(items);
      setAgentID((items.find((agent) => agent.isMain) ?? items[0])?.id ?? '');
    }).catch((err) => {
      if (!controller.signal.aborted) setError(String(err));
    });
    const onNavigate = () => {
      setJobID(getJobIdFromUrl());
      setMessageTarget(getMessageTargetFromUrl());
    };
    window.addEventListener('popstate', onNavigate);
    return () => {
      controller.abort();
      window.removeEventListener('popstate', onNavigate);
    };
  }, []);

  function select(id?: string, target?: SessionMessageTarget) {
    const url = new URL('/', window.location.href);
    if (id) url.searchParams.set('jobId', id);
    if (target) {
      url.searchParams.set('sessionId', target.sessionId);
      url.searchParams.set('messageId', target.messageId);
    }
    window.history.pushState(null, '', url);
    setJobID(id);
    setMessageTarget(target);
    setError('');
  }

  async function create() {
    if (!agentID || createInProgress.current) return;
    setError('');
    setCreating(true);
    createInProgress.current = true;
    const intentScope = `chat-only:${userID}`;
    const intent = { agentId: agentID, groupChat: true };
    const clientMessageId = claimJobCreateIntent(intentScope, intent);
    try {
      const job = await requestJSON<{ jobId: string }>('/api/v1/job/create', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...intent, clientMessageId }),
      });
      clearJobCreateIntent(intentScope, clientMessageId);
      select(job.jobId);
      void jobs.refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      createInProgress.current = false;
      setCreating(false);
    }
  }

  async function logout() {
    try {
      await requestJSON('/api/v1/auth/logout', { method: 'POST' });
      window.history.replaceState(null, '', '/');
      setAuthPrincipal(null);
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    } catch (err) {
      setError(String(err));
    }
  }

  return <div className="chat-only-app" data-conversation-open={!!jobID}>
    <aside className="chat-only-sidebar" aria-label={t('chatOnly.history')}>
      <header>
        <strong>{t('chatOnly.history')}</strong>
        <button type="button" onClick={() => void logout()}>{t('auth.logout')}</button>
      </header>
      <div className="chat-only-new">
        {agents.length > 1 && <select aria-label={t('chatOnly.agent')} value={agentID} onChange={(event) => setAgentID(event.target.value)}>
          {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.title}</option>)}
        </select>}
        <button type="button" className="chat-only-primary" disabled={!agentID || creating} onClick={() => void create()}>{t('chatOnly.newChat')}</button>
        <button type="button" onClick={() => setSearching(true)}>{t('chatOnly.search')}</button>
        {!agentID && <span className="chat-only-no-agent">{t('chatOnly.noAgent')}</span>}
      </div>
      <div className="chat-only-jobs">
        {jobs.jobs.map((job) => <button type="button" key={job.id} aria-current={job.id === jobID ? 'page' : undefined}
          onClick={() => select(job.id)}>{job.title}</button>)}
        {jobs.hasMore && <button type="button" disabled={jobs.isLoadingMore} onClick={() => void jobs.loadMore()}>{t('chatOnly.more')}</button>}
      </div>
      {jobs.cache.lastError && <pre role="alert">{jobs.cache.lastError}</pre>}
    </aside>
    <main className="chat-only-main">
      {error && <pre role="alert">{error}</pre>}
      {jobID ? <ChatOnlyConversation key={jobID} jobID={jobID} userID={userID}
        messageTarget={messageTarget} onBack={() => select()}/>
        : agentID && <p className="chat-only-empty">{t('chatOnly.selectConversation')}</p>}
    </main>
    {searching && <SessionSearch onClose={() => setSearching(false)} onSelect={(match) => { select(match.jobId, match); setSearching(false); }} />}
  </div>;
}

function ChatOnlyConversation({ jobID, userID, messageTarget, onBack }: {
  jobID: string;
  userID: string;
  messageTarget?: SessionMessageTarget;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const chat = useJobChat({ existingJobId: jobID, messageTarget });
  const { sessionView } = chat;
  const { pending: sessionPending, reply, setReply, resumeSessionId } = sessionView;
  const draftKey = `quartet:composer_draft:user:${encodeURIComponent(userID)}:job:${encodeURIComponent(jobID)}`
    + (sessionView.id ? `:session:${encodeURIComponent(sessionView.id)}` : '');
  const [draft, setDraft, clearDraft] = useLocalComposerDraft(chat.jobNotFound ? null : draftKey);
  const pending = useRef<{ text: string; id: string; reply?: MessageReplyTarget; resumeSessionId?: string } | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);
  const pauseReason = chat.messageQueuePauseReason;
  const queueWaiting = pauseReason === 'environment_waiting';
  const queueBlocked = pauseReason === 'blocked';

  function switchSession(id?: string) {
    if (sending || id === sessionView.id) return;
    sessionView.select(id);
  }

  async function send() {
    const text = draft.text.trim();
    if (!text || sending || sessionPending || chat.timelineRunning || chat.isLoadingHistory || chat.jobNotFound) return;
    if (pending.current?.text !== text || pending.current.reply !== reply || pending.current.resumeSessionId !== resumeSessionId) {
      pending.current = { text, reply, resumeSessionId, id: crypto.randomUUID?.() ?? `chat-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    }
    setSending(true);
    try {
      await chat.sendMessage(text, undefined, undefined, undefined, undefined, undefined, undefined, {
        bypassCommand: true, optimisticMessageId: pending.current.id,
        reply, resumeSessionId,
        onAccepted: () => { pending.current = undefined; setReply(undefined); clearDraft(); },
      });
    } finally {
      setSending(false);
    }
  }

  return <ServerClockProvider getServerNow={chat.getServerNow}>
    <header className="chat-only-header">
      <button type="button" onClick={onBack}>{t('chatOnly.history')}</button>
      <strong>{chat.jobTitle || t('chatOnly.newChat')}</strong>
    </header>
    <JobSessionBar ids={sessionView.ids} selected={sessionView.id} onSelect={switchSession} disabled={sending}
      runningId={chat.isLoading ? chat.latestSessionId : undefined}
      resolveProvider={id => ({ displayName: chat.getSessionMeta(id)?.type ?? undefined })} loadLabel={chat.loadSessionLabel} />
    {sessionView.error ? <div role="alert" className="chat-only-empty">
      <pre>{sessionView.error}</pre>
      <button type="button" onClick={() => sessionView.select(sessionView.id)}>{t('common.retry')}</button>
    </div> : sessionView.loading ? <ChatLoadingSkeleton label={t('chat.loadingSessionMessages')} /> :
    <MessageList messages={chat.messages} isLoading={chat.timelineRunning} agent={chat.jobAgent}
      focusedSession={!!sessionView.id}
      onSelectSession={!sending && !sessionView.id && sessionView.ids.length > 1 ? switchSession : undefined}
      onReply={sending ? undefined : (target) => { setReply(target); inputRef.current?.focus({ preventScroll: true }); }}
      timelineSessionId={chat.timelineSessionId} activeRoundStartedAt={chat.roundStartedAt}
      resolveSessionLocation={sessionId => ({ manusEnvironment: chat.getSessionMeta(sessionId)?.manusEnvironment })}
      scrollContextKey={`${jobID}:${sessionView.id ?? 'all'}`} hasMoreEarlier={chat.hasMoreEarlierMessages} onNeedEarlier={chat.loadEarlierMessages}
      messageTarget={sessionView.id ? undefined : messageTarget} />}
    {chat.timelineSessionId && chat.getSessionMeta(chat.timelineSessionId)?.type === 'manus' && (
      <ManusPanel key={chat.timelineSessionId} jobId={jobID} sessionId={chat.timelineSessionId}
        revision={chat.manusRevision} canRespond />
    )}
    {chat.error && <pre role="alert">{chat.error}</pre>}
    {chat.queuedMessages.length !== 0 && <div className="chat-only-queue">
      <div className="chat-only-queue-row">
        <span>{queueWaiting ? t('chat.queueWaitEnvironment') : queueBlocked ? t('chat.queueBlocked')
          : chat.messageQueuePaused ? t('chat.queuePaused') : t('chat.queuedCount', { count: chat.queuedMessages.length })}</span>
        {chat.messageQueuePaused && !queueWaiting && !queueBlocked &&
          <button type="button" onClick={() => void chat.continueMessageQueue().catch(() => {})}>{t('chatOnly.resume')}</button>}
      </div>
      <ul aria-label={t('chat.waitingToSend')}>
        {chat.queuedMessages.map((message) => <li className="chat-only-queue-row" key={message.id} title={message.error || message.content}>
          <QueuedMessagePreview text={message.content.trim() || t('chat.waitingToSend')} />
          <button type="button" onClick={() => void chat.cancelQueuedMessage(message.id).catch(() => {})}>{t('chat.cancelQueue')}</button>
        </li>)}
      </ul>
    </div>}
    <form className={`chat-only-composer${reply ? ' chat-input-wrapper' : ''}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
      {resumeSessionId && sessionView.ids.length > 1 &&
        <SessionDestination id={resumeSessionId} name={chat.getSessionMeta(resumeSessionId)?.type ?? undefined} />}
      {reply && <MessageReplyPreview agent={chat.jobAgent} title={chat.jobTitle} quote={reply.quote}
        disabled={sending} onCancel={() => setReply(undefined)} />}
      <div className="chat-only-composer-row">
        <textarea ref={inputRef} aria-label={t('chatOnly.message')} placeholder={t('chatOnly.message')} rows={2} value={draft.text}
          disabled={sending || chat.jobNotFound || sessionPending} onChange={(event) => {
            const text = event.target.value;
            setDraft((previous) => ({ ...previous, text }));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }} />
        {chat.timelineRunning && !sending
          ? <button type="button" onClick={() => void chat.stopGeneration()}>{t('chatOnly.stop')}</button>
          : <button type="submit" className="chat-only-primary" disabled={!draft.text.trim() || sending || sessionPending || chat.isLoadingHistory || chat.jobNotFound}>{t('chatOnly.send')}</button>}
      </div>
    </form>
  </ServerClockProvider>;
}
