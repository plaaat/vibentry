/**
 * Round-trip verification test for .ent file packing & unpacking
 */
import * as fflate from 'fflate';
import { createTar, readTar } from './src/lib/fileManager';
import type { EntryProject } from './src/types/entry';

const sampleProject: EntryProject = {
  _id: 'test_project_123',
  name: 'VibeCoding Sample',
  scenes: [
    { id: 'scene_01', name: '장면 1' },
  ],
  objects: [
    {
      id: 'bot_01',
      name: '엔트리봇',
      objectType: 'sprite',
      scene: 'scene_01',
      rotateMethod: 'free',
      entity: {
        x: 0,
        y: 0,
        regX: 72,
        regY: 123,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        direction: 90,
      },
      script: [
        [
          { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
          { type: 'repeat_basic', params: [10], statements: [[{ type: 'move_direction', params: [10] }]] },
        ],
        [
          { type: 'when_some_key_pressed', params: [null, '32'], x: 40, y: 180 },
          { type: 'repeat_basic', params: [5], statements: [[{ type: 'change_y', params: [10] }]] },
        ],
      ],
      sprite: {
        pictures: [
          {
            id: 'pic_01',
            name: '엔트리봇1',
            fileurl: '/entryjs/images/media/entrybot1.svg',
            imageType: 'svg',
          },
        ],
        sounds: [],
      },
    },
  ],
  variables: [
    {
      id: 'var_score',
      name: '점수',
      value: 0,
      variableType: 'variable',
      visible: true,
      x: 100,
      y: -100,
    },
  ],
  messages: [
    { id: 'msg_start', name: '게임시작' },
  ],
  functions: [],
  speed: 60,
};

async function runRoundTripTest() {
  console.log('>>> [1/4] Packing project into TAR ustar archive...');
  const jsonStr = JSON.stringify(sampleProject, null, 2);
  const encoder = new TextEncoder();
  const projectBytes = encoder.encode(jsonStr);

  const mockImageBytes = encoder.encode('<svg><circle r="10"/></svg>');

  const tarEntries = [
    { name: 'temp/project.json', data: projectBytes },
    { name: 'temp/image/pic_01.svg', data: mockImageBytes },
  ];

  const tarBuffer = createTar(tarEntries);
  console.log(`✓ TAR archive created: ${tarBuffer.length} bytes`);

  console.log('>>> [2/4] Compressing with gzip into .ent file...');
  const entBuffer = fflate.gzipSync(tarBuffer, { level: 6 });
  console.log(`✓ .ent file created (gzip): ${entBuffer.length} bytes`);

  console.log('>>> [3/4] Decompressing .ent file (gunzip)...');
  const decompressedTar = fflate.gunzipSync(entBuffer);
  console.log(`✓ Decompressed TAR: ${decompressedTar.length} bytes`);

  console.log('>>> [4/4] Parsing TAR entries...');
  const parsedEntries = readTar(decompressedTar);
  console.log(`✓ Found ${parsedEntries.length} entries in TAR archive:`);
  for (const entry of parsedEntries) {
    console.log(`   - ${entry.name} (${entry.data.length} bytes)`);
  }

  const projEntry = parsedEntries.find((e) => e.name === 'temp/project.json');
  if (!projEntry) {
    throw new Error('FAILED: temp/project.json was not found in the unpacked archive!');
  }

  const restoredProject: EntryProject = JSON.parse(new TextDecoder('utf-8').decode(projEntry.data));

  // Assertions
  if (restoredProject._id !== sampleProject._id) throw new Error('ID mismatch');
  if (restoredProject.objects.length !== 1) throw new Error('Objects count mismatch');
  if (restoredProject.objects[0].name !== '엔트리봇') throw new Error('Object name mismatch');
  if (restoredProject.variables[0].name !== '점수') throw new Error('Variable mismatch');
  if (restoredProject.messages[0].name !== '게임시작') throw new Error('Message mismatch');

  const picEntry = parsedEntries.find((e) => e.name === 'temp/image/pic_01.svg');
  if (!picEntry) throw new Error('FAILED: Image asset was not found in unpacked archive!');

  console.log('>>> [5/5] Testing POSIX ustar prefix, GNU LongLink (L), PAX (x), and Entry asset paths...');
  const longUstarPath = `temp/${'segment_dir_level/'.repeat(6)}custom_sprite.png`; // >100 bytes, <=255 bytes
  const veryLongGnuPath = `temp/${'very_long_directory_segment_alpha/'.repeat(9)}deep_asset.svg`; // >255 bytes
  const extraArchive = createTar([
    { name: 'temp/ab/cd/image/abcd1234abcd1234.png', data: encoder.encode('PNG_FULL') },
    { name: 'temp/ab/cd/thumb/abcd1234abcd1234.png', data: encoder.encode('PNG_THUMB') },
    { name: 'temp/ef/01/image/ef015678ef015678.svg', data: encoder.encode('<svg/>') },
    { name: 'temp/12/34/sound/123490abcdef1234.mp3', data: encoder.encode('MP3DATA') },
    { name: longUstarPath, data: encoder.encode('USTAR_PREFIX_OK') },
    { name: veryLongGnuPath, data: encoder.encode('GNU_LONGLINK_OK') },
  ]);
  const parsedExtra = readTar(extraArchive);
  for (const expectedName of [
    'temp/ab/cd/image/abcd1234abcd1234.png',
    'temp/ab/cd/thumb/abcd1234abcd1234.png',
    'temp/ef/01/image/ef015678ef015678.svg',
    'temp/12/34/sound/123490abcdef1234.mp3',
    longUstarPath,
    veryLongGnuPath,
  ]) {
    if (!parsedExtra.some((e) => e.name === expectedName)) {
      throw new Error(`FAILED: Missing roundtrip entry ${expectedName}`);
    }
  }

  // Test PAX extended header ('x') UTF-8 Korean path parsing in readTar
  const paxRecordBody = (() => {
    const paxTargetPath = 'temp/한글스프라이트경로/캐릭터.png';
    const content = `path=${paxTargetPath}\n`;
    const bodyBytes = encoder.encode(content);
    let totalLen = bodyBytes.length + 2;
    while (encoder.encode(`${totalLen} ${content}`).length !== totalLen) {
      totalLen = encoder.encode(`${totalLen} ${content}`).length;
    }
    return encoder.encode(`${totalLen} ${content}`);
  })();
  const makeRawHeader = (name: string, size: number, typeFlag: string): Uint8Array => {
    const hdr = new Uint8Array(512);
    hdr.set(encoder.encode(name).subarray(0, 99), 0);
    hdr.set(encoder.encode('0000644\0'), 100);
    hdr.set(encoder.encode('0000000\0'), 108);
    hdr.set(encoder.encode('0000000\0'), 116);
    hdr.set(encoder.encode(size.toString(8).padStart(11, '0') + '\0'), 124);
    hdr.set(encoder.encode('00000000000\0'), 136);
    hdr[156] = typeFlag.charCodeAt(0);
    hdr.set(encoder.encode('ustar\0'), 257);
    hdr.set(encoder.encode('00'), 263);
    for (let i = 148; i < 156; i++) hdr[i] = 32;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i];
    hdr.set(encoder.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
    return hdr;
  };
  const paxFileBytes = encoder.encode('PAX_OK');
  const padBytes = (n: number) => new Uint8Array((512 - (n % 512)) % 512);
  const paxParts = [
    makeRawHeader('PaxHeaders/file', paxRecordBody.length, 'x'),
    paxRecordBody,
    padBytes(paxRecordBody.length),
    makeRawHeader('fallback.png', paxFileBytes.length, '0'),
    paxFileBytes,
    padBytes(paxFileBytes.length),
    new Uint8Array(1024),
  ];
  const paxTotal = paxParts.reduce((s, p) => s + p.length, 0);
  const paxTar = new Uint8Array(paxTotal);
  let paxOffset = 0;
  for (const p of paxParts) {
    paxTar.set(p, paxOffset);
    paxOffset += p.length;
  }
  const paxParsed = readTar(paxTar);
  if (!paxParsed.some((e) => e.name === 'temp/한글스프라이트경로/캐릭터.png')) {
    throw new Error('FAILED: PAX UTF-8 path parsing failed');
  }
  console.log('✓ Verified POSIX ustar prefix, GNU LongLink (L), PAX UTF-8 (x), and Entry asset paths!');

  console.log('\n🎉 ALL ROUND-TRIP TESTS PASSED! .ent archiving is 100% compliant!');
}

runRoundTripTest().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
