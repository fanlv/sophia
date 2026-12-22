import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TerminalTarget } from '../types/terminal';
import { PanelDialog } from './PanelDialog';
import './TerminalPanel.css';

const TerminalPanel = lazy(() => import('./TerminalPanel'));

export function TerminalDialog({ target, workdir, onClose }: {
  target: TerminalTarget;
  workdir?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  return createPortal(
    <PanelDialog
      title={t('terminal.title')}
      className="terminal-dialog"
      insetOnMobile
      nativeModal
      onClose={onClose}
      onEscape={() => {
        if (!document.activeElement?.matches('.xterm-helper-textarea')) onClose();
      }}
    >
      <Suspense fallback={
        <div className="terminal-loading" role="status">{t('common.loading')}</div>
      }>
        <TerminalPanel target={target} workdir={workdir} embedded />
      </Suspense>
    </PanelDialog>,
    document.body,
  );
}
