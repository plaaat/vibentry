/**
 * Viventry Built-in Offline Asset Catalog
 * Contains rich SVG sprites, synthesized sound effects, expansion & AI block descriptors, and data tables.
 */

import type { EntryPicture, EntrySound } from '../types/entry';

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

// -------------------------------------------------------------
// Audio Synthesizer (Pure PCM WAV generation, 100% Offline)
// -------------------------------------------------------------
function generateWavDataUri(duration: number, generator: (t: number) => number, sampleRate = 22050): string {
  const numSamples = Math.floor(duration * sampleRate);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  // RIFF Header
  view.setUint32(0, 0x52494646, false); // "RIFF"
  view.setUint32(4, 36 + numSamples * 2, true);
  view.setUint32(8, 0x57415645, false); // "WAVE"

  // Subchunk 1: fmt
  view.setUint32(12, 0x666d7420, false); // "fmt "
  view.setUint32(16, 16, true); // PCM Chunk size
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono (1 channel)
  view.setUint32(24, sampleRate, true); // Sample rate
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample

  // Subchunk 2: data
  view.setUint32(36, 0x64617461, false); // "data"
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.max(-1, Math.min(1, generator(t)));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }

  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

// -------------------------------------------------------------
// Sample Sprites & Costumes
// -------------------------------------------------------------

export interface BuiltInSpriteItem {
  id: string;
  name: string;
  category: string;
  isBackground?: boolean;
  pictures: EntryPicture[];
}

const DOG_SVG_1 = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <circle cx="60" cy="65" r="30" fill="#f59e0b"/>
  <!-- Ears -->
  <ellipse cx="38" cy="40" rx="10" ry="18" fill="#d97706" transform="rotate(-15 38 40)"/>
  <ellipse cx="82" cy="40" rx="10" ry="18" fill="#d97706" transform="rotate(15 82 40)"/>
  <!-- Head -->
  <circle cx="60" cy="50" r="26" fill="#fbbf24"/>
  <!-- Eyes -->
  <circle cx="50" cy="46" r="4" fill="#1e293b"/>
  <circle cx="70" cy="46" r="4" fill="#1e293b"/>
  <circle cx="51" cy="44" r="1.5" fill="#ffffff"/>
  <circle cx="71" cy="44" r="1.5" fill="#ffffff"/>
  <!-- Snout -->
  <ellipse cx="60" cy="58" rx="9" ry="7" fill="#fef3c7"/>
  <polygon points="56,54 64,54 60,59" fill="#1e293b"/>
  <path d="M 58 61 Q 60 63 62 61" stroke="#1e293b" stroke-width="1.5" fill="none"/>
  <!-- Body & Paws -->
  <ellipse cx="60" cy="85" rx="20" ry="16" fill="#fbbf24"/>
  <ellipse cx="48" cy="98" rx="7" ry="5" fill="#f59e0b"/>
  <ellipse cx="72" cy="98" rx="7" ry="5" fill="#f59e0b"/>
  <!-- Tail -->
  <path d="M 80 85 Q 98 75 92 65" stroke="#d97706" stroke-width="5" fill="none" stroke-linecap="round"/>
</svg>
`;

const DOG_SVG_2 = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <circle cx="60" cy="65" r="30" fill="#f59e0b"/>
  <!-- Ears -->
  <ellipse cx="36" cy="38" rx="10" ry="18" fill="#d97706" transform="rotate(-25 36 38)"/>
  <ellipse cx="84" cy="38" rx="10" ry="18" fill="#d97706" transform="rotate(25 84 38)"/>
  <!-- Head -->
  <circle cx="60" cy="50" r="26" fill="#fbbf24"/>
  <!-- Eyes (Happy) -->
  <path d="M 46 47 Q 50 43 54 47" stroke="#1e293b" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M 66 47 Q 70 43 74 47" stroke="#1e293b" stroke-width="3" fill="none" stroke-linecap="round"/>
  <!-- Snout with tongue -->
  <ellipse cx="60" cy="58" rx="9" ry="7" fill="#fef3c7"/>
  <polygon points="56,54 64,54 60,59" fill="#1e293b"/>
  <ellipse cx="60" cy="65" rx="4" ry="5" fill="#ef4444"/>
  <!-- Body & Paws -->
  <ellipse cx="60" cy="85" rx="20" ry="16" fill="#fbbf24"/>
  <ellipse cx="46" cy="96" rx="7" ry="5" fill="#f59e0b"/>
  <ellipse cx="74" cy="96" rx="7" ry="5" fill="#f59e0b"/>
  <!-- Tail Wagging -->
  <path d="M 80 85 Q 96 68 88 56" stroke="#d97706" stroke-width="5" fill="none" stroke-linecap="round"/>
</svg>
`;

const ENTRYBOT_SVG_1 = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <!-- Antenna -->
  <line x1="60" y1="20" x2="60" y2="35" stroke="#0284c7" stroke-width="4"/>
  <circle cx="60" cy="18" r="6" fill="#38bdf8"/>
  <!-- Head -->
  <rect x="35" y="35" width="50" height="40" rx="12" fill="#0284c7"/>
  <rect x="42" y="42" width="36" height="26" rx="6" fill="#0f172a"/>
  <!-- Eyes -->
  <circle cx="52" cy="55" r="5" fill="#38bdf8"/>
  <circle cx="68" cy="55" r="5" fill="#38bdf8"/>
  <circle cx="53" cy="53" r="1.5" fill="#ffffff"/>
  <circle cx="69" cy="53" r="1.5" fill="#ffffff"/>
  <!-- Body -->
  <rect x="40" y="78" width="40" height="30" rx="8" fill="#0369a1"/>
  <circle cx="60" cy="92" r="6" fill="#fbbf24"/>
  <!-- Arms -->
  <rect x="26" y="80" width="10" height="20" rx="4" fill="#0284c7"/>
  <rect x="84" y="80" width="10" height="20" rx="4" fill="#0284c7"/>
  <!-- Legs -->
  <rect x="46" y="108" width="10" height="8" rx="2" fill="#0f172a"/>
  <rect x="64" y="108" width="10" height="8" rx="2" fill="#0f172a"/>
</svg>
`;

const ENTRYBOT_SVG_2 = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <!-- Antenna -->
  <line x1="60" y1="20" x2="60" y2="35" stroke="#0284c7" stroke-width="4"/>
  <circle cx="60" cy="18" r="6" fill="#f59e0b"/>
  <!-- Head -->
  <rect x="35" y="35" width="50" height="40" rx="12" fill="#0284c7"/>
  <rect x="42" y="42" width="36" height="26" rx="6" fill="#0f172a"/>
  <!-- Eyes (Happy) -->
  <path d="M 48 56 Q 52 50 56 56" stroke="#38bdf8" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M 64 56 Q 68 50 72 56" stroke="#38bdf8" stroke-width="3" fill="none" stroke-linecap="round"/>
  <!-- Body -->
  <rect x="40" y="78" width="40" height="30" rx="8" fill="#0369a1"/>
  <circle cx="60" cy="92" r="6" fill="#10b981"/>
  <!-- Waving Arm -->
  <rect x="26" y="80" width="10" height="20" rx="4" fill="#0284c7"/>
  <rect x="84" y="65" width="10" height="22" rx="4" fill="#0284c7" transform="rotate(-30 84 65)"/>
  <!-- Legs (Walking) -->
  <rect x="44" y="108" width="10" height="8" rx="2" fill="#0f172a"/>
  <rect x="66" y="106" width="10" height="10" rx="2" fill="#0f172a"/>
</svg>
`;

const CAT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <ellipse cx="60" cy="80" rx="22" ry="18" fill="#fb923c"/>
  <polygon points="38,32 50,50 35,55" fill="#f97316"/>
  <polygon points="82,32 70,50 85,55" fill="#f97316"/>
  <circle cx="60" cy="55" r="24" fill="#fdba74"/>
  <ellipse cx="50" cy="52" rx="3.5" ry="5" fill="#1e293b"/>
  <ellipse cx="70" cy="52" rx="3.5" ry="5" fill="#1e293b"/>
  <polygon points="57,60 63,60 60,63" fill="#ec4899"/>
  <line x1="32" y1="60" x2="48" y2="61" stroke="#1e293b" stroke-width="1.5"/>
  <line x1="32" y1="65" x2="48" y2="64" stroke="#1e293b" stroke-width="1.5"/>
  <line x1="88" y1="60" x2="72" y2="61" stroke="#1e293b" stroke-width="1.5"/>
  <line x1="88" y1="65" x2="72" y2="64" stroke="#1e293b" stroke-width="1.5"/>
  <path d="M 80 80 Q 98 70 94 50" stroke="#f97316" stroke-width="5" fill="none" stroke-linecap="round"/>
</svg>
`;

const RABBIT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <ellipse cx="48" cy="30" rx="7" ry="24" fill="#f1f5f9" transform="rotate(-10 48 30)"/>
  <ellipse cx="48" cy="30" rx="4" ry="18" fill="#fbcfe8" transform="rotate(-10 48 30)"/>
  <ellipse cx="72" cy="30" rx="7" ry="24" fill="#f1f5f9" transform="rotate(10 72 30)"/>
  <ellipse cx="72" cy="30" rx="4" ry="18" fill="#fbcfe8" transform="rotate(10 72 30)"/>
  <circle cx="60" cy="62" r="22" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <circle cx="52" cy="58" r="3.5" fill="#1e293b"/>
  <circle cx="68" cy="58" r="3.5" fill="#1e293b"/>
  <polygon points="58,65 62,65 60,68" fill="#f43f5e"/>
  <ellipse cx="60" cy="90" rx="20" ry="16" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <circle cx="82" cy="92" r="6" fill="#ffffff"/>
</svg>
`;

const DINO_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path d="M 35 45 Q 35 25 60 25 Q 85 25 85 50 Q 85 70 75 75 Q 85 95 65 105 Q 40 105 38 85 Z" fill="#22c55e"/>
  <circle cx="68" cy="38" r="4.5" fill="#1e293b"/>
  <circle cx="69" cy="36" r="1.5" fill="#ffffff"/>
  <circle cx="78" cy="46" r="1.5" fill="#15803d"/>
  <ellipse cx="55" cy="75" rx="14" ry="18" fill="#86efac"/>
  <path d="M 38 85 Q 20 85 15 70" stroke="#22c55e" stroke-width="8" fill="none" stroke-linecap="round"/>
</svg>
`;

const AIRPLANE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path d="M 20 60 L 95 60 Q 105 60 100 52 Q 95 45 80 50 L 50 50 L 30 35 L 20 35 L 30 52 L 20 52 Z" fill="#3b82f6"/>
  <!-- Wing -->
  <polygon points="45,55 70,55 55,85 40,85" fill="#1d4ed8"/>
  <!-- Cockpit Window -->
  <ellipse cx="85" cy="52" rx="6" ry="3" fill="#93c5fd"/>
</svg>
`;

const CAR_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path d="M 20 70 L 35 50 L 75 50 L 95 65 L 105 70 L 105 82 L 15 82 L 15 75 Z" fill="#ef4444"/>
  <polygon points="40,54 70,54 72,66 35,66" fill="#bae6fd"/>
  <circle cx="35" cy="84" r="10" fill="#1e293b"/>
  <circle cx="35" cy="84" r="4" fill="#94a3b8"/>
  <circle cx="85" cy="84" r="10" fill="#1e293b"/>
  <circle cx="85" cy="84" r="4" fill="#94a3b8"/>
</svg>
`;

const SPACESHIP_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <!-- Body -->
  <path d="M 60 20 Q 75 50 75 85 L 45 85 Q 45 50 60 20 Z" fill="#e2e8f0"/>
  <!-- Nose cone -->
  <path d="M 60 20 Q 68 35 68 45 L 52 45 Q 52 35 60 20 Z" fill="#ef4444"/>
  <!-- Porthole -->
  <circle cx="60" cy="55" r="7" fill="#0284c7"/>
  <circle cx="60" cy="55" r="5" fill="#38bdf8"/>
  <!-- Fins -->
  <polygon points="45,70 30,90 45,85" fill="#dc2626"/>
  <polygon points="75,70 90,90 75,85" fill="#dc2626"/>
  <!-- Engine Flame -->
  <polygon points="52,86 68,86 60,105" fill="#f59e0b"/>
  <polygon points="55,86 65,86 60,98" fill="#fef08a"/>
</svg>
`;

const APPLE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path d="M 60 30 Q 55 18 68 18" stroke="#78350f" stroke-width="4" fill="none" stroke-linecap="round"/>
  <ellipse cx="68" cy="24" rx="8" ry="4" fill="#22c55e" transform="rotate(-20 68 24)"/>
  <ellipse cx="50" cy="65" rx="22" ry="26" fill="#ef4444"/>
  <ellipse cx="70" cy="65" rx="22" ry="26" fill="#dc2626"/>
  <ellipse cx="44" cy="55" rx="4" ry="8" fill="#fca5a5" transform="rotate(-15 44 55)"/>
</svg>
`;

const COIN_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <circle cx="60" cy="60" r="35" fill="#eab308"/>
  <circle cx="60" cy="60" r="30" fill="#facc15"/>
  <circle cx="60" cy="60" r="24" fill="#fef08a" stroke="#ca8a04" stroke-width="2"/>
  <text x="60" y="69" font-size="26" font-family="sans-serif" font-weight="bold" fill="#a16207" text-anchor="middle">★</text>
</svg>
`;

const STAR_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <polygon points="60,15 73,45 105,48 80,72 88,105 60,88 32,105 40,72 15,48 47,45" fill="#fbbf24" stroke="#f59e0b" stroke-width="3"/>
  <circle cx="52" cy="55" r="3" fill="#78350f"/>
  <circle cx="68" cy="55" r="3" fill="#78350f"/>
  <path d="M 56 63 Q 60 67 64 63" stroke="#78350f" stroke-width="2" fill="none" stroke-linecap="round"/>
</svg>
`;

const SKY_BG_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">
  <defs>
    <linearGradient id="skyGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="70%" stop-color="#bae6fd"/>
      <stop offset="100%" stop-color="#86efac"/>
    </linearGradient>
  </defs>
  <rect width="480" height="270" fill="url(#skyGrad)"/>
  <!-- Sun -->
  <circle cx="80" cy="70" r="25" fill="#fde047" opacity="0.9"/>
  <!-- Cloud 1 -->
  <ellipse cx="220" cy="80" rx="35" ry="18" fill="#ffffff" opacity="0.85"/>
  <circle cx="205" cy="72" r="16" fill="#ffffff" opacity="0.85"/>
  <circle cx="235" cy="72" r="14" fill="#ffffff" opacity="0.85"/>
  <!-- Cloud 2 -->
  <ellipse cx="380" cy="110" rx="40" ry="20" fill="#ffffff" opacity="0.8"/>
  <circle cx="365" cy="100" r="18" fill="#ffffff" opacity="0.8"/>
  <!-- Hills -->
  <path d="M 0 220 Q 120 180 240 210 Q 360 240 480 200 L 480 270 L 0 270 Z" fill="#22c55e"/>
  <path d="M 0 240 Q 160 215 320 235 Q 400 245 480 230 L 480 270 L 0 270 Z" fill="#16a34a"/>
</svg>
`;

const GALAXY_BG_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">
  <rect width="480" height="270" fill="#090d16"/>
  <!-- Nebula -->
  <ellipse cx="240" cy="135" rx="160" ry="80" fill="#8b5cf6" opacity="0.25"/>
  <ellipse cx="300" cy="110" rx="120" ry="60" fill="#ec4899" opacity="0.2"/>
  <ellipse cx="180" cy="160" rx="100" ry="50" fill="#06b6d4" opacity="0.2"/>
  <!-- Stars -->
  <circle cx="45" cy="35" r="1.5" fill="#ffffff"/>
  <circle cx="120" cy="65" r="2" fill="#ffffff"/>
  <circle cx="210" cy="40" r="1" fill="#ffffff"/>
  <circle cx="350" cy="50" r="2.5" fill="#fde047"/>
  <circle cx="430" cy="85" r="1" fill="#ffffff"/>
  <circle cx="75" cy="180" r="1.5" fill="#ffffff"/>
  <circle cx="150" cy="220" r="2" fill="#38bdf8"/>
  <circle cx="280" cy="235" r="1" fill="#ffffff"/>
  <circle cx="390" cy="190" r="2" fill="#f472b6"/>
  <circle cx="450" cy="240" r="1.5" fill="#ffffff"/>
</svg>
`;

export const BUILT_IN_SPRITES: BuiltInSpriteItem[] = [
  {
    id: 'sprite_dog',
    name: '강아지',
    category: 'animal',
    pictures: [
      {
        id: 'pic_dog_1',
        name: '강아지_걷기1',
        fileurl: svgToDataUri(DOG_SVG_1),
        thumbUrl: svgToDataUri(DOG_SVG_1),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
      {
        id: 'pic_dog_2',
        name: '강아지_걷기2',
        fileurl: svgToDataUri(DOG_SVG_2),
        thumbUrl: svgToDataUri(DOG_SVG_2),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_entrybot',
    name: '엔트리봇',
    category: 'character',
    pictures: [
      {
        id: 'pic_entrybot_1',
        name: '엔트리봇_기본',
        fileurl: svgToDataUri(ENTRYBOT_SVG_1),
        thumbUrl: svgToDataUri(ENTRYBOT_SVG_1),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
      {
        id: 'pic_entrybot_2',
        name: '엔트리봇_안녕',
        fileurl: svgToDataUri(ENTRYBOT_SVG_2),
        thumbUrl: svgToDataUri(ENTRYBOT_SVG_2),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_cat',
    name: '고양이',
    category: 'animal',
    pictures: [
      {
        id: 'pic_cat_1',
        name: '고양이_기본',
        fileurl: svgToDataUri(CAT_SVG),
        thumbUrl: svgToDataUri(CAT_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_rabbit',
    name: '토끼',
    category: 'animal',
    pictures: [
      {
        id: 'pic_rabbit_1',
        name: '토끼_기본',
        fileurl: svgToDataUri(RABBIT_SVG),
        thumbUrl: svgToDataUri(RABBIT_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_dino',
    name: '공룡',
    category: 'animal',
    pictures: [
      {
        id: 'pic_dino_1',
        name: '아기공룡',
        fileurl: svgToDataUri(DINO_SVG),
        thumbUrl: svgToDataUri(DINO_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_airplane',
    name: '비행기',
    category: 'vehicles',
    pictures: [
      {
        id: 'pic_plane_1',
        name: '비행기_비행',
        fileurl: svgToDataUri(AIRPLANE_SVG),
        thumbUrl: svgToDataUri(AIRPLANE_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_car',
    name: '자동차',
    category: 'vehicles',
    pictures: [
      {
        id: 'pic_car_1',
        name: '스포츠카',
        fileurl: svgToDataUri(CAR_SVG),
        thumbUrl: svgToDataUri(CAR_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_spaceship',
    name: '우주선',
    category: 'vehicles',
    pictures: [
      {
        id: 'pic_ship_1',
        name: '로켓우주선',
        fileurl: svgToDataUri(SPACESHIP_SVG),
        thumbUrl: svgToDataUri(SPACESHIP_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_apple',
    name: '사과',
    category: 'food',
    pictures: [
      {
        id: 'pic_apple_1',
        name: '빨간사과',
        fileurl: svgToDataUri(APPLE_SVG),
        thumbUrl: svgToDataUri(APPLE_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_coin',
    name: '황금코인',
    category: 'stuff',
    pictures: [
      {
        id: 'pic_coin_1',
        name: '코인',
        fileurl: svgToDataUri(COIN_SVG),
        thumbUrl: svgToDataUri(COIN_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_star',
    name: '빛나는별',
    category: 'stuff',
    pictures: [
      {
        id: 'pic_star_1',
        name: '별',
        fileurl: svgToDataUri(STAR_SVG),
        thumbUrl: svgToDataUri(STAR_SVG),
        imageType: 'svg',
        dimension: { width: 120, height: 120 },
      },
    ],
  },
  {
    id: 'sprite_bg_sky',
    name: '푸른 하늘 배경',
    category: 'background',
    isBackground: true,
    pictures: [
      {
        id: 'pic_bg_sky',
        name: '푸른하늘',
        fileurl: svgToDataUri(SKY_BG_SVG),
        thumbUrl: svgToDataUri(SKY_BG_SVG),
        imageType: 'svg',
        dimension: { width: 480, height: 270 },
      },
    ],
  },
  {
    id: 'sprite_bg_galaxy',
    name: '신비한 우주 배경',
    category: 'background',
    isBackground: true,
    pictures: [
      {
        id: 'pic_bg_galaxy',
        name: '우주은하',
        fileurl: svgToDataUri(GALAXY_BG_SVG),
        thumbUrl: svgToDataUri(GALAXY_BG_SVG),
        imageType: 'svg',
        dimension: { width: 480, height: 270 },
      },
    ],
  },
];

// -------------------------------------------------------------
// Built-in Synthesized Sound Effects
// -------------------------------------------------------------

export interface BuiltInSoundItem extends EntrySound {
  category: string;
}

export const BUILT_IN_SOUNDS: BuiltInSoundItem[] = [
  {
    id: 'sound_jump',
    name: '점프 효과음',
    category: 'game',
    duration: 0.25,
    ext: '.wav',
    fileurl: generateWavDataUri(0.25, (t) => Math.sin(2 * Math.PI * (180 + 700 * (t / 0.25))) * (1 - t / 0.25)),
  },
  {
    id: 'sound_coin',
    name: '동전 획득',
    category: 'game',
    duration: 0.3,
    ext: '.wav',
    fileurl: generateWavDataUri(
      0.3,
      (t) => (t < 0.1 ? Math.sin(2 * Math.PI * 987 * t) : Math.sin(2 * Math.PI * 1318 * (t - 0.1))) * Math.exp(-t * 8)
    ),
  },
  {
    id: 'sound_laser',
    name: '레이저 발사',
    category: 'effect',
    duration: 0.18,
    ext: '.wav',
    fileurl: generateWavDataUri(0.18, (t) => Math.sin(2 * Math.PI * (1200 * Math.exp(-t * 20))) * (1 - t / 0.18)),
  },
  {
    id: 'sound_explosion',
    name: '폭발음',
    category: 'effect',
    duration: 0.4,
    ext: '.wav',
    fileurl: generateWavDataUri(0.4, (t) => (Math.random() * 2 - 1) * Math.exp(-t * 6)),
  },
  {
    id: 'sound_powerup',
    name: '아이템 획득',
    category: 'game',
    duration: 0.35,
    ext: '.wav',
    fileurl: generateWavDataUri(
      0.35,
      (t) => Math.sin(2 * Math.PI * (300 + Math.floor(t * 12) * 80) * t) * Math.max(0, 1 - t / 0.35)
    ),
  },
  {
    id: 'sound_gameover',
    name: '게임 오버',
    category: 'game',
    duration: 0.5,
    ext: '.wav',
    fileurl: generateWavDataUri(
      0.5,
      (t) => Math.sin(2 * Math.PI * (400 - Math.floor(t * 8) * 45) * t) * Math.max(0, 1 - t / 0.5)
    ),
  },
  {
    id: 'sound_fanfare',
    name: '승리 팡파레',
    category: 'game',
    duration: 0.6,
    ext: '.wav',
    fileurl: generateWavDataUri(
      0.6,
      (t) => Math.sin(2 * Math.PI * (523 + Math.floor(t * 6) * 110) * t) * Math.max(0, 1 - t / 0.6)
    ),
  },
  {
    id: 'sound_pop',
    name: '버튼 팝/클릭',
    category: 'effect',
    duration: 0.08,
    ext: '.wav',
    fileurl: generateWavDataUri(0.08, (t) => Math.sin(2 * Math.PI * (800 - t * 4000) * t) * Math.exp(-t * 50)),
  },
  {
    id: 'sound_beep',
    name: '경고 비프음',
    category: 'voice',
    duration: 0.15,
    ext: '.wav',
    fileurl: generateWavDataUri(0.15, (t) => Math.sin(2 * Math.PI * 880 * t) * Math.exp(-t * 10)),
  },
  {
    id: 'sound_bark',
    name: '강아지 멍멍',
    category: 'voice',
    duration: 0.25,
    ext: '.wav',
    fileurl: generateWavDataUri(
      0.25,
      (t) => Math.sin(2 * Math.PI * (350 + Math.sin(t * 40) * 100) * t) * Math.exp(-t * 12)
    ),
  },
];

// -------------------------------------------------------------
// Expansion & AI Utilize Block Catalog
// -------------------------------------------------------------

export interface ExpansionCatalogItem {
  id: string;
  name: string;
  title: string;
  description: string;
  category: 'expansion' | 'aiUtilize';
  badge: string;
  iconName: string;
  blocks: string[];
}

export const EXPANSION_BLOCK_CATALOG: ExpansionCatalogItem[] = [
  {
    id: 'weather',
    name: 'weather',
    title: '기상청 실시간 날씨',
    description: '전국 및 세계 주요 도시의 실시간 기온, 습도, 강수량, 미세먼지 정보를 조회합니다.',
    category: 'expansion',
    badge: '날씨 데이터',
    iconName: 'CloudSun',
    blocks: ['weather_title', 'check_weather', 'check_finedust', 'get_weather_data'],
  },
  {
    id: 'festival',
    name: 'festival',
    title: '전국 문화/행사 축제',
    description: '한국관광공사의 전국 지역별 축제, 전시, 문화 예술 행사 정보를 실시간으로 확인합니다.',
    category: 'expansion',
    badge: '공공 데이터',
    iconName: 'Sparkles',
    blocks: ['festival_title', 'count_festival', 'get_festival_info'],
  },
  {
    id: 'behaviorConductDisaster',
    name: 'behaviorConductDisaster',
    title: '국민재난안전포털 재난 행동요령',
    description: '지진, 태풍, 홍수, 한파 등 자연재해 및 비상상황 시 안전 수칙을 제공합니다.',
    category: 'expansion',
    badge: '안전 수칙',
    iconName: 'ShieldAlert',
    blocks: ['behaviorConductDisaster_title', 'disaster_behavior'],
  },
  {
    id: 'behaviorConductLifeSafety',
    name: 'behaviorConductLifeSafety',
    title: '생활안전 행동요령',
    description: '승강기, 소방, 물놀이, 놀이시설 등 일상 속 안전사고 대처 요령을 제공합니다.',
    category: 'expansion',
    badge: '생활 안전',
    iconName: 'HeartPulse',
    blocks: ['behaviorConductLifeSafety_title', 'lifesafety_behavior'],
  },
  {
    id: 'emergencyActionGuidelines',
    name: 'emergencyActionGuidelines',
    title: '응급의료포털 응급처치',
    description: '심폐소생술(CPR), 기도폐쇄(하임리히법), 출혈, 화상 등 신속한 응급 가이드를 지원합니다.',
    category: 'expansion',
    badge: '의료 가이드',
    iconName: 'Activity',
    blocks: ['emergencyActionGuidelines_title', 'emergency_guidelines'],
  },
  {
    id: 'disasterAlert',
    name: 'disasterAlert',
    title: '긴급재난문자 방송',
    description: '행정안전부 긴급재난문자 실시간 수신 및 지역별 경보 발령 정보를 가져옵니다.',
    category: 'expansion',
    badge: '실시간 알림',
    iconName: 'BellRing',
    blocks: ['disasterAlert_title', 'check_disaster_alert'],
  },
];

export const AI_UTILIZE_BLOCK_CATALOG: ExpansionCatalogItem[] = [
  {
    id: 'audio',
    name: 'audio',
    title: '음성 인식 (STT) & 오디오',
    description: '마이크를 통해 사용자의 음성을 텍스트로 변환하고 소리 크기를 실시간 측정합니다.',
    category: 'aiUtilize',
    badge: '음성 인식',
    iconName: 'Mic',
    blocks: ['check_spoken', 'speech_to_text_convert', 'get_microphone_volume'],
  },
  {
    id: 'tts',
    name: 'tts',
    title: '읽어주기 (TTS)',
    description: '텍스트를 자연스러운 한국어, 영어, 일본어 음성으로 감정과 함께 읽어줍니다.',
    category: 'aiUtilize',
    badge: '음성 합성',
    iconName: 'Volume2',
    blocks: ['read_text', 'set_tts_voice', 'set_tts_speed', 'set_tts_pitch'],
  },
  {
    id: 'translate',
    name: 'translate',
    title: '인공지능 번역',
    description: '네이버 파파고 신경망 인공지능 번역 엔진을 통해 언어를 실시간 번역합니다.',
    category: 'aiUtilize',
    badge: 'AI 번역',
    iconName: 'Languages',
    blocks: ['get_translated_string', 'check_language'],
  },
  {
    id: 'video',
    name: 'video',
    title: '비디오 감지',
    description: '웹캠 카메라 영상 입력 및 화면 속 모션 움직임을 실시간 감지합니다.',
    category: 'aiUtilize',
    badge: '컴퓨터 비전',
    iconName: 'Camera',
    blocks: ['video_turn_on', 'check_video_motion', 'set_video_opacity'],
  },
  {
    id: 'faceLandmarker',
    name: 'faceLandmarker',
    title: '얼굴 인식 (Face Mesh)',
    description: '웹캠 영상에서 얼굴의 눈, 코, 입, 표정 좌표 468개 포인트를 정밀 추적합니다.',
    category: 'aiUtilize',
    badge: '얼굴 추적',
    iconName: 'Smile',
    blocks: ['detect_face', 'locate_to_face', 'check_face_detected'],
  },
  {
    id: 'objectDetector',
    name: 'objectDetector',
    title: '사물 인식 (Object Detection)',
    description: '사람, 컵, 스마트폰, 의자, 노트북 등 80여 가지 사물을 실시간 식별합니다.',
    category: 'aiUtilize',
    badge: '사물 인식',
    iconName: 'Scan',
    blocks: ['detect_object', 'locate_to_object', 'check_object_detected'],
  },
  {
    id: 'poseLandmarker',
    name: 'poseLandmarker',
    title: '사람 몸 인식 (Pose Landmarker)',
    description: '전신 33개 관절 좌표를 인식하여 팔, 다리, 척추 동작 및 포즈를 분석합니다.',
    category: 'aiUtilize',
    badge: '동작 인식',
    iconName: 'UserCheck',
    blocks: ['detect_pose', 'locate_to_pose', 'check_pose_detected'],
  },
  {
    id: 'gestureRecognition',
    name: 'gestureRecognition',
    title: '손동작 인식 (Hand Gesture)',
    description: '가위바위보, 엄지척, 손가락 하트 등 다양한 손동작 제스처를 실시간 감지합니다.',
    category: 'aiUtilize',
    badge: '제스처 인식',
    iconName: 'Hand',
    blocks: ['detect_gesture', 'check_hand_gesture', 'locate_to_hand'],
  },
];

// -------------------------------------------------------------
// Sample Data Tables
// -------------------------------------------------------------

export interface DataTablePreset {
  id: string;
  name: string;
  description: string;
  fields: string[];
  data: (string | number)[][];
}

export const BUILT_IN_DATA_TABLES: DataTablePreset[] = [
  {
    id: 'table_score',
    name: '학생 성적 통계',
    description: '반 학생들의 국어, 영어, 수학 과목 성적 데이터',
    fields: ['이름', '국어', '영어', '수학', '총점'],
    data: [
      ['엔트리봇', 95, 90, 100, 285],
      ['멍멍이', 88, 85, 92, 265],
      ['야옹이', 92, 94, 86, 272],
      ['토순이', 100, 96, 98, 294],
      ['공룡이', 78, 80, 84, 242],
    ],
  },
  {
    id: 'table_weather',
    name: '전국 주요도시 기상 통계',
    description: '서울, 부산, 제주 등 주요 도시 실시간 관측 데이터',
    fields: ['도시', '현재기온', '습도', '풍속', '날씨상태'],
    data: [
      ['서울', 18.5, 45, 2.1, '맑음'],
      ['부산', 21.0, 55, 3.4, '구름조금'],
      ['제주', 22.3, 60, 4.0, '맑음'],
      ['대전', 19.2, 50, 1.8, '흐림'],
      ['강릉', 17.8, 65, 3.2, '비'],
    ],
  },
  {
    id: 'table_game_ranking',
    name: '게임 랭킹 순위표',
    description: '플레이어 랭킹 및 최고 점수 통계 데이터',
    fields: ['순위', '닉네임', '점수', '레벨', '클리어타임'],
    data: [
      [1, '스피드러너', 99500, 50, 124],
      [2, '엔트리마스터', 88200, 45, 142],
      [3, '비트코더', 76400, 38, 165],
      [4, '슈퍼점퍼', 65100, 32, 198],
      [5, '픽셀워리어', 54000, 28, 210],
    ],
  },
];
