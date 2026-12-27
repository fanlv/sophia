import { createContext, useContext, useEffect, useState } from 'react';

export function useMatches(condition) {
  const [matches, setMatches] = useState(() => matchMedia(condition).matches);
  useEffect(() => {
    const media = matchMedia(condition);
    const update = () => setMatches(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [condition]);
  return matches;
}

export const DIRECT_PREFIX = 'direct:';
export const isPlain = name => /\.(?:txt|text|log)$/i.test(name);
export const isDirectKey = key => typeof key === 'string' && key.startsWith(DIRECT_PREFIX);
export const directKey = fullPath => DIRECT_PREFIX + fullPath;
export const query = (root, path) => new URLSearchParams(path == null ? { root } : { root, path }).toString();

export function makeDirectFile(fullPath) {
  const normalized = fullPath.length > 1 ? fullPath.replace(/\/+$/, '') : fullPath;
  const slash = normalized.lastIndexOf('/');
  const dir = slash <= 0 ? '/' : normalized.slice(0, slash);
  const name = slash < 0 ? normalized : normalized.slice(slash + 1) || normalized;
  return { direct: true, key: directKey(normalized), fullPath: normalized, dir, name };
}

export function fileFullPath(file) {
  if (!file) return '';
  return file.direct ? file.fullPath : `${file.root.path}/${file.path}`;
}

export function fileDirPath(file) {
  if (!file) return '';
  if (file.direct) return file.dir;
  const full = `${file.root.path}/${file.path}`;
  const slash = full.lastIndexOf('/');
  return slash <= 0 ? '/' : full.slice(0, slash);
}

export function formatPath(fullPath, home) {
  if (!fullPath) return '';
  if (home && (fullPath === home || fullPath.startsWith(home + '/'))) {
    return '~' + fullPath.slice(home.length);
  }
  return fullPath;
}

export function pathSegments(dir, home) {
  if (!dir) return [];
  if (home && (dir === home || dir.startsWith(home + '/'))) {
    const rest = dir.slice(home.length).split('/').filter(Boolean);
    const list = [{ name: '~', path: home }];
    let current = home;
    for (const part of rest) {
      current = `${current}/${part}`;
      list.push({ name: part, path: current });
    }
    return list;
  }
  const list = [{ name: '/', path: '/' }];
  let current = '';
  for (const part of dir.split('/').filter(Boolean)) {
    current = `${current}/${part}`;
    list.push({ name: part, path: current });
  }
  return list;
}

export function looksLikePath(input) {
  let raw = (input || '').trim();
  if (/^(['"]).*\1$/.test(raw)) raw = raw.slice(1, -1).trim();
  return raw === '~' || raw.startsWith('/') || raw.startsWith('~/')
    || raw.startsWith('./') || raw.startsWith('../') || /^file:\/\//i.test(raw);
}

export function pathBaseName(dir) {
  if (!dir || dir === '/') return '/';
  const normalized = dir.replace(/\/+$/, '');
  const slash = normalized.lastIndexOf('/');
  return slash < 0 ? normalized : normalized.slice(slash + 1) || '/';
}

export function parentDirOf(dir) {
  if (!dir || dir === '/') return null;
  const normalized = dir.replace(/\/+$/, '');
  const slash = normalized.lastIndexOf('/');
  if (slash < 0) return null;
  return slash === 0 ? '/' : normalized.slice(0, slash);
}

export function isPathInside(targetPath, dirPath) {
  if (!targetPath || !dirPath) return false;
  if (targetPath === dirPath) return true;
  const prefix = dirPath === '/' ? '/' : dirPath + '/';
  return targetPath.startsWith(prefix);
}

export function dirAncestors(rootDir, targetDir) {
  if (!isPathInside(targetDir, rootDir)) return [];
  if (rootDir === targetDir) return [rootDir];
  const rest = (rootDir === '/' ? targetDir.slice(1) : targetDir.slice(rootDir.length + 1)).split('/').filter(Boolean);
  const list = [rootDir];
  let current = rootDir === '/' ? '' : rootDir;
  for (const part of rest) {
    current = `${current}/${part}`;
    list.push(current);
  }
  return list;
}

export function mergeOpenedDirs(dirs, newDir) {
  const existing = dirs.find(d => isPathInside(newDir, d));
  if (existing) return { dirs, root: existing, changed: false };
  const firstSub = dirs.findIndex(d => isPathInside(d, newDir));
  if (firstSub >= 0) {
    const next = [];
    dirs.forEach((d, idx) => {
      if (idx === firstSub) next.push(newDir);
      else if (!isPathInside(d, newDir)) next.push(d);
    });
    return { dirs: next, root: newDir, changed: true };
  }
  return { dirs: [newDir, ...dirs], root: newDir, changed: true };
}

export function promoteOpenedDir(dirs, oldDir, parentDir) {
  if (!parentDir || oldDir === parentDir) return { dirs, root: oldDir };
  const ancestor = dirs.find(d => d !== oldDir && isPathInside(parentDir, d));
  if (ancestor) return { dirs: dirs.filter(d => d !== oldDir), root: ancestor };
  const next = [];
  for (const d of dirs) {
    if (d === oldDir) next.push(parentDir);
    else if (!isPathInside(d, parentDir)) next.push(d);
  }
  return { dirs: next, root: parentDir };
}

export function disambiguateDirs(items, home) {
  const counts = new Map();
  for (const item of items) counts.set(item.name, (counts.get(item.name) || 0) + 1);
  const hints = new Map();
  for (const [name, count] of counts) {
    if (count < 2) continue;
    const group = items.filter(item => item.name === name);
    const partsList = group.map(item => {
      const parent = parentDirOf(item.path);
      return parent ? formatPath(parent, home).split('/').filter(Boolean) : [];
    });
    for (let i = 0; i < group.length; i++) {
      const parts = partsList[i];
      let depth = 1;
      while (depth < parts.length) {
        const candidate = parts.slice(-depth).join('/');
        const clash = partsList.some((other, j) => j !== i && other.slice(-depth).join('/') === candidate);
        if (!clash) break;
        depth++;
      }
      hints.set(group[i].key, parts.slice(-depth).join('/') || '/');
    }
  }
  return hints;
}

export const ReaderScope = createContext(null);

export function useReaderScope() {
  return useContext(ReaderScope);
}

export function createReaderScope(userId, environmentId) {
  const prefix = `sophia.reader.${userId}.`;
  const storageKey = key => prefix + (key === 'prefs' ? key : `${environmentId}.${key}`);
  const url = endpoint => {
    const [path, queryString] = endpoint.split('?');
    const params = new URLSearchParams(queryString);
    params.set('environmentId', environmentId);
    return `/api/v1/reader/${path}?${params}`;
  };
  return {
    url,
    load(key, fallback) {
      try { return JSON.parse(localStorage.getItem(storageKey(key))) ?? fallback; }
      catch { return fallback; }
    },
    save(key, value) {
      try { localStorage.setItem(storageKey(key), JSON.stringify(value)); } catch { /* private mode */ }
    },
    async api(endpoint, options = {}) {
      const response = await fetch(url(endpoint), {
        ...options, cache: 'no-store', headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      });
      const body = await response.text();
      if (!response.ok) {
        let message = body;
        try { const parsed = JSON.parse(body); message = parsed.msg || parsed.error || body; } catch { /* preserve full response */ }
        throw new Error(message || `HTTP ${response.status}`);
      }
      return JSON.parse(body);
    },
  };
}

export function useStored(key, fallback) {
  const { load, save } = useReaderScope();
  const [value, setValue] = useState(() => load(key, fallback));
  useEffect(() => save(key, value), [key, save, value]);
  return [value, setValue];
}

const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export function makeTree(root, index) {
  const tree = { ...root, ...index, key: root.id, dirs: new Map(), files: [], count: index.files.length };
  for (const path of index.files) {
    const parts = path.split('/');
    const name = parts.pop();
    let folder = tree;
    for (const dir of parts) {
      if (!folder.dirs.has(dir)) folder.dirs.set(dir, { name: dir, path: folder.path + '/' + dir, key: folder.key + '/' + dir, dirs: new Map(), files: [] });
      folder = folder.dirs.get(dir);
    }
    folder.files.push({ name, root, path, key: root.id + '/' + path });
  }
  function sort(node) {
    const compare = (a, b) => order.compare(a.name, b.name);
    node.dirs = [...node.dirs.values()].sort(compare);
    node.files.sort(compare);
    node.dirs.forEach(sort);
  }
  sort(tree);
  return tree;
}

export function flatten(roots) {
  const map = new Map();
  function visit(node) {
    node.files.forEach(f => map.set(f.key, f));
    node.dirs.forEach(visit);
  }
  roots.forEach(visit);
  return map;
}

export function ancestors(key) {
  const parts = key.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

export function localTarget(file, href) {
  if (!href || /^(?:[a-z][a-z\d+.\-]*:|\/\/)/i.test(href)) return null;
  try {
    const [target, anchor = ''] = href.split('#');
    const relative = decodeURIComponent(target.split('?')[0]);
    if (file?.direct) {
      if (!relative) return { path: file.fullPath, anchor: decodeURIComponent(anchor) };
      const parts = relative.startsWith('/') ? [] : file.dir.split('/').filter(Boolean);
      for (const part of relative.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
      return { path: '/' + parts.join('/'), anchor: decodeURIComponent(anchor) };
    }
    const parts = relative.startsWith('/') ? [] : file.path.split('/').slice(0, -1);
    for (const part of relative.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { if (!parts.length) return null; parts.pop(); }
      else parts.push(part);
    }
    return { path: relative ? parts.join('/') : file.path, anchor: decodeURIComponent(anchor) };
  } catch { return null; }
}
