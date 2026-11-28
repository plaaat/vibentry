/**
 * .ent Project File Manager
 * Handles POSIX ustar / PAX / GNU LongLink TAR.GZ packaging and unpackaging
 * of Entry projects in pure browser/Electron memory, including custom & official
 * sprite pictures, thumbnails, and sounds.
 */
import * as fflate from 'fflate';
import { useEntryStore } from '../store/useEntryStore';
import type { EntryPicture, EntryProject, EntrySound } from '../types/entry';
import { syncEngine } from './syncEngine';

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

interface IndexedAsset {
  url: string;
  path: string;
  baseName: string;
  stem: string;
  ext: string;
  kind: 'image' | 'thumb' | 'sound';
}

interface StoredBinaryAsset {
  bytes: Uint8Array;
  ext: string;
  kind: 'image' | 'thumb' | 'sound';
  stem: string;
  mime: string;
}

interface DesktopFileBridge {
  saveEntFile?: (
    bytes: Uint8Array,
    defaultFilename: string
  ) => Promise<{ saved: boolean; canceled: boolean; filePath?: string }>;
}

const activeImportedUrls = new Set<string>();
const importedAssetByUrl = new Map<string, StoredBinaryAsset>();

const IMAGE_EXTENSIONS = new Set(['png', 'svg', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const SOUND_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac']);

function getDesktopBridge(): DesktopFileBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { vibentryDesktop?: DesktopFileBridge }).vibentryDesktop;
}

function decodeNullTerminated(slice: Uint8Array, decoder: TextDecoder): string {
  let end = 0;
  while (end < slice.length && slice[end] !== 0) {
    end++;
  }
  return decoder.decode(slice.subarray(0, end));
}

function parseTarSize(field: Uint8Array, decoder: TextDecoder): number {
  if (field.length > 0 && (field[0] & 0x80) !== 0) {
    // GNU base-256 unsigned binary size
    let value = field[0] & 0x7f;
    for (let i = 1; i < field.length; i++) {
      value = value * 256 + field[i];
    }
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }
  const sizeStr = decodeNullTerminated(field, decoder).trim();
  if (!sizeStr) return 0;
  const parsed = parseInt(sizeStr, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parsePaxRecords(data: Uint8Array): Record<string, string> {
  const records: Record<string, string> = {};
  const decoder = new TextDecoder('utf-8');
  let pos = 0;

  while (pos < data.length) {
    const spaceIdx = data.indexOf(32, pos); // ASCII ' '
    if (spaceIdx === -1) break;
    const lenStr = decoder.decode(data.subarray(pos, spaceIdx)).trim();
    const recordLen = parseInt(lenStr, 10);
    if (!Number.isFinite(recordLen) || recordLen <= 0 || pos + recordLen > data.length) {
      break;
    }
    const line = decoder.decode(data.subarray(spaceIdx + 1, pos + recordLen)).replace(/\r?\n$/, '');
    const eqIdx = line.indexOf('=');
    if (eqIdx !== -1) {
      records[line.slice(0, eqIdx)] = line.slice(eqIdx + 1);
    }
    pos += recordLen;
  }

  return records;
}

function buildTarHeader(
  nameBytes: Uint8Array,
  prefixBytes: Uint8Array,
  size: number,
  typeFlagChar = '0'
): Uint8Array {
  const encoder = new TextEncoder();
  const header = new Uint8Array(512);

  header.set(nameBytes.subarray(0, 100), 0);

  // Mode: 0000644
  header.set(encoder.encode('0000644\0'), 100);
  // UID: 0000000
  header.set(encoder.encode('0000000\0'), 108);
  // GID: 0000000
  header.set(encoder.encode('0000000\0'), 116);

  // Size in octal (11 digits + null), or base-256 for huge files
  if (size <= 0o77777777777) {
    const sizeOctal = size.toString(8).padStart(11, '0') + '\0';
    header.set(encoder.encode(sizeOctal), 124);
  } else {
    header[124] = 0x80;
    let remaining = size;
    for (let i = 135; i >= 125; i--) {
      header[i] = remaining & 0xff;
      remaining = Math.floor(remaining / 256);
    }
  }

  // Mtime
  const mtime = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0';
  header.set(encoder.encode(mtime), 136);

  // Typeflag
  header[156] = typeFlagChar.charCodeAt(0);

  // POSIX ustar magic & version
  header.set(encoder.encode('ustar\0'), 257);
  header.set(encoder.encode('00'), 263);

  // POSIX ustar prefix (bytes 345..499)
  if (prefixBytes.length > 0) {
    header.set(prefixBytes.subarray(0, 155), 345);
  }

  // Checksum calculation (initial 8 spaces at 148..155)
  for (let i = 148; i < 156; i++) header[i] = 32;
  let checksum = 0;
  for (let i = 0; i < 512; i++) {
    checksum += header[i];
  }
  const checksumOctal = checksum.toString(8).padStart(6, '0') + '\0 ';
  header.set(encoder.encode(checksumOctal), 148);

  return header;
}

function splitUstarPath(
  cleanName: string,
  encoder: TextEncoder
): { nameBytes: Uint8Array; prefixBytes: Uint8Array } | null {
  const fullBytes = encoder.encode(cleanName);
  if (fullBytes.length <= 100) {
    return { nameBytes: fullBytes, prefixBytes: new Uint8Array(0) };
  }

  // Try splitting on a '/' boundary for POSIX ustar (prefix <= 155, name <= 100)
  for (let idx = cleanName.indexOf('/'); idx !== -1; idx = cleanName.indexOf('/', idx + 1)) {
    const prefix = cleanName.slice(0, idx);
    const name = cleanName.slice(idx + 1);
    if (!prefix || !name) continue;
    const prefixBytes = encoder.encode(prefix);
    const nameBytes = encoder.encode(name);
    if (prefixBytes.length <= 155 && nameBytes.length <= 100) {
      return { nameBytes, prefixBytes };
    }
  }

  return null;
}

/**
 * Custom in-browser TAR parser supporting POSIX ustar prefix, PAX headers ('x'/'g'),
 * GNU LongLink ('L'), and GNU base-256 sizes.
 */
export function readTar(buffer: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  const decoder = new TextDecoder('utf-8');

  let globalPax: Record<string, string> = {};
  let nextPax: Record<string, string> = {};
  let nextGnuLongName: string | null = null;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);

    // End of archive (512 zero bytes)
    let isZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        isZero = false;
        break;
      }
    }
    if (isZero) break;

    const rawName = decodeNullTerminated(header.subarray(0, 100), decoder).trim();
    const headerSize = parseTarSize(header.subarray(124, 136), decoder);
    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? '\0' : String.fromCharCode(typeByte);
    const magic = decodeNullTerminated(header.subarray(257, 263), decoder);
    const ustarPrefix = magic.startsWith('ustar')
      ? decodeNullTerminated(header.subarray(345, 500), decoder).trim()
      : '';

    offset += 512;

    if (typeFlag === 'g') {
      const payload = buffer.subarray(offset, Math.min(buffer.length, offset + headerSize));
      globalPax = { ...globalPax, ...parsePaxRecords(payload) };
      const padding = (512 - (headerSize % 512)) % 512;
      offset += headerSize + padding;
      continue;
    }

    if (typeFlag === 'x' || typeFlag === 'X') {
      const payload = buffer.subarray(offset, Math.min(buffer.length, offset + headerSize));
      nextPax = { ...nextPax, ...parsePaxRecords(payload) };
      const padding = (512 - (headerSize % 512)) % 512;
      offset += headerSize + padding;
      continue;
    }

    if (typeFlag === 'L') {
      const payload = buffer.subarray(offset, Math.min(buffer.length, offset + headerSize));
      nextGnuLongName = decodeNullTerminated(payload, decoder).trim();
      const padding = (512 - (headerSize % 512)) % 512;
      offset += headerSize + padding;
      continue;
    }

    if (typeFlag === 'K') {
      const padding = (512 - (headerSize % 512)) % 512;
      offset += headerSize + padding;
      continue;
    }

    const paxSizeRaw = nextPax.size ?? globalPax.size;
    const effectiveSize =
      paxSizeRaw !== undefined ? parseInt(paxSizeRaw, 10) || headerSize : headerSize;

    const combinedUstarName = ustarPrefix && rawName ? `${ustarPrefix}/${rawName}` : ustarPrefix || rawName;
    const resolvedName = nextPax.path ?? nextGnuLongName ?? globalPax.path ?? combinedUstarName;

    // Consume per-file extended metadata for non-header entries
    nextPax = {};
    nextGnuLongName = null;

    if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
      if (offset + effectiveSize <= buffer.length) {
        const fileData = buffer.slice(offset, offset + effectiveSize);
        entries.push({ name: resolvedName, data: fileData });
      }
    }

    const padding = (512 - (effectiveSize % 512)) % 512;
    offset += effectiveSize + padding;
  }

  return entries;
}

/**
 * Custom in-browser TAR creator supporting POSIX ustar prefix splitting and GNU LongLink fallback.
 */
export function createTar(entries: TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const split = splitUstarPath(cleanName, encoder);

    if (split) {
      chunks.push(buildTarHeader(split.nameBytes, split.prefixBytes, entry.data.length, '0'));
    } else {
      // Emit GNU LongLink ('L') header for arbitrarily long filenames (>255 bytes or unsplit segments)
      const longNameBytes = encoder.encode(`${cleanName}\0`);
      chunks.push(buildTarHeader(encoder.encode('././@LongLink'), new Uint8Array(0), longNameBytes.length, 'L'));
      chunks.push(longNameBytes);
      const longPad = (512 - (longNameBytes.length % 512)) % 512;
      if (longPad > 0) chunks.push(new Uint8Array(longPad));

      const truncatedBytes = encoder.encode(cleanName).subarray(0, 99);
      chunks.push(buildTarHeader(truncatedBytes, new Uint8Array(0), entry.data.length, '0'));
    }

    chunks.push(entry.data);

    const padding = (512 - (entry.data.length % 512)) % 512;
    if (padding > 0) {
      chunks.push(new Uint8Array(padding));
    }
  }

  // End of archive: 1024 zero bytes
  chunks.push(new Uint8Array(1024));

  const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}

function normalizeArchivePath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function extractExtWithoutDot(filename: string): string {
  const base = filename.split('/').pop() || filename;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx + 1).toLowerCase();
}

function extractStem(filename: string): string {
  const base = filename.split('/').pop() || filename;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return base;
  return base.slice(0, dotIdx);
}

function classifyTarAssetKind(normPath: string, ext: string): 'image' | 'thumb' | 'sound' | 'other' {
  const lower = normPath.toLowerCase();
  if (lower.includes('/thumb/') || lower.startsWith('thumb/')) {
    return 'thumb';
  }
  if (lower.includes('/sound/') || lower.startsWith('sound/') || SOUND_EXTENSIONS.has(ext)) {
    return 'sound';
  }
  if (lower.includes('/image/') || lower.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
    return 'image';
  }
  return 'other';
}

function indexAssetIntoBucket(bucket: Map<string, IndexedAsset>, asset: IndexedAsset): void {
  const lowerPath = asset.path.toLowerCase();
  const lowerBase = asset.baseName.toLowerCase();
  const lowerStem = asset.stem.toLowerCase();

  if (!bucket.has(lowerPath)) bucket.set(lowerPath, asset);
  if (!bucket.has(lowerBase)) bucket.set(lowerBase, asset);
  if (lowerStem && !bucket.has(lowerStem)) bucket.set(lowerStem, asset);

  // Also index without leading "temp/" or "uploads/" prefix for flexible path matching
  const withoutTemp = lowerPath.replace(/^temp\//, '');
  if (!bucket.has(withoutTemp)) bucket.set(withoutTemp, asset);
}

function resolveFromBucket(
  bucket: Map<string, IndexedAsset>,
  candidates: string[]
): IndexedAsset | null {
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const lower = normalizeArchivePath(trimmed).toLowerCase();
    if (bucket.has(lower)) return bucket.get(lower)!;

    const base = lower.split('/').pop() || lower;
    if (bucket.has(base)) return bucket.get(base)!;

    const stem = extractStem(base);
    if (stem && bucket.has(stem)) return bucket.get(stem)!;
  }
  return null;
}

function buildPictureCandidateKeys(pic: EntryPicture): string[] {
  const candidates: string[] = [];
  if (pic.fileurl) {
    const cleanUrl = pic.fileurl.split('?')[0].split('#')[0];
    candidates.push(cleanUrl);
    if (cleanUrl.startsWith('/uploads/')) {
      candidates.push(`temp${cleanUrl.slice('/uploads'.length)}`);
    }
    const base = cleanUrl.split('/').pop();
    if (base) candidates.push(base);
  }
  if (pic.thumbUrl) {
    const cleanThumb = pic.thumbUrl.split('?')[0].split('#')[0];
    candidates.push(cleanThumb);
    const base = cleanThumb.split('/').pop();
    if (base) candidates.push(base);
  }
  if (pic.filename) {
    const fn = pic.filename;
    const preferredExt = pic.imageType?.replace(/^\./, '').toLowerCase();
    if (preferredExt) {
      candidates.push(`${fn}.${preferredExt}`);
    }
    candidates.push(fn, `${fn}.png`, `${fn}.svg`, `${fn}.jpg`, `${fn}.jpeg`, `${fn}.gif`, `${fn}.webp`);
  }
  if (pic.id) {
    candidates.push(pic.id, `${pic.id}.${pic.imageType || 'png'}`, `${pic.id}.svg`);
  }
  return candidates;
}

function buildSoundCandidateKeys(sound: EntrySound): string[] {
  const candidates: string[] = [];
  if (sound.fileurl) {
    const cleanUrl = sound.fileurl.split('?')[0].split('#')[0];
    candidates.push(cleanUrl);
    const base = cleanUrl.split('/').pop();
    if (base) candidates.push(base);
  }
  if (sound.filename) {
    const fn = sound.filename;
    const preferredExt = sound.ext ? (sound.ext.startsWith('.') ? sound.ext : `.${sound.ext}`) : '';
    if (preferredExt) {
      candidates.push(`${fn}${preferredExt}`);
    }
    candidates.push(fn, `${fn}.mp3`, `${fn}.wav`, `${fn}.ogg`);
  }
  if (sound.id) {
    candidates.push(sound.id, `${sound.id}${sound.ext || '.mp3'}`, `${sound.id}.wav`, `${sound.id}.ogg`);
  }
  return candidates;
}

function isPlayEntryStemCandidate(filename?: string): boolean {
  if (!filename) return false;
  const trimmed = filename.trim();
  return trimmed.length >= 4 && !trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('.');
}

function relinkPicturesList(
  pictures: EntryPicture[] | undefined,
  imageBucket: Map<string, IndexedAsset>,
  thumbBucket: Map<string, IndexedAsset>,
  fallbackBucket: Map<string, IndexedAsset>
): void {
  if (!Array.isArray(pictures)) return;

  for (const pic of pictures) {
    const candidates = buildPictureCandidateKeys(pic);
    const resolvedImage =
      resolveFromBucket(imageBucket, candidates) ||
      resolveFromBucket(fallbackBucket, candidates) ||
      resolveFromBucket(thumbBucket, candidates);
    const resolvedThumb = resolveFromBucket(thumbBucket, candidates);

    if (resolvedImage) {
      pic.fileurl = resolvedImage.url;
      pic.thumbUrl = resolvedThumb ? resolvedThumb.url : resolvedImage.url;
      if (resolvedImage.ext === 'svg') {
        pic.imageType = 'svg';
      } else if (!pic.imageType && resolvedImage.ext) {
        pic.imageType = resolvedImage.ext;
      }
      continue;
    }

    // Fallback: rewrite legacy PlayEntry /lib/entry-js/... paths to local ./entryjs/...
    if (typeof pic.fileurl === 'string' && pic.fileurl.startsWith('/lib/entry-js/')) {
      pic.fileurl = `./entryjs/${pic.fileurl.slice('/lib/entry-js/'.length)}`;
    } else if (
      (!pic.fileurl || pic.fileurl.startsWith('/uploads/')) &&
      isPlayEntryStemCandidate(pic.filename)
    ) {
      const fn = pic.filename!;
      const ext = (pic.imageType || 'png').replace(/^\./, '');
      pic.fileurl = `https://playentry.org/uploads/${fn.slice(0, 2)}/${fn.slice(2, 4)}/image/${fn}.${ext}`;
      if (!pic.thumbUrl || pic.thumbUrl.startsWith('/uploads/')) {
        pic.thumbUrl = `https://playentry.org/uploads/${fn.slice(0, 2)}/${fn.slice(2, 4)}/thumb/${fn}.png`;
      }
    }

    if (typeof pic.thumbUrl === 'string' && pic.thumbUrl.startsWith('/lib/entry-js/')) {
      pic.thumbUrl = `./entryjs/${pic.thumbUrl.slice('/lib/entry-js/'.length)}`;
    }
  }
}

function relinkSoundsList(
  sounds: EntrySound[] | undefined,
  soundBucket: Map<string, IndexedAsset>
): void {
  if (!Array.isArray(sounds)) return;

  for (const sound of sounds) {
    const resolvedSound = resolveFromBucket(soundBucket, buildSoundCandidateKeys(sound));
    if (resolvedSound) {
      sound.fileurl = resolvedSound.url;
      if (!sound.ext && resolvedSound.ext) {
        sound.ext = `.${resolvedSound.ext}`;
      }
      continue;
    }

    if (typeof sound.fileurl === 'string' && sound.fileurl.startsWith('/lib/entry-js/')) {
      sound.fileurl = `./entryjs/${sound.fileurl.slice('/lib/entry-js/'.length)}`;
    } else if (
      (!sound.fileurl || sound.fileurl.startsWith('/uploads/')) &&
      isPlayEntryStemCandidate(sound.filename)
    ) {
      const fn = sound.filename!;
      const ext = sound.ext ? (sound.ext.startsWith('.') ? sound.ext : `.${sound.ext}`) : '.mp3';
      sound.fileurl = `https://playentry.org/uploads/${fn.slice(0, 2)}/${fn.slice(2, 4)}/sound/${fn}${ext}`;
    }
  }
}

/**
 * Import a .ent file from ArrayBuffer
 */
export async function importEntFile(
  fileBuffer: ArrayBuffer,
  options?: { fileName?: string }
): Promise<{
  project: EntryProject;
  assetsCount: number;
}> {
  let tarData: Uint8Array;
  const rawBytes = new Uint8Array(fileBuffer);

  // Check gzip magic bytes (0x1f, 0x8b)
  if (rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
    try {
      tarData = fflate.gunzipSync(rawBytes);
    } catch (e) {
      throw new Error(`Gzip 압축 해제 실패: ${e}`);
    }
  } else {
    tarData = rawBytes;
  }

  const entries = readTar(tarData);
  if (entries.length === 0) {
    throw new Error('유효한 .ent 아카이브 파일이 아닙니다.');
  }

  // Strictly locate temp/project.json or root project.json
  const projectEntry = entries.find((e) => {
    const norm = normalizeArchivePath(e.name);
    return norm === 'temp/project.json' || norm === 'project.json' || norm.endsWith('/project.json');
  });

  if (!projectEntry) {
    throw new Error('프로젝트 정의 파일(project.json)을 찾을 수 없습니다.');
  }

  const jsonStr = new TextDecoder('utf-8').decode(projectEntry.data);
  let project: EntryProject;
  try {
    project = JSON.parse(jsonStr) as EntryProject;
  } catch (e) {
    throw new Error(`project.json 파싱 실패: ${e}`);
  }

  const previousUrls = Array.from(activeImportedUrls);
  const newCreatedUrls: string[] = [];

  const imageBucket = new Map<string, IndexedAsset>();
  const thumbBucket = new Map<string, IndexedAsset>();
  const soundBucket = new Map<string, IndexedAsset>();
  const fallbackImageBucket = new Map<string, IndexedAsset>();
  let assetsCount = 0;

  try {
    for (const entry of entries) {
      if (entry === projectEntry) continue;
      const normPath = normalizeArchivePath(entry.name);
      if (!normPath) continue;

      const baseName = normPath.split('/').pop() || normPath;
      const ext = extractExtWithoutDot(baseName);
      const stem = extractStem(baseName);
      const kind = classifyTarAssetKind(normPath, ext);
      if (kind === 'other') continue;

      const mime = getMimeType(baseName);
      const blob = new Blob([entry.data as BlobPart], { type: mime });
      const url = URL.createObjectURL(blob);

      activeImportedUrls.add(url);
      newCreatedUrls.push(url);
      importedAssetByUrl.set(url, {
        bytes: entry.data,
        ext: ext || (kind === 'sound' ? 'mp3' : 'png'),
        kind,
        stem: stem || baseName,
        mime,
      });

      const indexed: IndexedAsset = {
        url,
        path: normPath,
        baseName,
        stem,
        ext,
        kind,
      };

      if (kind === 'image') {
        indexAssetIntoBucket(imageBucket, indexed);
      } else if (kind === 'thumb') {
        indexAssetIntoBucket(thumbBucket, indexed);
        indexAssetIntoBucket(fallbackImageBucket, indexed);
      } else {
        indexAssetIntoBucket(soundBucket, indexed);
      }
      assetsCount++;
    }

    if (Array.isArray(project.objects)) {
      for (const obj of project.objects) {
        relinkPicturesList(obj.sprite?.pictures, imageBucket, thumbBucket, fallbackImageBucket);
        const rawPictures = (obj as unknown as { pictures?: EntryPicture[] }).pictures;
        if (rawPictures && rawPictures !== obj.sprite?.pictures) {
          relinkPicturesList(rawPictures, imageBucket, thumbBucket, fallbackImageBucket);
        }

        // Ensure selectedPictureId always matches an existing picture when object is a sprite
        const pics = obj.sprite?.pictures;
        if (obj.objectType === 'sprite' && Array.isArray(pics) && pics.length > 0) {
          const hasSelected =
            obj.selectedPictureId && pics.some((p) => p.id === obj.selectedPictureId);
          if (!hasSelected) {
            obj.selectedPictureId = pics[0].id;
          }
        }

        relinkSoundsList(obj.sprite?.sounds, soundBucket);
        const rawSounds = (obj as unknown as { sounds?: EntrySound[] }).sounds;
        if (rawSounds && rawSounds !== obj.sprite?.sounds) {
          relinkSoundsList(rawSounds, soundBucket);
        }
      }
    }

    if (!project.name && options?.fileName) {
      project.name = options.fileName.replace(/\.ent$/i, '');
    }

    const loadRes = syncEngine.applyFullProject(project, { markClean: true });
    if (!loadRes.success) {
      throw new Error(loadRes.error || '엔트리 프로젝트 적용에 실패했습니다.');
    }

    // Revoke stale URLs from earlier imports after a safe delay
    if (previousUrls.length > 0) {
      const scheduleCleanup =
        typeof window !== 'undefined' ? window.setTimeout.bind(window) : setTimeout;
      scheduleCleanup(() => {
        for (const oldUrl of previousUrls) {
          activeImportedUrls.delete(oldUrl);
          importedAssetByUrl.delete(oldUrl);
          URL.revokeObjectURL(oldUrl);
        }
      }, 5000);
    }

    return {
      project,
      assetsCount,
    };
  } catch (err) {
    // Rollback newly allocated blob URLs if loading fails
    for (const u of newCreatedUrls) {
      activeImportedUrls.delete(u);
      importedAssetByUrl.delete(u);
      URL.revokeObjectURL(u);
    }
    throw err;
  }
}

function mimeToExt(mime: string, fallbackExt: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('ogg')) return 'ogg';
  return fallbackExt.replace(/^\./, '').toLowerCase() || 'png';
}

function sanitizeExportStem(candidate: string): string {
  const clean = candidate.replace(/[^a-zA-Z0-9_-]/g, '');
  if (clean.length >= 4) {
    return clean;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < candidate.length; i++) {
    hash ^= candidate.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  return `vb${suffix}${clean}`.padEnd(8, '0');
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(5, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const isBase64 = header.includes(';base64');
  const mime = header.split(';')[0] || 'application/octet-stream';

  if (isBase64) {
    const binaryStr = atob(body);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return { bytes, mime };
  }

  return {
    bytes: new TextEncoder().encode(decodeURIComponent(body)),
    mime,
  };
}

async function resolveBinaryAssetForExport(
  url: string,
  fallbackExt: string,
  fallbackStem: string,
  kind: 'image' | 'thumb' | 'sound'
): Promise<StoredBinaryAsset | null> {
  const cached = importedAssetByUrl.get(url);
  if (cached) {
    return cached;
  }

  if (url.startsWith('data:')) {
    const decoded = decodeDataUrl(url);
    if (!decoded) return null;
    return {
      bytes: decoded.bytes,
      mime: decoded.mime,
      ext: mimeToExt(decoded.mime, fallbackExt),
      kind,
      stem: sanitizeExportStem(fallbackStem),
    };
  }

  if (url.startsWith('blob:')) {
    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const mime = response.headers.get('content-type') || '';
      const buffer = await response.arrayBuffer();
      return {
        bytes: new Uint8Array(buffer),
        mime: mime || getMimeType(`file.${fallbackExt}`),
        ext: mime ? mimeToExt(mime, fallbackExt) : fallbackExt.replace(/^\./, ''),
        kind,
        stem: sanitizeExportStem(fallbackStem),
      };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Build gzipped .ent archive bytes from current Entry project (or explicit EntryProject snapshot),
 * automatically packing transient blob:/data: custom images, thumbnails, and sounds.
 */
export async function buildEntArchiveBytes(
  projectDataInput?: EntryProject,
  preferredName = 'vibentry_project'
): Promise<{
  bytes: Uint8Array;
  filename: string;
  projectName: string;
}> {
  let rawProject = projectDataInput;
  if (!rawProject) {
    const entry = (window as unknown as { Entry?: { exportProject?: () => EntryProject } }).Entry;
    if (!entry || !entry.exportProject) {
      throw new Error('Entry 엔진이 준비되지 않았습니다.');
    }
    rawProject = entry.exportProject();
  }

  if (!rawProject) {
    throw new Error('내보낼 프로젝트 데이터가 없습니다.');
  }

  const projectData = JSON.parse(JSON.stringify(rawProject)) as EntryProject;
  const tarEntries: TarEntry[] = [];
  const addedPaths = new Set<string>();

  const pushUniqueEntry = (tarPath: string, data: Uint8Array) => {
    if (addedPaths.has(tarPath)) return;
    addedPaths.add(tarPath);
    tarEntries.push({ name: tarPath, data });
  };

  if (Array.isArray(projectData.objects)) {
    for (const obj of projectData.objects) {
      const pics = obj.sprite?.pictures;
      if (Array.isArray(pics)) {
        for (let idx = 0; idx < pics.length; idx++) {
          const pic = pics[idx];
          const url = pic.fileurl;
          const thumbUrl = pic.thumbUrl;

          if (url && (url.startsWith('blob:') || url.startsWith('data:'))) {
            const rawStem = pic.filename || pic.id || `${obj.id}_${idx}`;
            const resolved = await resolveBinaryAssetForExport(
              url,
              pic.imageType || 'png',
              rawStem,
              'image'
            );
            if (resolved) {
              const stem = sanitizeExportStem(pic.filename || resolved.stem);
              const sub1 = stem.slice(0, 2);
              const sub2 = stem.slice(2, 4);
              const ext = resolved.ext || (pic.imageType || 'png').replace(/^\./, '');
              pushUniqueEntry(`temp/${sub1}/${sub2}/image/${stem}.${ext}`, resolved.bytes);

              pic.filename = stem;
              if (!pic.imageType) pic.imageType = ext;
              delete pic.fileurl;

              // Embed matching thumbnail (using dedicated thumb bytes if available)
              let thumbResolved: StoredBinaryAsset | null = null;
              if (thumbUrl && (thumbUrl.startsWith('blob:') || thumbUrl.startsWith('data:'))) {
                thumbResolved = await resolveBinaryAssetForExport(thumbUrl, 'png', stem, 'thumb');
              }
              if (thumbResolved) {
                const thumbExt = thumbResolved.ext || 'png';
                pushUniqueEntry(`temp/${sub1}/${sub2}/thumb/${stem}.${thumbExt}`, thumbResolved.bytes);
              } else {
                pushUniqueEntry(`temp/${sub1}/${sub2}/thumb/${stem}.${ext}`, resolved.bytes);
              }
              if (thumbUrl && (thumbUrl.startsWith('blob:') || thumbUrl.startsWith('data:'))) {
                delete pic.thumbUrl;
              }
            }
          } else if (thumbUrl && (thumbUrl.startsWith('blob:') || thumbUrl.startsWith('data:'))) {
            const stem = sanitizeExportStem(pic.filename || pic.id || `${obj.id}_${idx}`);
            const thumbResolved = await resolveBinaryAssetForExport(thumbUrl, 'png', stem, 'thumb');
            if (thumbResolved) {
              const sub1 = stem.slice(0, 2);
              const sub2 = stem.slice(2, 4);
              pushUniqueEntry(
                `temp/${sub1}/${sub2}/thumb/${stem}.${thumbResolved.ext || 'png'}`,
                thumbResolved.bytes
              );
              delete pic.thumbUrl;
            }
          }
        }
      }

      const sounds = obj.sprite?.sounds;
      if (Array.isArray(sounds)) {
        for (let idx = 0; idx < sounds.length; idx++) {
          const sound = sounds[idx];
          const url = sound.fileurl;
          if (url && (url.startsWith('blob:') || url.startsWith('data:'))) {
            const rawStem = sound.filename || sound.id || `${obj.id}_s${idx}`;
            const resolved = await resolveBinaryAssetForExport(
              url,
              sound.ext || '.mp3',
              rawStem,
              'sound'
            );
            if (resolved) {
              const stem = sanitizeExportStem(sound.filename || resolved.stem);
              const sub1 = stem.slice(0, 2);
              const sub2 = stem.slice(2, 4);
              const extNoDot = resolved.ext || (sound.ext || 'mp3').replace(/^\./, '');
              pushUniqueEntry(`temp/${sub1}/${sub2}/sound/${stem}.${extNoDot}`, resolved.bytes);
              sound.filename = stem;
              sound.ext = `.${extNoDot}`;
              delete sound.fileurl;
            }
          }
        }
      }
    }
  }

  const jsonStr = JSON.stringify(projectData, null, 2);
  const projectBytes = new TextEncoder().encode(jsonStr);
  const allEntries: TarEntry[] = [{ name: 'temp/project.json', data: projectBytes }, ...tarEntries];

  const tarBuffer = createTar(allEntries);
  const gzBuffer = fflate.gzipSync(tarBuffer, { level: 6 });

  const resolvedName = projectData.name || preferredName || 'vibentry_project';
  const safeBase = resolvedName.replace(/[^a-zA-Z0-9_\uAC00-\uD7A3]/g, '_') || 'vibentry_project';
  const filename = `${safeBase}.ent`;

  return {
    bytes: gzBuffer,
    filename,
    projectName: resolvedName,
  };
}

/**
 * Export current project to an .ent file (tar.gz) via Electron native save dialog
 * or browser download. Marks the store project clean only when saved completes.
 */
export async function exportEntFile(projectName = 'vibentry_project'): Promise<{
  blob: Blob;
  saved: boolean;
  canceled: boolean;
  filePath?: string;
}> {
  const { bytes, filename } = await buildEntArchiveBytes(undefined, projectName);
  const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });

  const desktopBridge = getDesktopBridge();
  if (desktopBridge?.saveEntFile) {
    const result = await desktopBridge.saveEntFile(bytes, filename);
    if (result.saved) {
      useEntryStore.getState().markProjectClean();
    }
    return {
      blob,
      saved: Boolean(result.saved),
      canceled: Boolean(result.canceled),
      filePath: result.filePath,
    };
  }

  // Web browser download fallback
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

  useEntryStore.getState().markProjectClean();
  return {
    blob,
    saved: true,
    canceled: false,
  };
}

function getMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  return 'application/octet-stream';
}

/**
 * Preset Starter Projects
 */
export const PRESET_PROJECTS = {
  default_bot: {
    title: '엔트리봇 기본 걷기',
    description: '시작하기를 클릭하면 엔트리봇이 앞으로 이동하는 기본 프로젝트',
  },
  jump_game: {
    title: '스페이스 점프 미니게임',
    description: '스페이스바를 눌러 점프하고 다가오는 장애물을 피하는 게임',
  },
  arrow_controls: {
    title: '방향키 자유 조작',
    description: '상/하/좌/우 방향키로 엔트리봇을 자유롭게 움직이는 프로젝트',
  },
};
