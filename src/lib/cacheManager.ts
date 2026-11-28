/**
 * Google Gemini Context Caching & Server Cache Storage Manager
 * Reference: https://ai.google.dev/gemini-api/docs/generate-content/caching
 * Reference: https://ai.google.dev/api/caching
 * Reference: https://ai.google.dev/gemini-api/docs/long-context
 *
 * Implements:
 * 1. Explicit Caching: cachedContents.create, cachedContents.update (TTL update), cachedContents.delete, cachedContents.list
 * 2. Minimum token threshold check (2,048 for Gemini 2.5, 4,096 for Gemini 3.x)
 * 3. Implicit Caching optimization (prefix ordering & usageMetadata tracking)
 * 4. Files API upload for large documents/assets (resumable upload)
 * 5. Lifecycle management: TTL extension, storage billing prevention (delete on exit), cost savings calculation
 */

import type { AICacheInfo, GeminiFileRef } from '../types/entry';

export interface GeminiCachedContent {
  name: string; // e.g. "cachedContents/abc123xyz"
  model: string; // e.g. "models/gemini-2.5-flash"
  displayName?: string;
  createTime?: string;
  updateTime?: string;
  expireTime: string;
  usageMetadata?: {
    totalTokenCount?: number;
  };
}

export interface ContextCacheStats {
  activeCaches: GeminiCachedContent[];
  cacheHits: number;
  totalCachedTokens: number;
  totalSavedTokens: number;
  lastCacheInfo: AICacheInfo | null;
}

// In-memory stats tracker
let memoryStats: ContextCacheStats = {
  activeCaches: [],
  cacheHits: 0,
  totalCachedTokens: 0,
  totalSavedTokens: 0,
  lastCacheInfo: null,
};

/**
 * Returns the minimum input token threshold required for explicit caching.
 * Gemini 2.5 family: 2,048 tokens
 * Gemini 3.x family: 4,096 tokens
 * Legacy Gemini 1.5: 32,768 tokens
 */
export function getMinTokenThreshold(modelName: string): number {
  const m = modelName.toLowerCase();
  if (m.includes('2.5')) return 2048;
  if (m.includes('gemini-3')) return 4096;
  if (m.includes('1.5')) return 32768;
  return 2048;
}

/**
 * Fast rough token estimation: Korean ~ 1.5-2 tokens/char, English/Code ~ 0.25-0.35 tokens/char
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  let koreanChars = 0;
  let otherChars = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7af) {
      koreanChars++;
    } else {
      otherChars++;
    }
  }
  return Math.ceil(koreanChars * 1.6 + otherChars * 0.3);
}

/**
 * Fast 32-bit FNV-1a hash
 */
export function hashString(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/* ------------------------------------------------------------------ */
/* Google Gemini Server-side CachedContents REST API                   */
/* ------------------------------------------------------------------ */

/**
 * Combine a per-request timeout signal with an optional caller AbortSignal
 */
function createTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof (AbortSignal as any).any === 'function') {
    return (AbortSignal as any).any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const abortWith = (sig: AbortSignal) => {
    try {
      controller.abort((sig as any).reason);
    } catch {
      controller.abort();
    }
  };
  if (externalSignal.aborted) {
    abortWith(externalSignal);
    return controller.signal;
  }
  if (timeoutSignal.aborted) {
    abortWith(timeoutSignal);
    return controller.signal;
  }
  externalSignal.addEventListener('abort', () => abortWith(externalSignal), { once: true });
  timeoutSignal.addEventListener('abort', () => abortWith(timeoutSignal), { once: true });
  return controller.signal;
}

/**
 * List all active context caches for the API key
 */
export async function listGeminiCachedContents(
  apiKey: string,
  signal?: AbortSignal
): Promise<GeminiCachedContent[]> {
  if (!apiKey?.trim()) return [];
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${apiKey.trim()}`;
    const res = await fetch(url, { signal: createTimeoutSignal(15000, signal) });
    if (!res.ok) {
      return [];
    }
    const data = await res.json();
    const list: GeminiCachedContent[] = Array.isArray(data.cachedContents) ? data.cachedContents : [];
    memoryStats.activeCaches = list;
    return list;
  } catch (err: any) {
    if (signal?.aborted) {
      throw err;
    }
    console.warn('Failed to list Gemini cachedContents:', err);
    return [];
  }
}

/**
 * Create a new Explicit Context Cache on Google's servers
 * Reference: https://ai.google.dev/api/caching#CachedContent
 */
export async function createGeminiCachedContent(
  apiKey: string,
  params: {
    model: string;
    displayName: string;
    systemInstruction: string;
    extraContents?: Array<{ role: string; parts: Array<{ text?: string; fileData?: { fileUri: string; mimeType: string } }> }>;
    ttlSeconds?: number;
    signal?: AbortSignal;
  }
): Promise<GeminiCachedContent> {
  const cleanModel = params.model.replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${apiKey.trim()}`;
  const ttl = `${params.ttlSeconds || 3600}s`; // default 1 hour

  const contents = params.extraContents && params.extraContents.length > 0
    ? params.extraContents
    : [
        {
          role: 'user',
          parts: [
            {
              text: '엔트리(EntryJS) 블록 사양, 좌표계, null 슬롯 인디케이터 규칙, 200여종의 오브젝트 라이브러리 및 패치 규격을 숙지하고 후속 코드 생성 준비를 하세요.',
            },
          ],
        },
        {
          role: 'model',
          parts: [
            {
              text: '네, 엔트리의 모든 블록 명세(when_run_button_click, when_some_key_pressed, _if, repeat_inf 등)와 오브젝트 카탈로그를 캐시 컨텍스트로 숙지했습니다.',
            },
          ],
        },
      ];

  const body = {
    model: `models/${cleanModel}`,
    displayName: params.displayName,
    systemInstruction: {
      parts: [{ text: params.systemInstruction }],
    },
    contents,
    ttl,
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: createTimeoutSignal(15000, params.signal),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error?.message || `캐시 생성 실패 (${res.status}: ${res.statusText})`);
  }

  const created: GeminiCachedContent = await res.json();
  memoryStats.activeCaches = [created, ...memoryStats.activeCaches.filter((c) => c.name !== created.name)];
  return created;
}

/**
 * Update the TTL of an existing cache on Google's servers
 * Reference: PATCH https://generativelanguage.googleapis.com/v1beta/{name}?updateMask=ttl
 */
export async function updateGeminiCacheTtl(
  apiKey: string,
  cacheName: string,
  newTtlSeconds: number,
  signal?: AbortSignal
): Promise<GeminiCachedContent> {
  const url = `https://generativelanguage.googleapis.com/v1beta/${cacheName}?updateMask=ttl&key=${apiKey.trim()}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ttl: `${newTtlSeconds}s`,
    }),
    signal: createTimeoutSignal(15000, signal),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error?.message || `캐시 TTL 연장 실패 (${res.status})`);
  }

  const updated: GeminiCachedContent = await res.json();
  memoryStats.activeCaches = memoryStats.activeCaches.map((c) => (c.name === updated.name ? updated : c));
  return updated;
}

/**
 * Delete a cache from Google's servers to stop storage charges immediately
 * Reference: DELETE https://generativelanguage.googleapis.com/v1beta/{name}
 */
export async function deleteGeminiCachedContent(
  apiKey: string,
  cacheName: string,
  signal?: AbortSignal
): Promise<boolean> {
  const url = `https://generativelanguage.googleapis.com/v1beta/${cacheName}?key=${apiKey.trim()}`;
  const res = await fetch(url, {
    method: 'DELETE',
    signal: createTimeoutSignal(15000, signal),
  });
  if (res.ok) {
    memoryStats.activeCaches = memoryStats.activeCaches.filter((c) => c.name !== cacheName);
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Google Gemini Files API (Upload large documents for caching)        */
/* Reference: https://ai.google.dev/api/files                         */
/* ------------------------------------------------------------------ */

/**
 * Upload a document or data file to Gemini Files API using the Resumable Upload protocol.
 * The uploaded file URI can be passed to cachedContents.create extraContents.
 */
export async function uploadFileToGemini(
  apiKey: string,
  file: File | Blob,
  displayName: string,
  mimeType: string
): Promise<GeminiFileRef> {
  const size = file.size;
  const startUrl = `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${apiKey.trim()}`;

  // 1. Initiate Resumable Upload Session
  const initRes = await fetch(startUrl, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(size),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      file: { display_name: displayName },
    }),
  });

  if (!initRes.ok) {
    const err = await initRes.json().catch(() => null);
    throw new Error(err?.error?.message || `파일 업로드 세션 생성 실패 (${initRes.status})`);
  }

  const uploadUrl = initRes.headers.get('x-goog-upload-url') || initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('업로드 URL을 수신하지 못했습니다.');
  }

  // 2. Upload file bytes & finalize
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(size),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: file,
  });

  if (!uploadRes.ok) {
    const err = await uploadRes.json().catch(() => null);
    throw new Error(err?.error?.message || `파일 데이터 전송 실패 (${uploadRes.status})`);
  }

  const data = await uploadRes.json();
  const f = data.file;
  return {
    name: f.name,
    uri: f.uri,
    mimeType: f.mimeType || mimeType,
    displayName: f.displayName || displayName,
    sizeBytes: Number(f.sizeBytes) || size,
    expirationTime: f.expirationTime,
  };
}

/* ------------------------------------------------------------------ */
/* High-level Context Cache Orchestration                             */
/* ------------------------------------------------------------------ */

export interface CacheResolution {
  mode: 'explicit' | 'implicit';
  cachedContentName?: string;
  note?: string;
}

/**
 * Ensures a valid Gemini context cache exists, respecting model token thresholds.
 * If total static tokens >= minThreshold (e.g. 2,048 for Gemini 2.5):
 *   - Checks existing active caches; if one is about to expire, extends TTL.
 *   - Creates new cachedContent if none exists.
 * If total static tokens < minThreshold:
 *   - Falls back gracefully to Implicit Caching (prefix caching with 0 storage fee).
 */
export async function getOrPrepareGeminiCache(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  referenceFiles?: GeminiFileRef[];
  ttlMinutes?: number;
  autoExtend?: boolean;
  signal?: AbortSignal;
}): Promise<CacheResolution> {
  const { apiKey, model, systemPrompt, referenceFiles, ttlMinutes = 60, autoExtend = true, signal } = params;
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const cleanModel = model.replace(/^models\//, '');
  const minThreshold = getMinTokenThreshold(cleanModel);

  // Estimate token size of the static system instruction + files
  let estimatedTokens = estimateTokenCount(systemPrompt);
  if (referenceFiles && referenceFiles.length > 0) {
    for (const rf of referenceFiles) {
      estimatedTokens += Math.ceil((rf.sizeBytes || 1000) / 4);
    }
  }

  // If token count is below threshold, use implicit caching (no explicit cache creation needed)
  if (estimatedTokens < minThreshold) {
    return {
      mode: 'implicit',
      note: `정적 프롬프트 크기(~${estimatedTokens.toLocaleString()} tok)가 모델 최소 임계값(${minThreshold.toLocaleString()} tok) 미만이므로 자동 접두사 암시적 캐싱(Implicit Caching)을 적용합니다.`,
    };
  }

  const promptHash = hashString(systemPrompt + (referenceFiles?.map((f) => f.name).join(',') || ''));
  const displayName = `vibentry_${promptHash.slice(0, 8)}`;

  // 1. Check existing active caches for this model & display name
  try {
    const existingList = await listGeminiCachedContents(apiKey, signal);
    const now = Date.now();
    const match = existingList.find((c) => {
      const isModelMatch =
        typeof c.model === 'string' &&
        (c.model === `models/${cleanModel}` || c.model.endsWith(`/${cleanModel}`));
      const isNameMatch = c.displayName === displayName;
      const expireMs = c.expireTime ? new Date(c.expireTime).getTime() : 0;
      return isModelMatch && isNameMatch && expireMs > now + 60000;
    });

    if (match) {
      const expireMs = new Date(match.expireTime).getTime();
      // If expiring in less than 15 minutes and autoExtend is enabled, extend TTL
      if (autoExtend && expireMs - now < 15 * 60 * 1000) {
        try {
          const extended = await updateGeminiCacheTtl(apiKey, match.name, ttlMinutes * 60, signal);
          return {
            mode: 'explicit',
            cachedContentName: extended.name,
            note: `기존 캐시('${match.name}')의 유효시간을 ${ttlMinutes}분으로 자동 연장했습니다.`,
          };
        } catch (extErr: any) {
          if (signal?.aborted) throw extErr;
          // fall through to using existing
        }
      }

      return {
        mode: 'explicit',
        cachedContentName: match.name,
        note: `활성화된 명시적 캐시('${match.name}')를 재사용합니다 (만료: ${new Date(match.expireTime).toLocaleTimeString()}).`,
      };
    }
  } catch (err: any) {
    if (signal?.aborted) throw err;
    console.warn('Error checking existing caches:', err);
  }

  // 2. Create new explicit cache
  try {
    const extraContents = referenceFiles && referenceFiles.length > 0
      ? [
          {
            role: 'user',
            parts: referenceFiles.map((rf) => ({
              fileData: { fileUri: rf.uri, mimeType: rf.mimeType },
            })),
          },
        ]
      : undefined;

    const created = await createGeminiCachedContent(apiKey, {
      model: cleanModel,
      displayName,
      systemInstruction: systemPrompt,
      extraContents,
      ttlSeconds: ttlMinutes * 60,
      signal,
    });

    return {
      mode: 'explicit',
      cachedContentName: created.name,
      note: `새로운 명시적 캐시('${created.name}')가 생성되었습니다 (TTL: ${ttlMinutes}분).`,
    };
  } catch (err: any) {
    if (signal?.aborted) throw err;
    console.warn('Explicit cache creation failed, falling back to implicit caching:', err);
    return {
      mode: 'implicit',
      note: `명시적 캐시 생성 실패 (${err.message}). 암시적 접두사 캐싱(Implicit Caching)으로 진행합니다.`,
    };
  }
}

/**
 * Record usageMetadata from a generateContent response
 */
export function recordGeminiUsage(
  mode: 'explicit' | 'implicit' | 'none',
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
  },
  cacheName?: string,
  note?: string
): AICacheInfo {
  const promptTokens = usageMetadata?.promptTokenCount || 0;
  const cachedTokens = usageMetadata?.cachedContentTokenCount || 0;
  const outputTokens = usageMetadata?.candidatesTokenCount || 0;

  if (cachedTokens > 0) {
    memoryStats.cacheHits += 1;
    memoryStats.totalCachedTokens += cachedTokens;
    memoryStats.totalSavedTokens += cachedTokens;
  }

  const info: AICacheInfo = {
    mode,
    cachedTokens,
    promptTokens,
    outputTokens,
    cacheName,
    note,
  };

  memoryStats.lastCacheInfo = info;
  return info;
}

/**
 * Get current live Context Cache stats
 */
export function getContextCacheStats(): ContextCacheStats {
  return { ...memoryStats };
}

/* ------------------------------------------------------------------ */
/* Browser Cache Storage (Client-side fast response & model caching)  */
/* ------------------------------------------------------------------ */

const BROWSER_CACHE_NAME = 'vibentry-ai-v1';

export interface CacheStatsSummary {
  storageEntryCount: number;
  cacheHits: number;
  totalSavedTokens: number;
  lastHitType: 'explicit' | 'implicit' | 'none';
  activeCaches: GeminiCachedContent[];
}

export async function getCacheStorageItem<T>(key: string): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  try {
    if ('caches' in window) {
      const cache = await window.caches.open(BROWSER_CACHE_NAME);
      const req = new Request(`https://vibentry.cache/${key}`);
      const res = await cache.match(req);
      if (res) {
        const item = await res.json();
        if (!item.expireAt || item.expireAt > Date.now()) {
          return item.data as T;
        }
        await cache.delete(req);
      }
    }
  } catch {
    // fallback
  }
  return null;
}

export async function setCacheStorageItem<T>(
  key: string,
  data: T,
  ttlMs = 15 * 60 * 1000
): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('caches' in window) {
      const cache = await window.caches.open(BROWSER_CACHE_NAME);
      const req = new Request(`https://vibentry.cache/${key}`);
      const res = new Response(
        JSON.stringify({
          data,
          expireAt: Date.now() + ttlMs,
        }),
        {
          headers: { 'Content-Type': 'application/json' },
        }
      );
      await cache.put(req, res);
    }
  } catch {
    // ignore
  }
}

export async function clearAICacheStorage(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('caches' in window) {
      await window.caches.delete(BROWSER_CACHE_NAME);
    }
  } catch {
    // ignore
  }
}

export function recordCacheHit(
  type: 'explicit' | 'implicit' | 'cache_storage_response',
  tokens: number
): void {
  memoryStats.cacheHits += 1;
  memoryStats.totalCachedTokens += tokens;
  memoryStats.totalSavedTokens += tokens;
  memoryStats.lastCacheInfo = {
    mode: type === 'explicit' ? 'explicit' : 'implicit',
    cachedTokens: tokens,
    promptTokens: tokens,
    outputTokens: 0,
    note: type === 'cache_storage_response' ? 'Cache Storage 응답' : undefined,
  };
}

export async function getCacheStats(): Promise<CacheStatsSummary> {
  let count = 0;
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(BROWSER_CACHE_NAME);
      const keys = await cache.keys();
      count = keys.length;
    } catch {
      // ignore
    }
  }
  return {
    storageEntryCount: count,
    cacheHits: memoryStats.cacheHits,
    totalSavedTokens: memoryStats.totalSavedTokens,
    lastHitType: memoryStats.lastCacheInfo?.mode || 'none',
    activeCaches: memoryStats.activeCaches,
  };
}

/**
 * Delete all active caches created by Vibentry (manual button or page unload)
 */
export async function deleteAllVibentryCaches(apiKey: string): Promise<number> {
  const list = await listGeminiCachedContents(apiKey);
  let deletedCount = 0;
  for (const c of list) {
    if (c.displayName?.startsWith('vibentry_') || c.displayName?.startsWith('viventry_')) {
      const ok = await deleteGeminiCachedContent(apiKey, c.name);
      if (ok) deletedCount++;
    }
  }
  return deletedCount;
}

export const deleteAllViventryCaches = deleteAllVibentryCaches;

/**
 * Setup beforeunload listener if user wants caches cleaned up on exit
 */
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    try {
      const raw =
        localStorage.getItem('vibentry_llm_settings') ||
        localStorage.getItem('viventry_llm_settings');
      if (raw) {
        const settings = JSON.parse(raw);
        if (settings.deleteCacheOnExit && settings.apiKey && memoryStats.activeCaches.length > 0) {
          for (const c of memoryStats.activeCaches) {
            if (c.displayName?.startsWith('vibentry_') || c.displayName?.startsWith('viventry_')) {
              const url = `https://generativelanguage.googleapis.com/v1beta/${c.name}?key=${settings.apiKey}`;
              // keepalive fetch works reliably on beforeunload
              fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {});
            }
          }
        }
      }
    } catch {
      // ignore
    }
  });
}
