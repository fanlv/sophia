import { ChevronRight, CircleAlert, Copy } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { copyToClipboard } from '../utils/clipboard';
import { showToast } from '../utils/toast';
import './ErrorDisclosure.css';

export function ErrorDisclosure({ title, detail, preview, className = '', testId }: {
  title: string;
  detail: string;
  preview?: string;
  className?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [copyError, setCopyError] = useState('');
  const previewLine = preview?.slice(0, 240).trimStart().split(/[\r\n]/, 1)[0];

  async function copyErrorText() {
    setCopyError('');
    try {
      await copyToClipboard(detail, disclosure.current ?? undefined);
      showToast(t('common.copySuccess'));
    } catch (error) {
      setCopyError(String(error));
    }
  }

  return (
    <details ref={disclosure} className={`error-disclosure ${className}`} data-testid={testId}>
      <summary>
        <span className="error-disclosure-icon"><CircleAlert size={14} aria-hidden="true" /></span>
        <span className="error-disclosure-summary">
          <strong>{title}</strong>
          {previewLine && <span className="error-disclosure-preview">{previewLine}</span>}
        </span>
        <ChevronRight className="error-disclosure-chevron" size={14} aria-hidden="true" />
      </summary>
      <div className="error-disclosure-body">
        <pre tabIndex={0}>{detail}</pre>
        <button type="button" onClick={() => void copyErrorText()}>
          <Copy size={14} aria-hidden="true" />{t('connection.copyError')}
        </button>
        {copyError && <p role="alert">{copyError}</p>}
      </div>
    </details>
  );
}
