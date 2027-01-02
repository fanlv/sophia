import { ArrowUp, Clock } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const holdDelay = 500;
const holdMovement = 10;

export function GroupChatSendButton({ disabled, onQueue }: { disabled: boolean; onQueue?: () => void }) {
  const { t } = useTranslation();
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const hold = useRef<{ x: number; y: number; timer: number }>(null);
  const ignoreReleaseClick = useRef(false);
  const [open, setOpen] = useState(false);
  const canQueue = !!onQueue && !disabled;
  const showOptions = canQueue && open;
  const label = t('groupChat.send');
  const hint = onQueue ? t('chat.sendOptionsHint') : undefined;

  const cancelHold = useCallback(() => {
    window.clearTimeout(hold.current?.timer);
    hold.current = null;
  }, []);

  useEffect(() => {
    if (!canQueue) setOpen(false);
    return cancelHold;
  }, [canQueue, cancelHold]);

  useEffect(() => {
    if (!showOptions) return;
    menu.current?.querySelector('button')?.focus({ preventScroll: true });
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [showOptions]);

  function closeOptions() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div className="group-chat-send-action" ref={root}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (!showOptions) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeOptions();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const options = menu.current?.querySelectorAll('button');
          options?.[options[0] === event.target ? 1 : 0]?.focus();
        }
      }}>
      <button ref={trigger} type="submit" className="chat-btn send-btn" disabled={disabled}
        aria-label={label} title={hint ? label + ' · ' + hint : label}
        aria-haspopup={onQueue ? 'menu' : undefined} aria-expanded={onQueue ? showOptions : undefined}
        aria-controls={showOptions ? menuId : undefined} aria-describedby={hint ? menuId + '-hint' : undefined}
        aria-keyshortcuts={onQueue ? 'ArrowDown Shift+F10' : undefined}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          ignoreReleaseClick.current = false;
          if (!canQueue || showOptions) return;
          cancelHold();
          hold.current = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
              hold.current = null;
              ignoreReleaseClick.current = true;
              setOpen(true);
            }, holdDelay),
          };
        }}
        onPointerMove={event => {
          const start = hold.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > holdMovement) {
            cancelHold();
            ignoreReleaseClick.current = true;
          }
        }}
        onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelHold}
        onContextMenu={event => {
          if (!canQueue) return;
          event.preventDefault();
          cancelHold();
          ignoreReleaseClick.current = true;
          setOpen(true);
        }}
        onKeyDown={event => {
          if (!canQueue || showOptions) return;
          if (event.key === 'ArrowDown' || event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
        onClick={event => {
          if (ignoreReleaseClick.current && event.detail > 0) {
            event.preventDefault();
            ignoreReleaseClick.current = false;
          } else if (showOptions) {
            event.preventDefault();
            closeOptions();
          }
        }}>
        <ArrowUp size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {hint && <span id={menuId + '-hint'} hidden>{hint}</span>}
      {showOptions && (
        <div ref={menu} id={menuId} className="group-chat-send-options" role="menu" aria-label={t('chat.sendOptions')}>
          <button type="button" role="menuitem" onClick={() => {
            closeOptions();
            trigger.current?.form?.requestSubmit(trigger.current);
          }}><ArrowUp size={16} aria-hidden="true" />{t('chat.sendNow')}</button>
          <button type="button" role="menuitem" data-testid="group-chat-send-when-idle" onClick={() => {
            closeOptions();
            onQueue?.();
          }}><Clock size={16} aria-hidden="true" />{t('chat.sendWhenIdle')}</button>
        </div>
      )}
    </div>
  );
}
