import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as fflate from 'fflate';
import { _electron as electron } from 'playwright';
import { createTar } from './src/lib/fileManager';

const require = createRequire(import.meta.url);

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 4;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))])
  );
}

function createSampleCustomEntBuffer(): Uint8Array {
  const fullPng = createSolidPng(16, 16, 250, 204, 21);
  const smallThumbPng = createSolidPng(8, 8, 234, 179, 8);
  const svgStr =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" fill="#22c55e"/></svg>';
  const svgBytes = new TextEncoder().encode(svgStr);
  const mp3Bytes = new TextEncoder().encode('ID3\x03\x00\x00\x00\x00\x00\x00');

  const project = {
    id: 'ent_custom_test',
    name: '클리커게임 테스트',
    scenes: [{ id: 'scene_start', name: '시작화면' }],
    objects: [
      {
        id: 'obj_btn',
        name: '시작 버튼1',
        objectType: 'sprite',
        scene: 'scene_start',
        rotateMethod: 'free',
        selectedPictureId: 'pic_btn_1',
        lock: false,
        active: true,
        entity: {
          x: 0,
          y: -60,
          regX: 8,
          regY: 8,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          direction: 90,
          width: 16,
          height: 16,
          visible: true,
        },
        script: [],
        sprite: {
          name: '시작 버튼1',
          category: { main: 'other' },
          pictures: [
            {
              id: 'pic_btn_1',
              name: '시작 버튼1',
              filename: 'a1b2c3d4e5f60001', // extensionless Entry format (NO fileurl, NO thumbUrl)
              imageType: 'png',
              dimension: { width: 16, height: 16 },
            },
          ],
          sounds: [
            {
              id: 'snd_btn_1',
              name: '클릭효과음',
              filename: 'e5f6000011112222', // extensionless Entry format
              ext: '.mp3',
              duration: 0.4,
            },
          ],
        },
      },
      {
        id: 'obj_grad',
        name: '그라데이션',
        objectType: 'sprite',
        scene: 'scene_start',
        rotateMethod: 'free',
        selectedPictureId: 'pic_grad_1',
        lock: false,
        active: true,
        entity: {
          x: 0,
          y: 0,
          regX: 16,
          regY: 16,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          direction: 90,
          width: 32,
          height: 32,
          visible: true,
        },
        script: [],
        sprite: {
          name: '그라데이션',
          category: { main: 'background' },
          pictures: [
            {
              id: 'pic_grad_1',
              name: '그라데이션',
              filename: 'c3d4e5f6a1b20002',
              imageType: 'svg',
              dimension: { width: 32, height: 32 },
            },
          ],
          sounds: [],
        },
      },
    ],
    variables: [],
    messages: [],
    functions: [],
    speed: 60,
  };

  // Put thumb AFTER image to prove /thumb/ does NOT overwrite full-res /image/
  const tarBuffer = createTar([
    { name: 'temp/project.json', data: new TextEncoder().encode(JSON.stringify(project, null, 2)) },
    { name: 'temp/a1/b2/image/a1b2c3d4e5f60001.png', data: fullPng },
    { name: 'temp/a1/b2/thumb/a1b2c3d4e5f60001.png', data: smallThumbPng },
    { name: 'temp/c3/d4/image/c3d4e5f6a1b20002.svg', data: svgBytes },
    { name: 'temp/e5/f6/sound/e5f6000011112222.mp3', data: mp3Bytes },
  ]);

  return fflate.gzipSync(tarBuffer, { level: 6 });
}

function findFirstFileWithExtension(dir: string, targetExt: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFirstFileWithExtension(full, targetExt);
      if (nested) return nested;
    } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === targetExt) {
      return full;
    }
  }
  return null;
}

function rawHttpRequest(options: {
  host: string;
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: options.host,
        port: options.port,
        path: options.path,
        method: options.method || 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function verifyStaticServer() {
  console.log('\n[1/3] Verifying compiled dist-electron/staticServer.js...');
  const { startStaticServer } = require('./dist-electron/staticServer.js') as {
    startStaticServer: (rootDir: string) => Promise<{
      host: string;
      port: number;
      url: string;
      close: () => Promise<void>;
    }>;
  };

  const distDir = path.resolve('dist');
  const handle = await startStaticServer(distDir);

  try {
    assert(handle.host === '127.0.0.1', `Expected host 127.0.0.1, got ${handle.host}`);
    assert(handle.port > 0, `Expected ephemeral port > 0, got ${handle.port}`);

    const mimeChecks: Array<{ reqPath: string; expectedMimePrefix: string }> = [
      { reqPath: '/', expectedMimePrefix: 'text/html' },
      { reqPath: '/assets/entry_official_sprites.json', expectedMimePrefix: 'application/json' },
      { reqPath: '/favicon.svg', expectedMimePrefix: 'image/svg+xml' },
      { reqPath: '/entryjs-layered.css', expectedMimePrefix: 'text/css' },
      { reqPath: '/entryjs/dist/entry.js', expectedMimePrefix: 'application/javascript' },
    ];

    for (const ext of ['.png', '.wasm', '.mp3', '.wav']) {
      const sampleFile = findFirstFileWithExtension(distDir, ext);
      if (sampleFile) {
        const urlPath = '/' + path.relative(distDir, sampleFile).replace(/\\/g, '/');
        const mimeMap: Record<string, string> = {
          '.png': 'image/png',
          '.wasm': 'application/wasm',
          '.mp3': 'audio/mpeg',
          '.wav': 'audio/wav',
        };
        mimeChecks.push({ reqPath: urlPath, expectedMimePrefix: mimeMap[ext] });
      }
    }

    for (const check of mimeChecks) {
      const res = await rawHttpRequest({
        host: handle.host,
        port: handle.port,
        path: check.reqPath,
      });
      assert(
        res.statusCode === 200,
        `Expected 200 for ${check.reqPath}, got ${res.statusCode}`
      );
      const contentType = String(res.headers['content-type'] || '');
      assert(
        contentType.startsWith(check.expectedMimePrefix),
        `Expected Content-Type ${check.expectedMimePrefix} for ${check.reqPath}, got ${contentType}`
      );
    }
    console.log(`  ✓ Verified ${mimeChecks.length} MIME routes (HTML, JS, CSS, SVG, JSON, PNG, WASM, audio)`);

    const trav1 = await rawHttpRequest({
      host: handle.host,
      port: handle.port,
      path: '/../package.json',
    });
    assert(trav1.statusCode === 403, `Expected 403 for /../package.json, got ${trav1.statusCode}`);

    const trav2 = await rawHttpRequest({
      host: handle.host,
      port: handle.port,
      path: '/%2e%2e/package.json',
    });
    assert(trav2.statusCode === 403, `Expected 403 for /%2e%2e/package.json, got ${trav2.statusCode}`);

    const missing = await rawHttpRequest({
      host: handle.host,
      port: handle.port,
      path: '/__nonexistent_vibentry_asset__.js',
    });
    assert(missing.statusCode === 404, `Expected 404 for missing asset, got ${missing.statusCode}`);

    const rangeRes = await rawHttpRequest({
      host: handle.host,
      port: handle.port,
      path: '/assets/entry_official_sprites.json',
      headers: { Range: 'bytes=0-15' },
    });
    assert(rangeRes.statusCode === 206, `Expected 206 for Range request, got ${rangeRes.statusCode}`);
    assert(rangeRes.body.length === 16, `Expected 16 bytes for Range bytes=0-15, got ${rangeRes.body.length}`);
    console.log('  ✓ Verified traversal blocks (403), missing asset (404), and Range (206)');
  } finally {
    await handle.close();
  }

  let refusedAfterClose = false;
  try {
    await rawHttpRequest({ host: handle.host, port: handle.port, path: '/' });
  } catch {
    refusedAfterClose = true;
  }
  assert(refusedAfterClose, 'Expected static server port to refuse connections after close()');
  console.log('  ✓ Verified static server closes cleanly');
}

async function verifyElectronRuntime() {
  console.log('\n[2/3] Launching Electron app runtime against dist/ local HTTP server...');
  const electronExecutable = require('electron') as string;
  assert(fs.existsSync(electronExecutable), `Electron binary missing at ${electronExecutable}`);

  const tmpProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibentry-electron-test-'));
  const tmpEntPath = path.join(tmpProfileDir, 'custom_sprites_test.ent');
  fs.writeFileSync(tmpEntPath, createSampleCustomEntBuffer());

  const appEnv: Record<string, string | undefined> = {
    ...process.env,
    HOME: tmpProfileDir,
    XDG_CONFIG_HOME: path.join(tmpProfileDir, '.config'),
    XDG_CACHE_HOME: path.join(tmpProfileDir, '.cache'),
    VIBENTRY_SKIP_EXIT_PROMPT: '1',
  };
  delete appEnv.VITE_DEV_SERVER_URL;

  const launchArgs = ['.', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
  if (!process.env.DISPLAY) {
    launchArgs.push('--ozone-platform=headless');
  }

  const electronApp = await electron.launch({
    executablePath: electronExecutable,
    args: launchArgs,
    env: appEnv as Record<string, string>,
  });

  const boundHost = '127.0.0.1';
  let boundPort = 0;

  try {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');

    const currentUrl = window.url();
    const urlMatch = currentUrl.match(/^http:\/\/127\.0\.0\.1:(\d+)\//);
    assert(urlMatch, `Expected http://127.0.0.1:<port>/ URL, got ${currentUrl}`);
    boundPort = Number(urlMatch[1]);
    console.log(`  ✓ Loaded app via local HTTP server: ${currentUrl}`);

    const nativeTitle = await electronApp.evaluate(({ BrowserWindow }) => {
      return BrowserWindow.getAllWindows()[0]?.getTitle() || '';
    });
    assert(
      nativeTitle === 'Vibentry - 초등 엔트리 AI 바이브코딩',
      `Unexpected native window title: ${nativeTitle}`
    );

    const desktopInfo = await window.evaluate(() => {
      const bridge = (window as unknown as {
        vibentryDesktop?: { isElectron?: boolean; saveEntFile?: unknown; openEntFile?: unknown };
      }).vibentryDesktop;
      return {
        isElectron: bridge?.isElectron,
        hasSaveEntFile: typeof bridge?.saveEntFile === 'function',
        hasOpenEntFile: typeof bridge?.openEntFile === 'function',
      };
    });
    assert(desktopInfo.isElectron === true, 'Expected window.vibentryDesktop.isElectron === true');
    assert(desktopInfo.hasSaveEntFile, 'Expected saveEntFile IPC bridge');
    assert(desktopInfo.hasOpenEntFile, 'Expected openEntFile IPC bridge');

    const cacheStorageOk = await window.evaluate(async () => {
      if (!window.isSecureContext || !('caches' in window)) return false;
      const cache = await window.caches.open('vibentry-ai-v1');
      await cache.put('https://vibentry.cache/electron-smoke', new Response('{"ok":true}'));
      const matched = await cache.match('https://vibentry.cache/electron-smoke');
      await window.caches.delete('vibentry-ai-v1');
      return Boolean(matched);
    });
    assert(cacheStorageOk, 'Expected Cache Storage (vibentry-ai-v1) to work inside Electron');
    console.log('  ✓ Verified preload IPC bridge, Korean window title, SecureContext, and Cache Storage');

    await window.waitForFunction(
      () => {
        const entry = (window as unknown as { Entry?: { container?: { objects_?: unknown[] } } }).Entry;
        return Boolean(entry?.container?.objects_ && entry.container.objects_.length >= 1);
      },
      undefined,
      { timeout: 25000 }
    );

    const catalogOk = await window.evaluate(async () => {
      const res = await fetch('/assets/entry_official_sprites.json');
      if (!res.ok) return false;
      const json = await res.json();
      return Array.isArray(json) && json.length > 0;
    });
    assert(catalogOk, 'Expected /assets/entry_official_sprites.json to load in Electron renderer');

    const cleanAfterBoot = await window.evaluate(() => {
      const store = (window as unknown as { __vibentryStore?: { getState: () => { hasUnsavedChanges: boolean } } }).__vibentryStore;
      return store?.getState().hasUnsavedChanges === false;
    });
    assert(cleanAfterBoot, 'Expected hasUnsavedChanges === false right after clean boot');
    console.log('  ✓ Verified EntryJS workspace, official sprites catalog, and clean initial state');

    console.log('\n[3/3] Verifying .ent custom PNG/SVG sprite rendering & unsaved-changes save prompts...');
    await window.locator('input[type="file"][accept=".ent"]').setInputFiles(tmpEntPath);

    await window.waitForFunction(
      () => {
        const entry = (window as unknown as { Entry?: { container?: { objects_?: any[] } } }).Entry;
        const objs = entry?.container?.objects_ || [];
        if (objs.length !== 2) return false;
        const btn = objs.find((o: any) => o.name === '시작 버튼1');
        const grad = objs.find((o: any) => o.name === '그라데이션');
        if (!btn || !grad) return false;
        const btnImg = btn.entity?.object?.image;
        const gradImg = grad.entity?.object?.image;
        return Boolean(
          btnImg &&
          (btnImg.naturalWidth || btnImg.width) > 0 &&
          gradImg &&
          (gradImg.naturalWidth || gradImg.width) > 0
        );
      },
      undefined,
      { timeout: 20000 }
    );

    const spriteDiag = await window.evaluate(() => {
      const w = window as unknown as {
        Entry?: any;
        __vibentryStore?: { getState: () => { hasUnsavedChanges: boolean } };
      };
      const objs = w.Entry.container.objects_;
      const btn = objs.find((o: any) => o.name === '시작 버튼1');
      const grad = objs.find((o: any) => o.name === '그라데이션');
      const btnPic = btn.pictures?.[0];
      const gradPic = grad.pictures?.[0];
      const btnSnd = btn.sounds?.[0];
      const btnStageImg = btn.entity?.object?.image;
      const gradStageImg = grad.entity?.object?.image;
      return {
        btnFileurl: btnPic?.fileurl,
        btnThumbUrl: btnPic?.thumbUrl,
        btnWidth: btnStageImg?.naturalWidth || btnStageImg?.width || 0,
        btnThumbCss: btn.thumbnailView_?.style?.backgroundImage || '',
        gradFileurl: gradPic?.fileurl,
        gradImageType: gradPic?.imageType,
        gradWidth: gradStageImg?.naturalWidth || gradStageImg?.width || 0,
        gradThumbCss: grad.thumbnailView_?.style?.backgroundImage || '',
        soundFileurl: btnSnd?.fileurl,
        dirtyAfterImport: w.__vibentryStore?.getState().hasUnsavedChanges,
      };
    });

    assert(
      typeof spriteDiag.btnFileurl === 'string' && spriteDiag.btnFileurl.startsWith('blob:'),
      `Expected 시작 버튼1 fileurl to be blob:, got ${spriteDiag.btnFileurl}`
    );
    assert(
      typeof spriteDiag.btnThumbUrl === 'string' &&
      spriteDiag.btnThumbUrl.startsWith('blob:') &&
      spriteDiag.btnThumbUrl !== spriteDiag.btnFileurl,
      'Expected distinct blob: URLs for full-res /image/ vs /thumb/'
    );
    assert(
      spriteDiag.btnWidth === 16,
      `Expected full-res 16px sprite on stage canvas (not 1px _1x1.png or 8px thumb), got ${spriteDiag.btnWidth}`
    );
    assert(
      spriteDiag.btnThumbCss.includes('blob:'),
      `Expected object list thumbnail backgroundImage to contain blob:, got ${spriteDiag.btnThumbCss}`
    );
    assert(
      typeof spriteDiag.gradFileurl === 'string' &&
      spriteDiag.gradFileurl.startsWith('blob:') &&
      spriteDiag.gradImageType === 'svg' &&
      spriteDiag.gradWidth > 0,
      `Expected SVG sprite 그라데이션 to render on stage, got ${JSON.stringify(spriteDiag)}`
    );
    assert(
      spriteDiag.gradThumbCss.includes('blob:'),
      `Expected SVG thumbnail backgroundImage to contain blob:, got ${spriteDiag.gradThumbCss}`
    );
    assert(
      typeof spriteDiag.soundFileurl === 'string' && spriteDiag.soundFileurl.startsWith('blob:'),
      `Expected sound fileurl to be blob:, got ${spriteDiag.soundFileurl}`
    );
    assert(
      spriteDiag.dirtyAfterImport === false,
      `Expected hasUnsavedChanges === false right after importing .ent, got ${spriteDiag.dirtyAfterImport}`
    );
    console.log('  ✓ Verified custom .ent PNG (16px stage + 8px thumb) & SVG sprites and clean post-import state');

    // Trigger edit via No-API-Key starter card -> marks project dirty
    await window.locator('[data-testid="starter-pattern"]').click();
    await window.locator('text=알고리즘 풀이 노트').first().waitFor({ state: 'visible', timeout: 15000 });
    await window.locator('button:has-text("이 적용 되돌리기")').first().waitFor({ state: 'visible', timeout: 15000 });
    await window.locator('[data-testid="unsaved-dot"]').waitFor({ state: 'visible', timeout: 5000 });

    // Click "열기" while dirty -> shows 3-choice confirmation modal
    await window.locator('button[title=".ent 프로젝트 파일 열기"]').click();
    const modal = window.locator('[data-testid="unsaved-open-modal"]');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await window.locator('[data-testid="unsaved-open-save"]').waitFor({ state: 'visible' });
    await window.locator('[data-testid="unsaved-open-discard"]').waitFor({ state: 'visible' });
    await window.locator('[data-testid="unsaved-open-cancel"]').click();
    await modal.waitFor({ state: 'hidden', timeout: 5000 });
    console.log('  ✓ Verified dirty indicator dot & 3-choice unsaved-open modal (저장 후 열기 / 저장하지 않고 열기 / 취소)');
  } finally {
    await electronApp.close();
    fs.rmSync(tmpProfileDir, { recursive: true, force: true });
  }

  if (boundPort > 0) {
    let serverClosed = false;
    for (let i = 0; i < 10; i++) {
      try {
        await rawHttpRequest({ host: boundHost, port: boundPort, path: '/' });
        await new Promise((r) => setTimeout(r, 150));
      } catch {
        serverClosed = true;
        break;
      }
    }
    assert(serverClosed, `Expected Electron local HTTP port ${boundPort} to close on app exit`);
    console.log(`  ✓ Verified Electron closed local HTTP server (port ${boundPort}) on quit`);
  }
}

async function main() {
  await verifyStaticServer();
  await verifyElectronRuntime();
  console.log('\n🎉 ALL ELECTRON RUNTIME & STATIC SERVER CHECKS PASSED!');
}

main().catch((err) => {
  console.error('❌ Electron verification failed:', err);
  process.exit(1);
});
