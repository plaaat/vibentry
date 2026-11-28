/**
 * Vibentry Official Entry Sprite Catalog Manager
 * 
 * Provides access to all 2,146+ official Entry sprites hosted on playentry.org
 * including full multi-frame costume pictures, high-res SVG/PNG assets, and official categories.
 */

import type { EntryPicture } from '../types/entry';

export interface EntryOfficialPicture {
  id?: string | null;
  name: string;
  filename: string;
  imageType?: string | null;
  dimension?: {
    width: number;
    height: number;
  };
}

export interface EntryOfficialSprite {
  id: string;
  name: string;
  category?: {
    main: string;
    sub?: string | null;
  };
  pictures: EntryOfficialPicture[];
}

export type OfficialEntrySprite = EntryOfficialSprite;

export interface OfficialCategoryMeta {
  id: string;
  label: string;
  emoji: string;
}

export const OFFICIAL_CATEGORIES: OfficialCategoryMeta[] = [
  { id: 'all', label: '전체 (2,146)', emoji: '🗂️' },
  { id: 'entrybot_friends', label: '엔트리봇 (191)', emoji: '🤖' },
  { id: 'main_IYYpuwnMXN', label: '우엔보 (87)', emoji: '👾' },
  { id: 'people', label: '사람 (164)', emoji: '🧑' },
  { id: 'animal', label: '동물 (148)', emoji: '🐶' },
  { id: 'plant', label: '식물 (89)', emoji: '🌸' },
  { id: 'vehicles', label: '탈것 (75)', emoji: '🚗' },
  { id: 'architect', label: '건물 (100)', emoji: '🏰' },
  { id: 'food', label: '음식 (128)', emoji: '🍔' },
  { id: 'environment', label: '환경 (126)', emoji: '🌲' },
  { id: 'stuff', label: '물건 (408)', emoji: '🎁' },
  { id: 'fantasy', label: '판타지 (153)', emoji: '🧙' },
  { id: 'interface', label: '인터페이스 (239)', emoji: '🔘' },
  { id: 'background', label: '배경 (238)', emoji: '🏞️' },
];

/** Common Korean and English stopwords to filter when extracting search keywords */
const STOPWORDS = new Set([
  '만들어줘', '만들어', '만들기', '생성해줘', '생성', '해줘', '추가해줘', '추가',
  '게임', '프로젝트', '오브젝트', '캐릭터', '버튼', '화면', '배경', '스프라이트',
  '하나', '두개', '세개', '여러개', '다양한', '멋진', '재미있는', '재밌는',
  '그리고', '그런데', '하지만', '또한', '에서', '으로', '로', '을', '를', '이', '가',
  '에', '와', '과', '의', '도', '만', '은', '는', '하고', '등', '등등',
  '어떻게', '이렇게', '저렇게', '위해', '통해', '있는', '없는', '대한',
  'play', 'game', 'make', 'create', 'add', 'with', 'the', 'this', 'that',
  'from', 'into', 'for', 'and', 'or', 'not', 'are', 'is'
]);

/** Single-character meaningful Korean nouns that shouldn't be filtered out by length */
const MEANINGFUL_SINGLE_CHAR_NOUNS = new Set([
  '새', '달', '해', '차', '꽃', '물', '별', '공', '총', '문', '배',
  '쥐', '소', '말', '곰', '양', '용', '산', '길', '책', '돌', '불', '돈'
]);

/** Sample popular sprites representing major categories to ensure variety */
const POPULAR_SAMPLE_SPRITE_NAMES = [
  '엔트리봇',
  '걷는 엔트리봇',
  '들판',
  '거실',
  '우주',
  '자동차',
  '사과',
  '강아지',
  '고양이',
  '별',
  '시작 버튼',
  '동전',
  '구름',
  '나무',
  '마법사',
  '비행기',
];

/** In-memory cache of loaded official sprites */
let officialSpritesCache: EntryOfficialSprite[] | null = null;
let loadPromise: Promise<EntryOfficialSprite[]> | null = null;

/** Build official Entry upload image URL */
export function getOfficialSpriteImageUrl(filename: string, imageType?: string | null): string {
  if (!filename) return '';
  const sub1 = filename.slice(0, 2);
  const sub2 = filename.slice(2, 4);
  const ext = imageType || 'png';
  return `https://playentry.org/uploads/${sub1}/${sub2}/image/${filename}.${ext}`;
}

/** Build official Entry thumbnail image URL (always PNG for fast rendering) */
export function getOfficialSpriteThumbUrl(filename: string): string {
  if (!filename) return '';
  const sub1 = filename.slice(0, 2);
  const sub2 = filename.slice(2, 4);
  return `https://playentry.org/uploads/${sub1}/${sub2}/thumb/${filename}.png`;
}

/**
 * Load the entire official sprite catalog (2,146 items).
 * Leverages Browser CacheStorage (window.caches) when available for 0ms subsequent loads.
 */
export async function loadOfficialSpriteCatalog(): Promise<EntryOfficialSprite[]> {
  if (officialSpritesCache && officialSpritesCache.length > 0) {
    return officialSpritesCache;
  }
  if (loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    try {
      const cacheName = 'vibentry-official-sprites-v1';
      const basePath = typeof window !== 'undefined'
        ? (window.location.pathname.endsWith('/')
            ? window.location.pathname
            : window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/') + 1))
        : '/';
      const catalogUrl = `${basePath}assets/entry_official_sprites.json`;

      // 1. Try Browser CacheStorage first
      if (typeof window !== 'undefined' && 'caches' in window) {
        try {
          const cache = await window.caches.open(cacheName);
          const cachedResponse = await cache.match(catalogUrl);
          if (cachedResponse) {
            const data = (await cachedResponse.json()) as EntryOfficialSprite[];
            if (Array.isArray(data) && data.length > 0) {
              officialSpritesCache = data;
              return data;
            }
          }
        } catch {
          // fallback to fetch
        }
      }

      // 2. Fetch from public assets
      const res = await fetch(catalogUrl);
      if (!res.ok) {
        throw new Error(`Failed to load official sprites catalog: ${res.status}`);
      }

      // Clone response for CacheStorage before consuming body
      if (typeof window !== 'undefined' && 'caches' in window) {
        try {
          const cache = await window.caches.open(cacheName);
          await cache.put(catalogUrl, res.clone());
        } catch {
          // ignore cache put errors
        }
      }

      const data = (await res.json()) as EntryOfficialSprite[];
      officialSpritesCache = data;
      return data;
    } catch (err) {
      console.warn('[OfficialCatalog] Failed to load sprites catalog:', err);
      return [];
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

/**
 * Search official sprites by keyword and category
 */
export function searchOfficialCatalog(
  sprites: EntryOfficialSprite[],
  query: string,
  category: string = 'all'
): EntryOfficialSprite[] {
  const q = query.trim().toLowerCase().normalize('NFC');
  const isAllCategory = category === 'all';

  return sprites.filter((s) => {
    // Category match
    if (!isAllCategory) {
      const main = s.category?.main;
      if (category === 'animal') {
        if (main !== 'animal' && main !== 'animal_land') return false;
      } else if (main !== category) {
        return false;
      }
    }

    if (!q) return true;

    // Name match
    if (s.name.toLowerCase().normalize('NFC').includes(q)) return true;

    // Sub-category match
    if (s.category?.sub && s.category.sub.toLowerCase().normalize('NFC').includes(q)) return true;

    // Pictures costume names match
    if (s.pictures.some((p) => p.name.toLowerCase().normalize('NFC').includes(q))) return true;

    return false;
  });
}

/**
 * Convert an official Entry sprite into EntryPicture[] with full multi-frame costumes
 */
export function convertOfficialSpriteToPictures(
  sprite: EntryOfficialSprite,
  objectId: string
): EntryPicture[] {
  if (!sprite.pictures || sprite.pictures.length === 0) {
    return [
      {
        id: `${objectId}_p1`,
        name: sprite.name,
        fileurl: './entryjs/images/media/entrybot.png',
        thumbUrl: './entryjs/images/media/entrybot.png',
        imageType: 'png',
        dimension: { width: 150, height: 150 },
      },
    ];
  }

  return sprite.pictures.map((p, idx) => {
    const rawType = (p.imageType || 'png').toLowerCase();
    const imageType: 'png' | 'svg' = rawType === 'svg' ? 'svg' : 'png';
    const fileurl = getOfficialSpriteImageUrl(p.filename, imageType);
    const thumbUrl = getOfficialSpriteThumbUrl(p.filename);

    return {
      id: `${objectId}_p${idx + 1}`,
      name: p.name || `${sprite.name}_${idx + 1}`,
      filename: p.filename,
      fileurl,
      thumbUrl,
      imageType,
      dimension: p.dimension && p.dimension.width > 0 && p.dimension.height > 0
        ? { width: p.dimension.width, height: p.dimension.height }
        : { width: 150, height: 150 },
    };
  });
}

/** Role / synonym / legacy template alias map -> canonical official Entry sprite keywords */
const OFFICIAL_SPRITE_SYNONYMS: Record<string, string[]> = {
  장애물: ['바위', '돌멩이', '선인장', '폭탄'],
  몬스터: ['몬스터', '해골', '유령', '악마'],
  적: ['몬스터', '해골', '유령', '외계인'],
  아이템: ['별', '동전', '보석', '사과'],
  코인: ['동전', '금화'],
  플레이어: ['엔트리봇', '걷는 엔트리봇'],
  주인공: ['엔트리봇', '걷는 엔트리봇'],
  로켓: ['로켓', '우주선'],
  총알: ['미사일', '레이저', '공'],
  배경: ['들판', '우주', '바다'],
  dog: ['강아지', '개'],
  cat: ['고양이'],
  obstacle: ['바위', '돌멩이'],
  star: ['별'],
  coin: ['동전'],
  monster: ['몬스터', '해골'],
  rocket: ['로켓', '우주선'],
  ball: ['축구공', '농구공', '야구공', '공'],
  car: ['자동차', '경찰차'],
  alien: ['외계인', '우주인'],
};

/**
 * Synchronous lookup in already-cached catalog for AI code generator or name resolver.
 * Uses multi-tier exact, prefix-stripped, token-overlap, and synonym matching across all 2,146 official sprites.
 */
export function findOfficialSpriteByName(name: string): EntryOfficialSprite | null {
  if (!name || !officialSpritesCache || officialSpritesCache.length === 0) return null;
  const cleanName = name.trim().toLowerCase().normalize('NFC');

  const stripDecorators = (raw: string) =>
    raw
      .replace(/^\[묶음\]\s*/, '')
      .replace(/^\([0-9]+\)\s*/, '')
      .replace(/\([0-9]+\)$/, '')
      .trim()
      .toLowerCase()
      .normalize('NFC');

  // 1. Exact match
  const exact = officialSpritesCache.find((s) => s.name.toLowerCase().normalize('NFC') === cleanName);
  if (exact) return exact;

  // 2. Stripped decorator match (e.g. "[묶음] 기린" -> "기린", "(1)엔트리봇" -> "엔트리봇", "강아지(1)" -> "강아지")
  const strippedMatch = officialSpritesCache.find((s) => stripDecorators(s.name) === cleanName);
  if (strippedMatch) return strippedMatch;

  // 3. Synonym / role expansion
  const candidateQueries: string[] = [cleanName];
  for (const [alias, targets] of Object.entries(OFFICIAL_SPRITE_SYNONYMS)) {
    if (cleanName === alias || cleanName.includes(alias)) {
      candidateQueries.push(...targets.map((t) => t.toLowerCase().normalize('NFC')));
    }
  }
  const tokens = extractKeywordsFromPrompt(cleanName);
  for (const tk of tokens) {
    if (!candidateQueries.includes(tk)) candidateQueries.push(tk);
    if (OFFICIAL_SPRITE_SYNONYMS[tk]) {
      candidateQueries.push(...OFFICIAL_SPRITE_SYNONYMS[tk].map((t) => t.toLowerCase().normalize('NFC')));
    }
  }

  // 4. Score all 2,146 official sprites against candidate queries
  let bestSprite: EntryOfficialSprite | null = null;
  let bestScore = 0;

  for (const s of officialSpritesCache) {
    const sRaw = s.name.toLowerCase().normalize('NFC');
    const sClean = stripDecorators(s.name);
    let score = 0;

    for (let i = 0; i < candidateQueries.length; i++) {
      const q = candidateQueries[i];
      const weight = i === 0 ? 1.5 : 1.0;
      if (sClean === q) {
        score = Math.max(score, 100 * weight);
      } else if (sClean.startsWith(q) || q.startsWith(sClean)) {
        score = Math.max(score, 70 * weight);
      } else if (sRaw.includes(q) || (sClean.length >= 2 && q.includes(sClean))) {
        score = Math.max(score, 45 * weight);
      }
    }

    // Prefer sprites with multiple frames when scores are tied
    if (score > 0 && s.pictures && s.pictures.length > 1) {
      score += Math.min(s.pictures.length, 5);
    }

    if (score > bestScore) {
      bestScore = score;
      bestSprite = s;
    }
  }

  return bestSprite || officialSpritesCache[0] || null;
}

/**
 * Synchronous lookup by sprite ID in already-cached catalog
 */
export function findOfficialSpriteById(id: string): EntryOfficialSprite | null {
  if (!id || !officialSpritesCache || officialSpritesCache.length === 0) return null;
  return officialSpritesCache.find((s) => s.id === id) || null;
}

/**
 * Extract keywords from user prompt by normalizing NFC, splitting by punctuation/spaces,
 * and filtering out short stopwords.
 */
export function extractKeywordsFromPrompt(prompt: string): string[] {
  if (!prompt) return [];
  const normalized = prompt.toLowerCase().normalize('NFC');
  const rawTokens = normalized.split(/[^a-z0-9가-힣]+/i).filter(Boolean);

  const keywords: string[] = [];
  for (const token of rawTokens) {
    if (STOPWORDS.has(token)) continue;
    if (token.length >= 2 || MEANINGFUL_SINGLE_CHAR_NOUNS.has(token)) {
      keywords.push(token);
    }
  }
  return Array.from(new Set(keywords));
}

/**
 * Find relevant official Entry sprites based on a user prompt.
 * Scores matches based on exact name match, substring name match, and category/picture match.
 * If fewer than 10 matches are found, appends sample popular sprites from different categories.
 */
export async function findRelevantOfficialSpritesForPrompt(
  userPrompt: string,
  limit = 35
): Promise<OfficialEntrySprite[]> {
  let catalog = officialSpritesCache;
  if (!catalog || catalog.length === 0) {
    catalog = await loadOfficialSpriteCatalog();
  }
  if (!catalog || catalog.length === 0) {
    return [];
  }

  const normalizedPrompt = (userPrompt || '').toLowerCase().normalize('NFC').trim();
  const keywords = extractKeywordsFromPrompt(normalizedPrompt);

  const scored: Array<{ sprite: EntryOfficialSprite; score: number }> = [];

  for (const sprite of catalog) {
    const rawName = sprite.name.toLowerCase().normalize('NFC');
    const cleanName = rawName.replace(/^\[묶음\]\s*/, '').replace(/^\([0-9]+\)\s*/, '').trim();
    const catMain = (sprite.category?.main || '').toLowerCase();
    const catSub = (sprite.category?.sub || '').toLowerCase();
    const picNames = (sprite.pictures || []).map((p) => (p.name || '').toLowerCase().normalize('NFC'));

    let score = 0;

    // Direct prompt substring match (handles Korean attached particles like "사과를", "우주선이")
    if (cleanName.length >= 2 && normalizedPrompt.includes(cleanName)) {
      score += 70;
      if (normalizedPrompt === cleanName) {
        score += 50;
      }
    }

    for (const kw of keywords) {
      if (cleanName === kw) {
        score += 100;
      } else if (cleanName.startsWith(kw) || kw.startsWith(cleanName)) {
        score += 50;
      } else if (cleanName.includes(kw)) {
        score += 35;
      } else if (kw.includes(cleanName) && cleanName.length >= 2) {
        score += 25;
      }

      // Category match
      if (catMain && (catMain === kw || catMain.includes(kw))) {
        score += 20;
      }
      if (catSub && (catSub === kw || catSub.includes(kw))) {
        score += 25;
      }

      // Pictures costume name match
      if (picNames.some((p) => p === kw)) {
        score += 30;
      } else if (picNames.some((p) => p.includes(kw))) {
        score += 15;
      }
    }

    if (score > 0) {
      scored.push({ sprite, score });
    }
  }

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);
  const matched = scored.map((s) => s.sprite);

  const result: EntryOfficialSprite[] = [...matched];
  const seenIds = new Set<string>(result.map((s) => s.id));

  // If fewer than 10 matches, append sample popular sprites from different categories
  if (result.length < 10) {
    for (const popName of POPULAR_SAMPLE_SPRITE_NAMES) {
      const found = catalog.find((s) =>
        s.name.toLowerCase().normalize('NFC').includes(popName.toLowerCase().normalize('NFC'))
      );
      if (found && !seenIds.has(found.id)) {
        result.push(found);
        seenIds.add(found.id);
        if (result.length >= 10) break;
      }
    }

    // If still fewer than 10, pick representative sprites from different categories
    if (result.length < 10) {
      const categories = ['entrybot_friends', 'animal', 'background', 'vehicles', 'food', 'fantasy', 'stuff'];
      for (const cat of categories) {
        const found = catalog.find((s) => s.category?.main === cat && !seenIds.has(s.id));
        if (found) {
          result.push(found);
          seenIds.add(found.id);
          if (result.length >= 10) break;
        }
      }
    }

    // Fallback to any remaining sprites until at least 10 or catalog runs out
    if (result.length < 10) {
      for (const s of catalog) {
        if (!seenIds.has(s.id)) {
          result.push(s);
          seenIds.add(s.id);
          if (result.length >= 10) break;
        }
      }
    }
  }

  return result.slice(0, limit);
}

/**
 * Helper to retrieve official sprite pictures and metadata for replacing an object's sprite
 */
export async function replaceObjectSpriteInCatalog(
  officialSpriteId: string,
  objectId: string
): Promise<{ sprite: EntryOfficialSprite; pictures: EntryPicture[] } | null> {
  let catalog = officialSpritesCache;
  if (!catalog || catalog.length === 0) {
    catalog = await loadOfficialSpriteCatalog();
  }
  const sprite = catalog.find((s) => s.id === officialSpriteId) || null;
  if (!sprite) return null;

  const pictures = convertOfficialSpriteToPictures(sprite, objectId);
  return { sprite, pictures };
}
