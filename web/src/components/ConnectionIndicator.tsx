import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnectionStatus } from '../contexts/ConnectionStatus';
import type { JobListCache } from '../hooks/useJobList';
import { copyToClipboard } from '../utils/clipboard';
import './ConnectionIndicator.css';

function formatBuildTimestamp(value: string) {
  if (!value || value === 'unknown') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function useBuildTimes() {
  const { buildTime, buildCommitTime } = useConnectionStatus();
  return {
    buildTime,
    buildCommitTime,
    formattedBuildTime: formatBuildTimestamp(buildTime),
    formattedCommitTime: formatBuildTimestamp(buildCommitTime),
  };
}

export function SidebarBuildTime() {
  const { t } = useTranslation();
  const { buildTime, buildCommitTime, formattedBuildTime, formattedCommitTime } = useBuildTimes();
  if (!formattedBuildTime && !formattedCommitTime) return null;
  return (
    <div className="app-sidebar-build-time">
      {formattedBuildTime && (
        <div title={buildTime}>{t('home.buildTimeValue', { time: formattedBuildTime })}</div>
      )}
      {formattedCommitTime && (
        <div title={buildCommitTime}>{t('home.buildCommitTimeValue', { time: formattedCommitTime })}</div>
      )}
    </div>
  );
}

export function ConnectionIndicator({ cache }: { cache?: JobListCache }) {
  const { t } = useTranslation();
  const { status, lastError } = useConnectionStatus();
  const { buildTime, buildCommitTime, formattedBuildTime, formattedCommitTime } = useBuildTimes();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [copiedError, setCopiedError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState('');
  const usesCache = cache?.status === 'stale';
  const isConnecting = status === 'connecting';
  const title = t('connection.title');
  const statusLabel = t(`connection.${status}`);
  const cacheStatus = cache ? t(`connection.cache.${cache.status}`) : null;
  const description = usesCache ? `${statusLabel} · ${cacheStatus}` : statusLabel;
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
          <p role="status">{statusLabel}</p>
          {formattedBuildTime && (
            <>
              <h3>{t('home.buildTime')}</h3>
              <p title={buildTime}>{formattedBuildTime}</p>
            </>
          )}
          {formattedCommitTime && (
            <>
              <h3>{t('home.buildCommitTime')}</h3>
              <p title={buildCommitTime}>{formattedCommitTime}</p>
            </>
          )}
          {lastError && (
            <>
              <h3>{t('connection.lastError')}</h3>
              <pre>{lastError}</pre>
            </>
          )}
          {cacheStatus && (
            <>
              <h3>{t('connection.cache.title')}</h3>
              <p>{cacheStatus}</p>
              {cache?.lastError && <pre>{cache.lastError}</pre>}
            </>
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
