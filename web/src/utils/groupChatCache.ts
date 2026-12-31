import type { GroupChatPage } from '../hooks/useGroupChatTimeline';

const MAX_ROWS = 160;
const MAX_BYTES = 2 * 1024 * 1024;
let database: Promise<IDBDatabase> | undefined;
let account: string | undefined;
const deletions = new Set<(jobId?: string) => void>();

function openCache() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('sophia-group-chat', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('heads');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Group chat cache is blocked'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

export function setGroupChatCacheUser(userId?: string) {
  const previous = account;
  account = userId;
  if (previous && previous !== userId) void writeGroupChatCache(previous, undefined);
}

export function subscribeToChatDeletions(listener: (jobId?: string) => void) {
  deletions.add(listener);
  return () => { deletions.delete(listener); };
}

export function invalidateGroupChat(jobId?: string) {
  if (account) void writeGroupChatCache(account, undefined);
  for (const listener of deletions) listener(jobId);
}

export async function readGroupChatCache(userId: string): Promise<GroupChatPage | undefined> {
  if (userId !== account) return;
  try {
    const db = await openCache();
    const data = await new Promise<Blob | undefined>((resolve, reject) => {
      const request = db.transaction('heads').objectStore('heads').get(userId);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!data || data.size > MAX_BYTES) return;
    const page = JSON.parse(await data.text()) as GroupChatPage;
    if (account === userId && Array.isArray(page.messages) && page.messages.length <= MAX_ROWS &&
        typeof page.nextCursor === 'string' && typeof page.revision === 'string') return page;
  } catch { /* Private browsing and corrupt or evicted snapshots fall back to the network. */ }
}

// Rows are sorted oldest first. A truncated job must be fetched in full even
// when its server version has not changed since the last visit.
function encodeHead(head: GroupChatPage) {
  const versions = head.jobVersions && { ...head.jobVersions };
  let count = Math.min(MAX_ROWS, head.messages.length);
  let start = 0;
  for (;;) {
    const offset = head.messages.length - count;
    if (versions) {
      for (const row of head.messages.slice(start, offset)) versions[row.jobId] = '';
    }
    const snapshot = {
      messages: head.messages.slice(offset), jobVersions: versions,
      nextCursor: offset ? '' : head.nextCursor, revision: offset ? '' : head.revision,
    };
    const data = new Blob([JSON.stringify(snapshot)]);
    if (data.size <= MAX_BYTES || !count) return data;
    start = offset;
    count = Math.floor(count / 2);
  }
}

export async function writeGroupChatCache(userId: string, head: GroupChatPage | undefined) {
  try {
    const db = await openCache();
    if (head && account !== userId) return;
    const store = db.transaction('heads', 'readwrite').objectStore('heads');
    if (head) store.put(encodeHead(head), userId);
    else store.delete(userId);
  } catch { /* Storage is optional. */ }
}
