import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BUILD_DIR = path.resolve('build');
const ICON_SIZES = [256, 64, 48, 32, 16];

function createIconHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: transparent;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg {
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
</head>
<body>
  <svg viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgGrad" x1="24" y1="16" x2="232" y2="240" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#27272a" />
        <stop offset="55%" stop-color="#18181b" />
        <stop offset="100%" stop-color="#09090b" />
      </linearGradient>
      <linearGradient id="accentGlow" x1="40" y1="24" x2="216" y2="232" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#34d399" stop-opacity="0.28" />
        <stop offset="50%" stop-color="#6366f1" stop-opacity="0.22" />
        <stop offset="100%" stop-color="#a855f7" stop-opacity="0.28" />
      </linearGradient>
      <linearGradient id="vGrad" x1="64" y1="68" x2="192" y2="192" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#ffffff" />
        <stop offset="70%" stop-color="#f4f4f5" />
        <stop offset="100%" stop-color="#a7f3d0" />
      </linearGradient>
      <linearGradient id="sparkGrad" x1="170" y1="44" x2="210" y2="84" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#34d399" />
        <stop offset="100%" stop-color="#38bdf8" />
      </linearGradient>
    </defs>

    <!-- Outer rounded container -->
    <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#bgGrad)" />
    <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#accentGlow)" />
    <rect x="15" y="15" width="226" height="226" rx="51" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="6" />

    <!-- Subtle inner dot grid accent -->
    <circle cx="56" cy="56" r="5" fill="#34d399" opacity="0.55" />
    <circle cx="56" cy="76" r="3.5" fill="#6366f1" opacity="0.45" />

    <!-- Signature Vibentry V mark matching EntryWorkspace header -->
    <path
      d="M66 78L128 184L190 78"
      fill="none"
      stroke="url(#vGrad)"
      stroke-width="26"
      stroke-linecap="round"
      stroke-linejoin="round"
    />

    <!-- AI sparkle badge -->
    <path
      d="M192 42L197.5 56.5L212 62L197.5 67.5L192 82L186.5 67.5L172 62L186.5 56.5Z"
      fill="url(#sparkGrad)"
    />
  </svg>
</body>
</html>`;
}

function buildIcoBuffer(frames) {
  const headerSize = 6;
  const entrySize = 16;
  let offset = headerSize + entrySize * frames.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(frames.length, 4); // count

  const entries = [];
  const bodies = [];

  for (const frame of frames) {
    const entry = Buffer.alloc(entrySize);
    const dimByte = frame.size >= 256 ? 0 : frame.size;
    entry.writeUInt8(dimByte, 0); // bWidth
    entry.writeUInt8(dimByte, 1); // bHeight
    entry.writeUInt8(0, 2); // bColorCount
    entry.writeUInt8(0, 3); // bReserved
    entry.writeUInt16LE(1, 4); // wPlanes
    entry.writeUInt16LE(32, 6); // wBitCount
    entry.writeUInt32LE(frame.buffer.length, 8); // dwBytesInRes
    entry.writeUInt32LE(offset, 12); // dwImageOffset

    entries.push(entry);
    bodies.push(frame.buffer);
    offset += frame.buffer.length;
  }

  return Buffer.concat([header, ...entries, ...bodies]);
}

async function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  try {
    const context = await browser.newContext({
      viewport: { width: 256, height: 256 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.setContent(createIconHtml(), { waitUntil: 'load' });

    const frames = [];
    for (const size of ICON_SIZES) {
      await page.setViewportSize({ width: size, height: size });
      const buffer = await page.screenshot({
        type: 'png',
        omitBackground: true,
      });
      frames.push({ size, buffer });
    }

    const png256 = frames.find((f) => f.size === 256);
    if (!png256) {
      throw new Error('Missing 256x256 icon PNG frame');
    }

    const pngPath = path.join(BUILD_DIR, 'icon.png');
    const icoPath = path.join(BUILD_DIR, 'icon.ico');
    fs.writeFileSync(pngPath, png256.buffer);
    fs.writeFileSync(icoPath, buildIcoBuffer(frames));

    console.log(`Generated ${pngPath} (${png256.buffer.length} bytes)`);
    console.log(`Generated ${icoPath} (${fs.statSync(icoPath).size} bytes, ${frames.length} frames)`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Failed to generate app icons:', err);
  process.exit(1);
});
