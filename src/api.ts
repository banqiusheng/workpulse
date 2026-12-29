export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const memorySwr = new Map<string, unknown>();
const STORAGE_PREFIX = "wr_swr_v2_";

export function readSwrCache<T>(key: string): T | null {
  if (memorySwr.has(key)) {
    return memorySwr.get(key) as T;
  }
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memorySwr.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function writeSwrCache<T>(key: string, value: T): void {
  memorySwr.set(key, value);
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
  } catch {
    // 忽略隐私模式或配额超限
  }
}

export function clearAllSwrCache(): void {
  memorySwr.clear();
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keysToRemove.push(k);
    }
    for (const k of keysToRemove) localStorage.removeItem(k);
  } catch {
    // ignore
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  // credentials: "include" 与 index.html 中 <link rel="preload" crossorigin="use-credentials"> 严格对齐，命中浏览器预加载缓存
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof data.error === "string" ? data.error : `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status);
  }

  return data as T;
}
