import type { TFunction } from 'i18next';

export async function timerFetch<T>(path: string, method = 'GET', body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method, signal,
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} · HTTP ${response.status}\n${raw}`);
  return JSON.parse(raw) as T;
}

export function timerDate(value: string | number, zone?: string, locale?: string) {
  const date = new Date(value);
  try {
    return date.toLocaleString(locale, {
      dateStyle: 'medium', timeStyle: 'short', ...(zone && zone !== 'Local' && { timeZone: zone }),
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
  }
}

export function timerExecutionDate(date: Date, zone?: string) {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: zone && zone !== 'Local' ? zone : undefined });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    formatter = new Intl.DateTimeFormat('en-CA', options);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
  const currentYear = formatter.formatToParts(new Date()).find(part => part.type === 'year')?.value;
  const datePrefix = parts.year === currentYear ? '' : parts.year.padStart(4, '0') + '-';
  return `${datePrefix}${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function cronToHuman(expr: string, t: TFunction): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return expr;
  const [min, hour, dom, mon, dow] = parts;

  const isNum = (s: string) => /^\d+$/.test(s);

  if (hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    if (min === '*') return t('cron.human.everyMinute');
    if (min.startsWith('*/')) return t('cron.human.everyNMinutes', { n: min.slice(2) });
    if (isNum(min)) return t('cron.human.everyHourAtMinute', { min });
    return expr;
  }

  if (hour.startsWith('*/') && dom === '*' && mon === '*' && dow === '*' && isNum(min)) {
    return t('cron.human.everyNHours', { n: hour.slice(2) });
  }

  if (isNum(hour) && isNum(min) && dom === '*' && mon === '*') {
    const time = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
    if (dow === '*') return t('cron.human.everyDayAt', { time });
    const dowLabel = t(`cron.dow.${dow}`, { defaultValue: dow });
    return t('cron.human.dowAt', { dow: dowLabel, time });
  }

  return expr;
}
