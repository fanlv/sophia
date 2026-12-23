export async function requestJSON<T>(url: string, options?: RequestInit): Promise<T> {
  const request = `${options?.method || 'GET'} ${new URL(url, window.location.href)}`;
  let res: Response | undefined;
  let raw: string;
  try {
    res = await fetch(url, options);
    raw = await res.text();
  } catch (cause) {
    const status = res ? ` — HTTP ${res.status}` : '';
    const detail = options?.signal?.aborted ? options.signal.reason : cause;
    throw new Error(`${request}${status}\n${String(detail)}`, { cause });
  }
  if (!res.ok) throw new Error(`${request} — HTTP ${res.status}\n${raw}`);
  try {
    return JSON.parse(raw) as T;
  } catch (cause) {
    throw new Error(`${request} — HTTP ${res.status}\n${raw}`, { cause });
  }
}
