import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TimerIcon } from './TimerPresentation';
import './DateCalendar.css';

const copy = 'settings.storage.history.calendar';

function utcDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function shiftMonth(date: Date, offset: number) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + offset;
  const lastDay = utcDate(year, month + 1, 0).getUTCDate();
  return utcDate(year, month, Math.min(date.getUTCDate(), lastDay));
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function supportedDate(date: Date) {
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999;
}

function localToday() {
  const now = new Date();
  return utcDate(now.getFullYear(), now.getMonth(), now.getDate());
}

export function DateCalendar({ id, value, onSelect, today: todayValue, compact, footerStart, clearLabel }: {
  id?: string;
  value: string;
  onSelect: (date: string) => void;
  today?: string;
  compact?: boolean;
  footerStart?: ReactNode;
  clearLabel?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const weekStart = locale.startsWith('zh') ? 1 : 0;
  const [today] = useState(() => todayValue ? new Date(`${todayValue}T00:00:00Z`) : localToday());
  const [cursor, setCursor] = useState(() => value ? new Date(`${value}T00:00:00Z`) : today);
  const [choosingMonth, setChoosingMonth] = useState(false);
  const dayButton = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(true);

  useLayoutEffect(() => {
    if (focusDay.current && dayButton.current) {
      dayButton.current.focus({ preventScroll: true });
      focusDay.current = false;
    }
  }, [cursor, choosingMonth]);

  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const todayKey = dateKey(today);
  const cursorKey = dateKey(cursor);
  const offset = (utcDate(year, month, 1).getUTCDay() - weekStart + 7) % 7;
  const rows = compact ? Math.ceil((offset + utcDate(year, month + 1, 0).getUTCDate()) / 7) : 6;
  const dateFormat = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, {
    calendar: 'gregory', timeZone: 'UTC', ...options,
  });
  const heading = dateFormat(choosingMonth ? { year: 'numeric' } : { year: 'numeric', month: 'long' }).format(cursor);
  const weekdayShort = dateFormat({ weekday: 'short' });
  const weekdayLong = dateFormat({ weekday: 'long' });
  const fullDate = dateFormat({ dateStyle: 'full' });
  const monthShort = dateFormat({ month: 'short' });
  const monthLong = dateFormat({ month: 'long' });
  const previous = shiftMonth(cursor, choosingMonth ? -12 : -1);
  const next = shiftMonth(cursor, choosingMonth ? 12 : 1);

  function handleDayKey(event: KeyboardEvent<HTMLButtonElement>, date: Date) {
    const shiftDay = (days: number) => utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
    const weekday = (date.getUTCDay() - weekStart + 7) % 7;
    let destination: Date;
    switch (event.key) {
      case 'ArrowLeft': destination = shiftDay(-1); break;
      case 'ArrowRight': destination = shiftDay(1); break;
      case 'ArrowUp': destination = shiftDay(-7); break;
      case 'ArrowDown': destination = shiftDay(7); break;
      case 'Home': destination = shiftDay(-weekday); break;
      case 'End': destination = shiftDay(6 - weekday); break;
      case 'PageUp': destination = shiftMonth(date, event.shiftKey ? -12 : -1); break;
      case 'PageDown': destination = shiftMonth(date, event.shiftKey ? 12 : 1); break;
      default: return;
    }
    event.preventDefault();
    if (supportedDate(destination)) {
      focusDay.current = true;
      setCursor(destination);
    }
  }

  function selectDay(day: Date) {
    focusDay.current = true;
    setCursor(day);
    setChoosingMonth(false);
    onSelect(dateKey(day));
  }

  return (
    <section id={id} className="date-calendar" data-compact={compact || undefined} aria-label={t(`${copy}.chooseDate`)}>
      <div className="date-calendar-header">
        <button type="button" className="date-calendar-heading" aria-expanded={choosingMonth}
          aria-label={`${t(`${copy}.${choosingMonth ? 'showDays' : 'chooseMonth'}`)}, ${heading}`}
          onClick={() => setChoosingMonth((visible) => !visible)}>
          <span aria-live="polite">{heading}</span>
          <TimerIcon name="chevron" className="timer-icon date-calendar-down" />
        </button>
        <div className="date-calendar-nav">
          <button type="button" aria-label={t(`${copy}.${choosingMonth ? 'previousYear' : 'previousMonth'}`)}
            disabled={!supportedDate(previous)} onClick={() => setCursor(previous)}>
            <TimerIcon name="chevron" className="timer-icon date-calendar-back" />
          </button>
          <button type="button" aria-label={t(`${copy}.${choosingMonth ? 'nextYear' : 'nextMonth'}`)}
            disabled={!supportedDate(next)} onClick={() => setCursor(next)}>
            <TimerIcon name="chevron" />
          </button>
        </div>
      </div>
      {choosingMonth ? <div className="date-calendar-months">
        {Array.from({ length: 12 }, (_, index) => {
          const date = utcDate(year, index, 1);
          return <button key={index} type="button" className="date-calendar-month" aria-pressed={index === month}
            aria-label={monthLong.format(date)} onClick={() => {
              focusDay.current = true;
              setCursor(shiftMonth(cursor, index - month));
              setChoosingMonth(false);
            }}>{monthShort.format(date)}</button>;
        })}
      </div> : <table className="date-calendar-grid" role="grid" aria-label={heading}>
        <thead>
          <tr>{Array.from({ length: 7 }, (_, column) => {
            const date = utcDate(2024, 0, 7 + weekStart + column);
            return <th key={column} scope="col" aria-label={weekdayLong.format(date)}>{weekdayShort.format(date)}</th>;
          })}</tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => <tr key={row}>
            {Array.from({ length: 7 }, (_, column) => {
              const date = utcDate(year, month, row * 7 + column - offset + 1);
              if (!supportedDate(date)) return <td key={column} />;
              const key = dateKey(date);
              const active = key === cursorKey;
              const selected = key === value;
              return <td key={column} aria-selected={selected}>
                <button type="button" className="date-calendar-day" data-date={key}
                  data-outside={date.getUTCMonth() !== month || undefined}
                  aria-current={key === todayKey ? 'date' : undefined} aria-label={fullDate.format(date)}
                  ref={active ? dayButton : undefined} tabIndex={active ? 0 : -1}
                  onKeyDown={(event) => handleDayKey(event, date)} onClick={() => selectDay(date)}>
                  <span>{date.getUTCDate()}</span>
                </button>
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>}
      <div className="date-calendar-footer">
        {footerStart}
        <button type="button" disabled={!value} onClick={() => onSelect('')}>{clearLabel ?? t(`${copy}.clear`)}</button>
        <button type="button" onClick={() => selectDay(today)}>{t(`${copy}.today`)}</button>
      </div>
    </section>
  );
}
