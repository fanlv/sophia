import { useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FormDialog } from './FormDialog';

export interface ConfirmationOptions {
  title: string;
  message?: ReactNode;
  notice?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface ConfirmDialogProps extends ConfirmationOptions {
  busy?: boolean;
  confirmDisabled?: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  title, message, notice, confirmLabel, cancelLabel, destructive, busy, confirmDisabled, onClose, onConfirm,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);

  return (
    <FormDialog
      title={title}
      descriptionId={descriptionId}
      initialFocus={cancelButton}
      confirmation={destructive ? 'danger' : notice ? 'warning' : 'default'}
      busy={busy}
      onClose={onClose}
      onSubmit={event => {
        event.preventDefault();
        if (!busy && !confirmDisabled) void onConfirm();
      }}
      actions={
        <>
          <button type="button" className="timer-button" ref={cancelButton} disabled={busy} onClick={onClose}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button type="submit" className={`timer-button ${destructive ? 'timer-button-destructive' : 'timer-button-primary'}`} disabled={busy || confirmDisabled}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirmation-content" id={descriptionId}>
        {typeof message === 'string' ? <p className="form-dialog-message">{message}</p> : message}
        {notice && <p className="confirmation-notice">{notice}</p>}
      </div>
    </FormDialog>
  );
}
