import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnectionStatus, type ConnectionStatus } from '../contexts/ConnectionStatus';
import type { JobListCache } from '../hooks/useJobList';
import { copyToClipboard } from '../utils/clipboard';
import './ConnectionIndicator.css';

function formatTimestamp(date: Date, includeSeconds = false) {
  const pad = (part: number) => String(part).padStart(2, '0');
  const time = `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return includeSeconds ? `${time}:${pad(date.getSeconds())}` : time;
}

function formatBuildTimestamp(value: string) {
  const raw = value.trim();
  if (!raw || raw.toLowerCase() === 'unknown') return '';
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : formatTimestamp(date);
}

function ConnectionStatusIcon({ status }: { status: ConnectionStatus }) {
  const isConnecting = status === 'connecting';
  return (
    <svg
      width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" strokeOpacity={isConnecting ? 0.2 : 1} />
      {isConnecting ? (
        <circle className="connection-indicator-arc" cx="12" cy="12" r="9.5" pathLength="3" strokeDasharray="1 2" />
      ) : (
        <path
          key={status}
          className="connection-indicator-mark"
          strokeWidth="2.25"
          d={status === 'connected' ? 'M7.5 12l3 3 6-6' : 'M9 9l6 6M15 9l-6 6'}
        />
      )}
    </svg>
  );
}

export function SidebarBuildTime() {
  const { t } = useTranslation();
  const { buildTime } = useConnectionStatus();
  const formattedBuildTime = formatBuildTimestamp(buildTime);
  if (!formattedBuildTime) return null;
  return (
    <div className="app-sidebar-build-time" title={buildTime}>
      {t('home.buildTimeValue', { time: formattedBuildTime })}
    </div>
  );
}

export function ConnectionIndicator({ cache, lastSuccessfulSyncAt = null }: {
  cache?: JobListCache;
  lastSuccessfulSyncAt?: number | null;
}) {
  const { t } = useTranslation();
  const { status, lastError, buildTime, buildCommitTime } = useConnectionStatus();
  const formattedBuildTime = formatBuildTimestamp(buildTime);
  const formattedCommitTime = formatBuildTimestamp(buildCommitTime);
  const lastSync = lastSuccessfulSyncAt === null ? null : new Date(lastSuccessfulSyncAt);
  const lastSyncISO = lastSync?.toISOString();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [copiedError, setCopiedError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState('');
  const title = t('connection.title');
  const statusLabel = t(`connection.${status}`);
  const cacheStatus = cache ? t(`connection.cache.${cache.status}`) : null;
  const description = cache?.status === 'stale' ? `${statusLabel} · ${cacheStatus}` : statusLabel;
  const errorDetails = [lastError, cache?.lastError].filter(Boolean).join('\n\n');

  async function copyErrorDetails() {
    if (!errorDetails || !dialog.current) return;
    setCopyError('');
    try {
      await copyToClipboard(errorDetails, dialog.current);
      setCopiedError(errorDetails);
    } catch (error) {
      setCopiedError(null);
      setCopyError(String(error));
    }
  }

  return (
    <>
      <button
        type="button"
        className="app-sidebar-item connection-indicator"
        data-state={status}
        title={description}
        aria-label={title}
        aria-description={description}
        aria-haspopup="dialog"
        onClick={() => {
          setCopiedError(null);
          setCopyError('');
          dialog.current?.showModal();
        }}
      >
        <ConnectionStatusIcon status={status} />
        <span className="app-sidebar-label">{title}</span>
      </button>
      <dialog
        ref={dialog}
        className="connection-dialog"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key === 'Escape') event.stopPropagation();
        }}
      >
        <h2 id={titleId}>{title}</h2>
        <div className="connection-dialog-content">
          <div className="connection-dialog-status" data-state={status} role="status">
            <ConnectionStatusIcon status={status} />
            {statusLabel}
          </div>
          <dl className="connection-dialog-details">
            {cacheStatus && (
              <div>
                <dt>{t('connection.cache.title')}</dt>
                <dd>{cacheStatus}</dd>
              </div>
            )}
            <div>
              <dt>{t('connection.lastSuccessfulSync')}</dt>
              <dd className="connection-dialog-time">
                {lastSync ? (
                  <time dateTime={lastSyncISO} title={lastSyncISO}>{formatTimestamp(lastSync, true)}</time>
                ) : t('connection.neverSynced')}
              </dd>
            </div>
            <div>
              <dt>{t('home.buildTime')}</dt>
              <dd className="connection-dialog-time" title={formattedBuildTime ? buildTime : undefined}>
                {formattedBuildTime || t('connection.unknownTime')}
              </dd>
            </div>
            <div>
              <dt>{t('home.buildCommitTime')}</dt>
              <dd className="connection-dialog-time" title={formattedCommitTime ? buildCommitTime : undefined}>
                {formattedCommitTime || t('connection.unknownTime')}
              </dd>
            </div>
          </dl>
          {lastError && (
            <section className="connection-dialog-error">
              <h3>{t('connection.lastError')}</h3>
              <pre>{lastError}</pre>
            </section>
          )}
          {cache?.lastError && (
            <section className="connection-dialog-error">
              <h3>{t('connection.cache.lastError')}</h3>
              <pre>{cache.lastError}</pre>
            </section>
          )}
          {copyError && <pre role="alert">{copyError}</pre>}
        </div>
        <footer>
          {errorDetails && (
            <button type="button" onClick={() => { void copyErrorDetails(); }}>
              {t(copiedError === errorDetails ? 'common.copySuccess' : 'connection.copyError')}
            </button>
          )}
          <button type="button" onClick={() => dialog.current?.close()}>{t('common.close')}</button>
        </footer>
      </dialog>
    </>
  );
}
