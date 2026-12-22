import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeComposing } from '../utils/keyboard';
import './PanelDialog.css';

interface PanelDialogProps {
  title: string;
  onClose: () => void;
  onEscape?: () => void;
  headerActions?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
  insetOnMobile?: boolean;
  nativeModal?: boolean;
}

export function PanelDialog({
  title, onClose, onEscape = onClose, headerActions, children, testId, className, insetOnMobile, nativeModal,
}: PanelDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement | HTMLDialogElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const pressedBackdropRef = useRef(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (overlay instanceof HTMLDialogElement) {
      overlay.showModal();
      return () => overlay.close();
    }
    const previousFocus = document.activeElement;
    modalRef.current?.focus({ preventScroll: true });
    return () => {
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, [nativeModal]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const overlay = overlayRef.current;
    if (!viewport || !overlay) return;
    let scrollTimer: number | undefined;

    const sync = () => {
      const keyboardVisible = window.innerHeight - viewport.height > 100;
      setKeyboardOpen(keyboardVisible);
      if (keyboardVisible) {
        overlay.style.setProperty('--panel-viewport-height', `${viewport.height - 20}px`);
        overlay.style.setProperty('--panel-viewport-top', `${viewport.offsetTop + 10}px`);
      } else {
        overlay.style.removeProperty('--panel-viewport-height');
        overlay.style.removeProperty('--panel-viewport-top');
      }
      return keyboardVisible;
    };
    const handleResize = () => {
      window.clearTimeout(scrollTimer);
      const keyboardVisible = sync();
      const focused = document.activeElement;
      if (!nativeModal && keyboardVisible && focused instanceof HTMLElement &&
          focused.matches('input, textarea, select') && overlay.contains(focused)) {
        scrollTimer = window.setTimeout(() => {
          focused.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 120);
      }
    };
    viewport.addEventListener('resize', handleResize);
    viewport.addEventListener('scroll', sync);
    sync();
    return () => {
      window.clearTimeout(scrollTimer);
      viewport.removeEventListener('resize', handleResize);
      viewport.removeEventListener('scroll', sync);
    };
  }, [nativeModal]);

  const Overlay = nativeModal ? 'dialog' : 'div';
  return (
    <Overlay
      className="panel-dialog-overlay"
      ref={(element: HTMLDivElement | HTMLDialogElement | null) => { overlayRef.current = element; }}
      aria-labelledby={nativeModal ? titleId : undefined}
      data-inset-on-mobile={insetOnMobile || undefined}
      data-keyboard-open={keyboardOpen || undefined}
      data-testid={testId && `${testId}-overlay`}
      onCancel={nativeModal ? (event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onEscape();
      } : undefined}
      onPointerDown={(event) => { pressedBackdropRef.current = !nativeModal && event.target === event.currentTarget; }}
      onClick={(event) => {
        // Selecting text can start inside the dialog and release over the backdrop.
        if (pressedBackdropRef.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={className ? `panel-dialog ${className}` : 'panel-dialog'}
        ref={modalRef}
        role={nativeModal ? undefined : 'dialog'}
        aria-modal={nativeModal ? undefined : true}
        aria-labelledby={nativeModal ? undefined : titleId}
        tabIndex={nativeModal ? undefined : -1}
        data-testid={testId && `${testId}-modal`}
        onKeyDown={(event) => {
          if (nativeModal || event.defaultPrevented || !(event.target instanceof Element)) return;
          if (event.target.closest('dialog, [role="dialog"]') !== event.currentTarget) return;
          if (event.key === 'Escape' && !isImeComposing(event) && !event.target.closest('select:is(:open)')) {
            event.preventDefault();
            event.stopPropagation();
            onEscape();
          }
          if (event.key === 'Tab') {
            const selector = 'button, a[href], input, select, textarea, summary, iframe, [tabindex]';
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector))
              .filter((control) => control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length > 0);
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && event.target === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="panel-dialog-header">
          <h2 className="panel-dialog-title" id={titleId}>{title}</h2>
          <div className="panel-dialog-actions">
            {headerActions}
            <button
              type="button"
              className="panel-dialog-action"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={onClose}
              data-testid={testId && `${testId}-close-button`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        </header>
        {children}
      </div>
    </Overlay>
  );
}
