/**
 * .ent Project File Manager
 * Handles tar.gz packaging and unpackaging of Entry projects in pure browser memory.
 */
import * as fflate from 'fflate';
import type { EntryProject } from '../types/entry';
import { syncEngine } from './syncEngine';

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Custom in-browser TAR parser (POSIX ustar)
 */
export function readTar(buffer: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  const decoder = new TextDecoder('utf-8');

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);

    // Check for empty block (end of archive)
    let isZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        isZero = false;
        break;
      }
    }
    if (isZero) break;

    // Parse filename (first 100 bytes)
    let nameEnd = 0;
    while (nameEnd < 100 && header[nameEnd] !== 0) nameEnd++;
    const name = decoder.decode(header.subarray(0, nameEnd)).trim();

    // Parse size (bytes 124..135, octal string)
    let sizeEnd = 124;
    while (sizeEnd < 136 && header[sizeEnd] !== 0 && header[sizeEnd] !== 32) sizeEnd++;
    const sizeStr = decoder.decode(header.subarray(124, sizeEnd)).trim();
    const size = parseInt(sizeStr, 8) || 0;

    // Typeflag (byte 156)
    const typeFlag = String.fromCharCode(header[156]);

    offset += 512;

    if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
      if (offset + size <= buffer.length) {
        const fileData = buffer.slice(offset, offset + size);
        entries.push({ name, data: fileData });
      }
    }

    // Skip to next 512-byte boundary
    const padding = (512 - (size % 512)) % 512;
    offset += size + padding;
  }

  return entries;
}

/**
 * Custom in-browser TAR creator (POSIX ustar)
 */
export function createTar(entries: TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const header = new Uint8Array(512);
    const nameBytes = encoder.encode(entry.name);
    header.set(nameBytes.subarray(0, 99), 0);

    // Mode: 0000644
    header.set(encoder.encode('0000644\0'), 100);
    // UID: 0000000
    header.set(encoder.encode('0000000\0'), 108);
    // GID: 0000000
    header.set(encoder.encode('0000000\0'), 116);

    // Size in octal (11 digits + null)
    const sizeOctal = entry.data.length.toString(8).padStart(11, '0') + '\0';
    header.set(encoder.encode(sizeOctal), 124);

    // Mtime (current timestamp in octal)
    const mtime = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0';
    header.set(encoder.encode(mtime), 136);

    // Typeflag: normal file ('0')
    header[156] = 48; // ASCII '0'

    // Magic: "ustar\0"
    header.set(encoder.encode('ustar\0'), 257);
    header.set(encoder.encode('00'), 263);

    // Checksum calculation (initial 8 spaces at 148..155)
    for (let i = 148; i < 156; i++) header[i] = 32;
    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i];
    }
    const checksumOctal = checksum.toString(8).padStart(6, '0') + '\0 ';
    header.set(encoder.encode(checksumOctal), 148);

    chunks.push(header);
    chunks.push(entry.data);

    // Padding to 512 boundary
    const padding = (512 - (entry.data.length % 512)) % 512;
    if (padding > 0) {
      chunks.push(new Uint8Array(padding));
    }
  }

  // End of archive: 1024 zero bytes
  chunks.push(new Uint8Array(1024));

  // Concat all chunks
  const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}

/**
 * Import a .ent file from ArrayBuffer
 */
export async function importEntFile(fileBuffer: ArrayBuffer): Promise<{
  project: EntryProject;
  assetsCount: number;
}> {
  let tarData: Uint8Array;
  const rawBytes = new Uint8Array(fileBuffer);

  // Check gzip magic bytes (0x1f, 0x8b)
  if (rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
    try {
      tarData = fflate.gunzipSync(rawBytes);
    } catch (e) {
      throw new Error(`Gzip 압축 해제 실패: ${e}`);
    }
  } else {
    // Already uncompressed TAR
    tarData = rawBytes;
  }

  const entries = readTar(tarData);
  if (entries.length === 0) {
    throw new Error('유효한 .ent 아카이브 파일이 아닙니다.');
  }

  // Find project.json or temp/project.json
  const projectEntry = entries.find(
    (e) => e.name === 'temp/project.json' || e.name === 'project.json' || e.name.endsWith('project.json')
  );

  if (!projectEntry) {
    throw new Error('프로젝트 정의 파일(project.json)을 찾을 수 없습니다.');
  }

  const jsonStr = new TextDecoder('utf-8').decode(projectEntry.data);
  let project: EntryProject;
  try {
    project = JSON.parse(jsonStr);
  } catch (e) {
    throw new Error(`project.json 파싱 실패: ${e}`);
  }

  // Build asset map for images and sounds
  const assetMap = new Map<string, string>();
  for (const entry of entries) {
    if (entry === projectEntry) continue;
    const baseName = entry.name.split('/').pop() || entry.name;
    const mime = getMimeType(baseName);
    const blob = new Blob([entry.data as BlobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    assetMap.set(baseName, url);
    assetMap.set(entry.name, url);
  }

  // Re-link pictures & sounds in project AST
  if (project.objects && assetMap.size > 0) {
    for (const obj of project.objects) {
      if (obj.sprite?.pictures) {
        for (const pic of obj.sprite.pictures) {
          const picName = pic.filename || pic.fileurl?.split('/').pop() || `${pic.id}.${pic.imageType || 'png'}`;
          if (assetMap.has(picName)) {
            const mappedUrl = assetMap.get(picName)!;
            pic.fileurl = mappedUrl;
            pic.thumbUrl = mappedUrl;
          }
        }
      }
      if (obj.sprite?.sounds) {
        for (const sound of obj.sprite.sounds) {
          const soundName = sound.filename || sound.fileurl?.split('/').pop() || `${sound.id}${sound.ext || '.mp3'}`;
          if (assetMap.has(soundName)) {
            sound.fileurl = assetMap.get(soundName)!;
          }
        }
      }
    }
  }

  // Load into Entry engine via syncEngine
  syncEngine.applyFullProject(project);

  return {
    project,
    assetsCount: assetMap.size,
  };
}

/**
 * Export current project to an .ent file (tar.gz) and trigger browser download
 */
export async function exportEntFile(projectName = 'vibentry_project'): Promise<Blob> {
  const entry = (window as any).Entry;
  if (!entry || !entry.exportProject) {
    throw new Error('Entry 엔진이 준비되지 않았습니다.');
  }

  const projectData = entry.exportProject();
  if (!projectData) {
    throw new Error('내보낼 프로젝트 데이터가 없습니다.');
  }

  const jsonStr = JSON.stringify(projectData, null, 2);
  const encoder = new TextEncoder();
  const projectBytes = encoder.encode(jsonStr);

  const tarEntries: TarEntry[] = [
    {
      name: 'temp/project.json',
      data: projectBytes,
    },
  ];

  // Create tar
  const tarBuffer = createTar(tarEntries);

  // Compress with gzip
  const gzBuffer = fflate.gzipSync(tarBuffer, { level: 6 });

  const blob = new Blob([gzBuffer], { type: 'application/octet-stream' });

  // Download
  const filename = `${projectName.replace(/[^a-zA-Z0-9_\uAC00-\uD7A3]/g, '_')}.ent`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(link.href);

  return blob;
}

function getMimeType(filename: string): string {
  if (filename.endsWith('.svg')) return 'image/svg+xml';
  if (filename.endsWith('.png')) return 'image/png';
  if (filename.endsWith('.jpg') || filename.endsWith('.jpeg')) return 'image/jpeg';
  if (filename.endsWith('.mp3')) return 'audio/mpeg';
  if (filename.endsWith('.wav')) return 'audio/wav';
  if (filename.endsWith('.ogg')) return 'audio/ogg';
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
