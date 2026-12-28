import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { searchSessionMessages, type SessionMessageMatch, type SessionSearchResponse } from '../api/sessionSearch';
import { isImeComposing } from '../utils/keyboard';
import { PanelDialog } from './PanelDialog';
import { SidebarIcon } from './SidebarControls';
import './SessionSearch.css';

interface SessionSearchProps {
  onClose: () => void;
  onSelect: (result: SessionMessageMatch) => void;
}

interface SearchState extends SessionSearchResponse {
  query: string;
  error?: string;
}

export function SessionSearch({ onClose, onSelect }: SessionSearchProps) {
  const { t, i18n } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const resultListId = useId();
  const [value, setValue] = useState('');
  const [composing, setComposing] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [state, setState] = useState<SearchState>();
  const [loadingMore, setLoadingMore] = useState(false);
  const query = composing ? '' : value.trim();
  const current = query && state?.query === query ? state : undefined;
  const results = current?.results ?? [];
  const pending = !!query && !current;
  const activeResult = results[activeIndex];

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    if (!query) return;
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      requestRef.current = controller;
      void searchSessionMessages(query, controller.signal).then(
        (response) => {
          if (!controller.signal.aborted) setState({ ...response, query });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setState({ query, results: [], error: String(error) });
        },
      );
    }, 180);
    return () => {
      window.clearTimeout(timer);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [query]);

  const updateValue = (text: string) => {
    if (text.trim() !== value.trim() || composing) {
      setState(undefined);
      setLoadingMore(false);
      setActiveIndex(0);
    }
    setValue(text);
  };

  const select = (result: SessionMessageMatch) => {
    onClose();
    onSelect(result);
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event) || results.length === 0) return;
    if (event.key === 'Enter' && activeResult) {
      event.preventDefault();
      select(activeResult);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const index = (activeIndex + direction + results.length) % results.length;
      setActiveIndex(index);
      document.getElementById(`${resultListId}-${index}`)?.scrollIntoView({ block: 'nearest' });
    }
  };

  const loadMore = async () => {
    if (!current?.nextCursor || loadingMore) return;
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    setLoadingMore(true);
    try {
      const response = await searchSessionMessages(query, controller.signal, current.nextCursor);
      if (!controller.signal.aborted) {
        setState({ ...response, query, results: [...results, ...response.results] });
      }
    } catch (error) {
      if (!controller.signal.aborted) setState({ ...current, error: String(error) });
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  };

  return (
    <PanelDialog title={t('sessionSearch.title')} onClose={onClose}
      className="session-search-dialog" testId="session-search" insetOnMobile nativeModal>
      <div className="session-search-field">
        <SidebarIcon name="search" />
        <input ref={inputRef} type="text" role="combobox" aria-label={t('sessionSearch.placeholder')}
          aria-autocomplete="list" aria-expanded={results.length > 0} aria-controls={resultListId}
          aria-activedescendant={activeResult ? `${resultListId}-${activeIndex}` : undefined}
          placeholder={t('sessionSearch.placeholder')} value={value} maxLength={256} autoComplete="off"
          onChange={(event) => updateValue(event.target.value)} onKeyDown={onInputKeyDown}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            updateValue(event.currentTarget.value);
            setComposing(false);
          }} />
      </div>
      <div className="session-search-results" aria-busy={pending || loadingMore}>
        {pending && <p className="session-search-status" role="status">{t('sessionSearch.searching')}</p>}
        {current && !current.error && results.length === 0 && (
          <p className="session-search-status" role="status">{t('sessionSearch.empty')}</p>
        )}
        {current?.error && <p className="session-search-status" role="alert">{current.error}</p>}
        <div id={resultListId} role="listbox" aria-label={t('sessionSearch.results')}>
          {results.map((result, index) => (
            <button key={JSON.stringify([result.jobId, result.sessionId, result.messageId])}
              type="button" role="option" aria-selected={index === activeIndex} tabIndex={-1}
              id={`${resultListId}-${index}`} className="session-search-result"
              onPointerMove={() => setActiveIndex(index)} onClick={() => select(result)}>
              <span className="session-search-result-heading">
                <strong title={result.jobTitle}>{result.jobTitle || result.agentName || t('sessionSearch.untitled')}</strong>
                {result.startedAt ? <time>{new Date(result.startedAt).toLocaleDateString(i18n.resolvedLanguage)}</time> : null}
              </span>
              <span className="session-search-result-context">
                {result.jobTitle && result.agentName && <>{result.agentName} · </>}
                {t(result.role === 'assistant' ? 'chat.assistant' : 'sessionSearch.user')}
              </span>
              <span className="session-search-excerpt">{result.before}<mark>{result.match}</mark>{result.after}</span>
            </button>
          ))}
        </div>
        {current?.nextCursor && (
          <button className="session-search-more" type="button" onClick={() => void loadMore()} disabled={loadingMore}>
            {t(loadingMore ? 'sessionSearch.searching' : 'sessionSearch.more')}
          </button>
        )}
      </div>
    </PanelDialog>
  );
}
