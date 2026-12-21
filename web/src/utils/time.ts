/**
 * Format a unix-millisecond timestamp for display on message bubbles.
 * - Same day: "HH:mm"
 * - Same year: "MM-DD HH:mm"
 * - Different year: "YYYY-MM-DD HH:mm"
 * - Returns empty string if timestamp is 0 or falsy.
 */
export function formatMessageTime(ts: number | undefined | null): string {
  if (!ts) return '';
  const date = new Date(ts);
  if (isNaN(date.getTime())) return '';

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return hhmm;
  }

  const mmdd = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${mmdd} ${hhmm}`;
  }

  return `${date.getFullYear()}-${mmdd} ${hhmm}`;
}

export function formatDateTimeInput(date: Date, zone?: string): string {
  if (Number.isNaN(date.getTime())) return '';
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: zone && zone !== 'Local' ? zone : undefined });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // The time zone field can contain a partially typed value while editing.
    formatter = new Intl.DateTimeFormat('en-CA', options);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
