import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTimeInput } from '../utils/time';
import { DateCalendar } from './DateCalendar';
import { TimerIcon } from './TimerPresentation';
import './ScheduleDateTimeInput.css';

export function ScheduleDateTimeInput({ value, timeZone, onChange }: {
  value: string;
  timeZone: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const calendarId = `${id}-calendar`;
  const anchorRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [calendarBase, setCalendarBase] = useState('');
  const [date, clock] = value.split('T');
  const [today, defaultClock] = calendarBase.split('T');
  const time = clock || defaultClock;

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (!calendarBase || !anchor || !popover) return;

    const desktop = window.matchMedia('(min-width: 769px) and (hover: hover) and (pointer: fine)');
    const position = () => {
      if (!desktop.matches) {
        popover.hidePopover();
        return;
      }
      const { left, top, bottom } = anchor.getBoundingClientRect();
      const { width, height } = popover.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(popover).getPropertyValue('--menu-gap')) || 4;
      const edge = 8;
      const lowerTop = bottom + gap;
      const upperTop = top - gap - height;
      const preferredTop = lowerTop + height <= window.innerHeight - edge || upperTop < edge ? lowerTop : upperTop;
      popover.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - width - edge))}px`;
      popover.style.top = `${Math.max(edge, Math.min(preferredTop, window.innerHeight - height - edge))}px`;
    };
    const closeOnScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) popover.hidePopover();
    };
    const observer = new ResizeObserver(position);
    observer.observe(popover);
    position();
    desktop.addEventListener('change', position);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', closeOnScroll, true);
    return () => {
      observer.disconnect();
      desktop.removeEventListener('change', position);
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [calendarBase]);

  return (
    <div className="form-field">
      <label htmlFor={id}>{t('timers.runAt')}</label>
      <div className="schedule-date-time" ref={anchorRef}>
        <input id={id} className="form-control schedule-date-time-native" type="datetime-local"
          required value={value} onChange={event => onChange(event.target.value)} />
        <button type="button" className="schedule-date-time-trigger" popoverTarget={calendarId}
          aria-expanded={Boolean(calendarBase)} aria-controls={calendarId} aria-label={t('timers.openDateTimePicker')}>
          <TimerIcon name="calendar" />
        </button>
        <div id={calendarId} className="schedule-calendar-popover" ref={popoverRef} popover="auto"
          data-ready={Boolean(calendarBase) || undefined}
          onToggle={event => setCalendarBase(event.newState === 'open' ? formatDateTimeInput(new Date(), timeZone) : '')}>
          {calendarBase && <DateCalendar compact value={date} today={today} clearLabel={t('timers.clearDateTime')}
            onSelect={day => {
              onChange(day ? `${day}T${time}` : '');
              if (!day) popoverRef.current?.hidePopover();
            }}
            footerStart={
              <label className="schedule-calendar-clock">
                <span>{t('timers.clockTime')}</span>
                <input type="time" value={time} onChange={event => {
                  if (event.target.value) onChange(`${date || today}T${event.target.value}`);
                }} />
              </label>
            } />}
        </div>
      </div>
    </div>
  );
}
