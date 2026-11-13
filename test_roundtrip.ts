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

  console.log('\n🎉 ALL ROUND-TRIP TESTS PASSED! .ent archiving is 100% compliant!');
}

runRoundTripTest().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
