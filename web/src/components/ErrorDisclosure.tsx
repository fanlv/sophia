import { ChevronRight, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { copyToClipboard } from '../utils/clipboard';
import { showToast } from '../utils/toast';
import './ErrorDisclosure.css';

export function ErrorDisclosure({ title, detail, loadDetail, preview, className = '', testId }: {
  title: string;
  detail?: string;
  loadDetail?: (signal: AbortSignal) => Promise<string>;
  preview?: string;
  className?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [copyError, setCopyError] = useState('');
  const [open, setOpen] = useState(false);
  const [loadedDetail, setLoadedDetail] = useState<string>();
  const previewLine = preview?.slice(0, 240).trimStart().split(/[\r\n]/, 1)[0];
  const errorText = detail ?? loadedDetail;

  useEffect(() => {
    if (!open || !loadDetail) return;
    const controller = new AbortController();
    void loadDetail(controller.signal).then(
      text => { if (!controller.signal.aborted) setLoadedDetail(text); },
      error => { if (!controller.signal.aborted) setLoadedDetail(String(error)); },
    );
    return () => controller.abort();
  }, [open, loadDetail]);

  async function copyErrorText() {
    if (errorText === undefined) return;
    setCopyError('');
    try {
      await copyToClipboard(errorText, disclosure.current ?? undefined);
      showToast(t('common.copySuccess'));
    } catch (error) {
      setCopyError(String(error));
    }
  }

  return (
    <details ref={disclosure} className={`error-disclosure ${className}`} data-testid={testId}
      onToggle={loadDetail ? event => {
        setOpen(event.currentTarget.open);
        setLoadedDetail(undefined);
      } : undefined}>
      <summary>
        <span className="error-disclosure-icon"><CircleAlert size={14} aria-hidden="true" /></span>
        <span className="error-disclosure-summary">
          <strong>{title}</strong>
          {previewLine && <span className="error-disclosure-preview">{previewLine}</span>}
        </span>
        <ChevronRight className="error-disclosure-chevron" size={14} aria-hidden="true" />
      </summary>
      <div className="error-disclosure-body">
        {errorText === undefined ? <span role="status">{t('common.loading')}</span> : (
          <>
            <pre tabIndex={0}>{errorText}</pre>
            <button type="button" onClick={() => void copyErrorText()}>
              <Copy size={14} aria-hidden="true" />{t('connection.copyError')}
            </button>
          </>
        )}
        {copyError && <p role="alert">{copyError}</p>}
      </div>
    </details>
  );
}
