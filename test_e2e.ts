/**
 * End-to-End Verification Test for Vibentry IDE Upgrade
 *
 * Verifies:
 * 1. EntryJS engine initialization & live workspace rendering
 * 2. Custom asset popup bridge (openSpriteManager, openPictureManager, openSoundManager, openExpansionBlockManager)
 * 3. AssetManagerModal tabs (라이브러리/공식 에셋, 글상자, 직접 그리기, 파일 업로드, 확장 & AI 블록, 데이터 테이블)
 * 4. Agentic thinking ReAct loop (<thinking> tags) with step-by-step UI reasoning cards
 * 5. AST validation and auto-correction (move_y instead of change_y, repeat_basic, 2D nested statements)
 * 6. 4-Way arrow key vibe-coding & execution on live stage
 * 7. Multi-sprite simultaneous code patching
 * 8. Official Entry Sprites Catalog search & addition (playentry.org CDN assets)
 * 9. LLM settings, Thinking Level selector & Gemini cache storage UI
 * 10. Scene management & 3-scene code isolation
 * 11. Python-DSL to Entry Block Translator & DFS/BFS layout engine
 * 12. Full-page screenshot capture
 */

import http from 'http';
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { chromium, type Page, type Browser } from 'playwright';
import {
  compilePythonDslToEntryAST,
  measureThreadBoundsDFS,
} from './src/lib/pythonToEntryTranslator';
import {
  buildCompactProjectSummaryText,
  parseAIPatchFromResponse,
} from './src/lib/llmClient';
import { validatePatchDryRun } from './src/lib/astValidator';
import { decompileEntryScriptToDsl } from './src/lib/syncEngine';

// Helper: Check if Vite dev server is responding
function checkServer(url = 'http://localhost:5173/'): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      resolve(res.statusCode !== undefined);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// Helper: Wait for server to come online
async function waitForServer(url = 'http://localhost:5173/', maxRetries = 30): Promise<void> {
  for (let i = 0; i < maxRetries; i++) {
    if (await checkServer(url)) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Server at ${url} did not become ready within timeout!`);
}

async function runE2ETest() {
  let viteProcess: ChildProcess | null = null;
  let browser: Browser | null = null;

  try {
    let baseUrl = 'http://localhost:5173/';
    const isRunning = await checkServer(baseUrl);
    if (!isRunning) {
      const testPort = 5179;
      baseUrl = `http://localhost:${testPort}/`;
      console.log(`⚡ Vite dev server not reachable on 5173. Launching isolated Vite test server on ${baseUrl}...`);
      const cwd = '/home/plaaat0102/workspace/projects/vibentry';
      const viteBin = path.join(cwd, 'node_modules/.bin/vite');
      viteProcess = spawn(viteBin, ['--port', String(testPort), '--strictPort'], {
        cwd,
        env: {
          ...process.env,
          PATH: `/tmp/bin:${cwd}/node_modules/.bin:${process.env.PATH || ''}`,
        },
        stdio: 'ignore',
        detached: false,
      });
      await waitForServer(baseUrl);
      console.log(`✓ Vite dev server is online at ${baseUrl}`);
    } else {
      console.log(`✓ Reusing existing server at ${baseUrl}`);
    }

    console.log('🚀 Launching Chromium for Vibentry E2E test...');
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const page: Page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.log(`[Browser Console Error] ${msg.text()}`);
      }
    });

    console.log(`>>> [1/11] Navigating to ${baseUrl}...`);
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    console.log('>>> [2/11] Waiting for EntryJS engine initialization...');
    await page.waitForFunction(
      () => {
        const entry = (window as any).Entry;
        return !!(entry && entry.container && entry.stage && entry.getMainWS && entry.getMainWS());
      },
      { timeout: 20000 }
    );
    console.log('✓ Entry engine and workspace board initialized!');

    // Check initial threads
    const initialThreadCount = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const obj = entry.container.getCurrentObjects()[0];
      const exported = entry.exportProject();
      return {
        objectName: obj ? obj.name : null,
        threadsCount: obj && obj.script ? (obj.script.toJSON ? obj.script.toJSON().length : 1) : 0,
        exportedObjects: exported ? exported.objects.length : 0,
      };
    });
    console.log('✓ Initial Entry State:', initialThreadCount);

    // =========================================================================
    // [3/11] CUSTOM ASSET POPUP BRIDGE & ASSET MANAGER MODAL VERIFICATION
    // =========================================================================
    console.log('>>> [3/11] Testing Custom Asset Popup Bridge & AssetManagerModal...');

    // 1. Toolbar "+ 오브젝트 추가" button opens AssetManagerModal
    console.log('  -> Testing floating toolbar "+ 오브젝트 추가" button...');
    const toolbarAddBtn = page
      .locator('button:has-text("+ 오브젝트 추가"), button[title*="무대에 새로운 오브젝트"]')
      .first();
    await toolbarAddBtn.waitFor({ state: 'visible', timeout: 5000 });
    await toolbarAddBtn.click();
    await page.waitForTimeout(400);

    const modalTitle = page.locator('h2:has-text("오브젝트 보관함")');
    await modalTitle.waitFor({ state: 'visible', timeout: 5000 });
    console.log('  ✓ AssetManagerModal opened from toolbar "+ 오브젝트 추가" button!');

    // Verify modal tabs exist
    const libraryTab = page.locator('button:has-text("라이브러리")').first();
    const textBoxTab = page.locator('button:has-text("글상자")').first();
    const drawingTab = page.locator('button:has-text("직접 그리기")').first();
    const uploadTab = page.locator('button:has-text("파일 업로드")').first();
    const expansionTab = page.locator('button:has-text("확장")').first();
    const tableTab = page.locator('button:has-text("데이터 테이블")').first();

    if (
      !(await libraryTab.isVisible()) ||
      !(await textBoxTab.isVisible()) ||
      !(await drawingTab.isVisible()) ||
      !(await uploadTab.isVisible()) ||
      !(await expansionTab.isVisible()) ||
      !(await tableTab.isVisible())
    ) {
      throw new Error('FAILED: Not all AssetManagerModal tabs were rendered!');
    }
    console.log('  ✓ Verified 6 tabs: 라이브러리, 글상자, 직접 그리기, 파일 업로드, 확장 블록, 데이터 테이블');

    // Close modal via Cancel button
    const cancelModalBtn = page.locator('button:has-text("취소")').first();
    await cancelModalBtn.click();
    await modalTitle.waitFor({ state: 'hidden', timeout: 3000 });
    console.log('  ✓ Modal closed successfully via Cancel button.');

    // 2. Entry.dispatchEvent('openSpriteManager') bridge
    console.log('  -> Testing Entry.dispatchEvent("openSpriteManager")...');
    await page.evaluate(() => {
      const entry = (window as any).Entry;
      entry.dispatchEvent('openSpriteManager');
    });
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });
    console.log('  ✓ openSpriteManager bridge successfully opened modal!');
    await page.locator('button:has-text("취소")').first().click();
    await modalTitle.waitFor({ state: 'hidden', timeout: 3000 });

    // 3. Entry.dispatchEvent('openSoundManager') bridge
    console.log('  -> Testing Entry.dispatchEvent("openSoundManager")...');
    await page.evaluate(() => {
      const entry = (window as any).Entry;
      entry.dispatchEvent('openSoundManager');
    });
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });
    console.log('  ✓ openSoundManager bridge successfully opened modal!');
    await page.locator('button:has-text("취소")').first().click();
    await modalTitle.waitFor({ state: 'hidden', timeout: 3000 });

    // 4. Entry.dispatchEvent('openExpansionBlockManager') bridge
    console.log('  -> Testing Entry.dispatchEvent("openExpansionBlockManager")...');
    await page.evaluate(() => {
      const entry = (window as any).Entry;
      entry.dispatchEvent('openExpansionBlockManager');
    });
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });
    console.log('  ✓ openExpansionBlockManager bridge successfully opened modal!');
    await page.locator('button:has-text("취소")').first().click();
    await modalTitle.waitFor({ state: 'hidden', timeout: 3000 });

    // =========================================================================
    // [4/11] AGENTIC THINKING REACT LOOP & AST VALIDATION VERIFICATION
    // =========================================================================
    console.log('>>> [4/11] Testing AI Vibe-Coding with Agentic Thinking ReAct Loop...');
    const jumpBtn = page.locator('button:has-text("점프 기능"):not([disabled])').first();
    await jumpBtn.waitFor({ state: 'visible', timeout: 5000 });
    await jumpBtn.click();

    console.log('  -> Waiting for agentic thinking streaming and patch application...');
    await page.waitForSelector('text=적용됨', { timeout: 20000 });
    console.log('  ✓ AI patch successfully applied to workspace!');

    // Verify Thinking Process UI rendered
    const thinkingCheck = await page.evaluate(() => {
      const text = document.body.innerText;
      const hasThinkingHeader = text.includes('에이전트 추론 과정') || text.includes('Thinking Process');
      const hasRequirementAnalysis = text.includes('요구사항 분석');
      const hasBlockValidation = text.includes('블록 AST 문법 검증') || text.includes('블록 설계');
      const hasExecutionPlan = text.includes('실행 계획');
      return {
        hasThinkingHeader,
        hasRequirementAnalysis,
        hasBlockValidation,
        hasExecutionPlan,
      };
    });
    console.log('  ✓ Agentic thinking process verification:', thinkingCheck);
    if (!thinkingCheck.hasThinkingHeader || !thinkingCheck.hasRequirementAnalysis) {
      throw new Error(`FAILED: Agentic thinking steps were not rendered in UI! ${JSON.stringify(thinkingCheck)}`);
    }

    // Verify 0 raw JSON code blocks displayed in chat UI
    const chatContainsRawJson = await page.evaluate(() => {
      const text = document.body.innerText;
      return text.includes('"action":') || text.includes('"targetScript":');
    });
    if (chatContainsRawJson) {
      throw new Error('FAILED: Raw JSON output was visible in chat messages!');
    }
    console.log('  ✓ Verified: Concise chat output with 0 raw JSON blocks shown!');

    // Verify AST blocks: when_some_key_pressed (32) and move_y (NO change_y hallucination)
    const jumpASTCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const exported = entry.exportProject();
      const botObj = exported.objects[0];
      const scriptStr = JSON.stringify(botObj.script);
      return {
        threadsCount: botObj.script.length,
        hasSpaceKey: scriptStr.includes('when_some_key_pressed'),
        hasMoveY: scriptStr.includes('move_y'),
        hasRepeatBasic: scriptStr.includes('repeat_basic'),
        hasHallucinatedChangeY: scriptStr.includes('"change_y"'),
      };
    });
    console.log('  ✓ Jump AST block verification:', jumpASTCheck);
    if (!jumpASTCheck.hasSpaceKey || !jumpASTCheck.hasMoveY) {
      throw new Error(`FAILED: Patch AST did not contain expected jump blocks! ${JSON.stringify(jumpASTCheck)}`);
    }
    if (jumpASTCheck.hasHallucinatedChangeY) {
      throw new Error('FAILED: AST Validator did not auto-correct hallucinated change_y to move_y!');
    }
    console.log('  ✓ Verified: Standard move_y and repeat_basic Entry blocks present with 0 hallucinations!');

    // =========================================================================
    // [5/11] 4-WAY ARROW KEY VIBE-CODING & LIVE STAGE MOVEMENT
    // =========================================================================
    console.log('>>> [5/11] Testing 4-Way Arrow Key Vibe-Coding Prompt & Stage Movement...');
    // Wait until previous streaming is completely done and buttons are re-enabled
    const arrowBtn = page.locator('button:has-text("방향키"):not([disabled])').first();
    await arrowBtn.waitFor({ state: 'visible', timeout: 8000 });
    await arrowBtn.click();
    console.log('  -> Waiting for 4-way arrow key patch to apply...');
    await page.waitForFunction(() => {
      const entry = (
        window as unknown as {
          Entry?: { exportProject?: () => { objects?: Array<{ script?: unknown }> } };
        }
      ).Entry;
      const exported = entry?.exportProject?.();
      const bot = exported?.objects?.[0];
      const rawScript = typeof bot?.script === 'string' ? JSON.parse(bot.script) : bot?.script;
      const script = Array.isArray(rawScript) ? rawScript : [];
      const keyCodes = script.flatMap((thread) =>
        Array.isArray(thread)
          ? thread
              .filter(
                (b): b is { type?: string; params?: unknown[] } =>
                  Boolean(b && typeof b === 'object' && (b as { type?: string }).type === 'when_some_key_pressed')
              )
              .map((b) => String(b.params?.[1]))
          : []
      );
      return keyCodes.includes('39') && keyCodes.includes('37');
    }, { timeout: 20000 });

    // Verify Arrow Key AST block params structure: [null, '39'], [null, '37'], [null, '38'], [null, '40']
    const arrowASTCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const exported = entry.exportProject();
      const botObj = exported.objects[0];
      const rawScript = typeof botObj.script === 'string' ? JSON.parse(botObj.script) : botObj.script;
      const script = Array.isArray(rawScript) ? rawScript : [];

      const keyBlocks = script.flatMap((thread: any[]) =>
        Array.isArray(thread) ? thread.filter((b: any) => b.type === 'when_some_key_pressed') : []
      );

      const keys = keyBlocks.map((b) => ({
        indicator: b.params?.[0],
        keyCode: b.params?.[1],
      }));

      return {
        totalKeyBlocks: keyBlocks.length,
        keys,
        hasRight: keys.some((k) => k.indicator === null && String(k.keyCode) === '39'),
        hasLeft: keys.some((k) => k.indicator === null && String(k.keyCode) === '37'),
        hasUp: keys.some((k) => k.indicator === null && String(k.keyCode) === '38'),
        hasDown: keys.some((k) => k.indicator === null && String(k.keyCode) === '40'),
      };
    });

    console.log('  ✓ Arrow key blocks verification:', arrowASTCheck);
    if (
      arrowASTCheck.totalKeyBlocks < 4 ||
      !arrowASTCheck.hasRight ||
      !arrowASTCheck.hasLeft ||
      !arrowASTCheck.hasUp ||
      !arrowASTCheck.hasDown
    ) {
      throw new Error(`FAILED: Arrow key blocks do not have valid [null, keyCode] structure! ${JSON.stringify(arrowASTCheck)}`);
    }

    console.log('  -> Verifying Arrow Key Movement Execution on live Stage...');
    const runBtn = page.locator('button[title*="프로젝트 실행"]').first();
    await runBtn.click();
    await page.waitForTimeout(500);

    const initialX = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const obj = entry.container.getCurrentObjects()[0];
      return obj.entity.getX();
    });

    // Dispatch right arrow key
    await page.evaluate(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        code: 'ArrowRight',
        keyCode: 39,
        which: 39,
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(event);
    });
    await page.waitForTimeout(300);

    const movedX = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const obj = entry.container.getCurrentObjects()[0];
      return obj.entity.getX();
    });

    console.log(`  ✓ Movement verification: Initial X=${initialX}, After ArrowRight X=${movedX}`);
    if (movedX <= initialX) {
      throw new Error(`FAILED: Bot did not move right on ArrowRight key! initial=${initialX}, moved=${movedX}`);
    }

    // Stop project
    const stopBtn = page.locator('button[title*="프로젝트 정지"]').first();
    await stopBtn.click();
    await page.waitForTimeout(300);

    // =========================================================================
    // [6/11] OBJECT ADDITION (AI PROMPT + BUILT-IN + OFFICIAL + TEXTBOX)
    // =========================================================================
    console.log('>>> [6/11] Testing Object Addition (AI Prompt + Library Modal)...');
    const addObstaclePromptBtn = page.locator('button:has-text("장애물"):not([disabled])').first();
    await addObstaclePromptBtn.waitFor({ state: 'visible', timeout: 8000 });
    await addObstaclePromptBtn.click();
    console.log('  -> Waiting for obstacle object to be added...');
    await page.waitForFunction(() => {
      const entry = (window as any).Entry;
      return (entry?.exportProject?.()?.objects?.length || 0) >= 2;
    }, { timeout: 20000 });

    const objectsAfterAIPrompt = await page.evaluate(() => {
      const entry = (window as any).Entry;
      return entry.exportProject().objects.map((o: any) => o.name);
    });
    console.log('  ✓ Objects after AI obstacle prompt:', objectsAfterAIPrompt);
    if (objectsAfterAIPrompt.length < 2) {
      throw new Error(`FAILED: AI obstacle did not add a new object! Objects: ${JSON.stringify(objectsAfterAIPrompt)}`);
    }

    // Test adding Dog from Library Modal
    console.log('  -> Adding Dog sprite from Library Modal...');
    await toolbarAddBtn.click();
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });

    const animalTab = page.locator('button:has-text("동물")');
    await animalTab.click();
    await page.waitForTimeout(300);

    const dogItem = page.locator('text="강아지"').first();
    await dogItem.click();
    await page.waitForTimeout(300);

    const confirmAddBtn = page.locator('button:has-text("무대에 추가하기")');
    await confirmAddBtn.click();
    await page.waitForTimeout(600);

    const objectsAfterDog = await page.evaluate(() => {
      const entry = (window as any).Entry;
      return entry.exportProject().objects.map((o: any) => o.name);
    });
    console.log('  ✓ Objects after adding Dog:', objectsAfterDog);
    if (!objectsAfterDog.some((n: string) => n.includes('강아지'))) {
      throw new Error(`FAILED: Dog object was not added! Objects: ${JSON.stringify(objectsAfterDog)}`);
    }

    // Test adding TextBox via Entry internal "+ 추가" button
    console.log('  -> Testing Entry internal "+ 추가" button (.entryAddButtonWorkspace_w)...');
    const entryAddBtn = page.locator('button.entryAddButtonWorkspace_w');
    await entryAddBtn.click();
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });

    const textBoxTabBtn = page.locator('button:has-text("글상자")').first();
    await textBoxTabBtn.click();
    await page.waitForTimeout(300);

    const textBoxConfirmBtn = page.locator('button:has-text("무대에 추가하기")');
    await textBoxConfirmBtn.click();
    await page.waitForTimeout(600);

    const objectsAfterTextBox = await page.evaluate(() => {
      const entry = (window as any).Entry;
      return entry.exportProject().objects.map((o: any) => o.name);
    });
    console.log('  ✓ Objects after adding TextBox object:', objectsAfterTextBox);
    if (objectsAfterTextBox.length < 4) {
      throw new Error(`FAILED: TextBox object was not added! Objects: ${JSON.stringify(objectsAfterTextBox)}`);
    }

    // =========================================================================
    // [7/11] MULTI-SPRITE SIMULTANEOUS SCRIPT PATCHING
    // =========================================================================
    console.log('>>> [7/11] Testing Multi-Sprite Simultaneous Code Patching...');
    const promptInput = page.locator('textarea[placeholder*="엔트리봇에게 원하는 기능"]:not([disabled])').first();
    await promptInput.waitFor({ state: 'visible', timeout: 8000 });
    await promptInput.fill('엔트리봇과 장애물 동시 조작: 엔트리봇이 장애물에 닿으면 반응하고 장애물은 왼쪽 이동');
    await page.keyboard.press('Enter');
    console.log('  -> Waiting for multi-sprite patch to apply...');
    await page.waitForFunction(() => {
      const entry = (window as any).Entry;
      const project = entry?.exportProject?.();
      const botObj = project?.objects?.find((o: any) => o.name.includes('엔트리봇'));
      const obsObj = project?.objects?.find((o: any) => o.name.includes('장애물') || o.name.includes('바위'));
      const botStr = typeof botObj?.script === 'string' ? botObj.script : JSON.stringify(botObj?.script || '');
      const obsStr = typeof obsObj?.script === 'string' ? obsObj.script : JSON.stringify(obsObj?.script || '');
      return (botStr.includes('부딪혔다') || botStr.includes('reach_something')) && obsStr.includes('move_x');
    }, { timeout: 20000 });

    console.log('  ✓ Multi-patch applied to live Entry workspace!');

    // Verify BOTH objects in Entry AST updated simultaneously
    const multiASTCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const project = entry.exportProject();
      const botObj = project.objects.find((o: any) => o.name.includes('엔트리봇'));
      const obsObj = project.objects.find((o: any) => o.name.includes('장애물') || o.name.includes('바위'));

      const botScriptStr = typeof botObj?.script === 'string' ? botObj.script : JSON.stringify(botObj?.script || []);
      const obsScriptStr = typeof obsObj?.script === 'string' ? obsObj.script : JSON.stringify(obsObj?.script || []);

      return {
        botFound: !!botObj,
        obsFound: !!obsObj,
        botHasCollisionCheck: botScriptStr.includes('부딪혔다') || botScriptStr.includes('reach_something'),
        obsHasLeftPatrol: obsScriptStr.includes('move_x') && obsScriptStr.includes('wall_left'),
      };
    });

    console.log('  ✓ Multi-sprite AST verification:', multiASTCheck);
    if (!multiASTCheck.botHasCollisionCheck || !multiASTCheck.obsHasLeftPatrol) {
      throw new Error(`FAILED: Both sprites were not updated! Check: ${JSON.stringify(multiASTCheck)}`);
    }
    console.log('  🎉 Successfully verified simultaneous multi-sprite script patching!');

    // =========================================================================
    // [8/11] OFFICIAL ENTRY SPRITES CATALOG (2,146 ASSETS)
    // =========================================================================
    console.log('>>> [8/11] Testing Official Entry Sprites Catalog (2,146 Assets)...');
    await toolbarAddBtn.click();
    await modalTitle.waitFor({ state: 'visible', timeout: 4000 });

    const officialTabBtn = page.locator('button:has-text("공식 에셋"), button:has-text("라이브러리")').first();
    await officialTabBtn.click();
    await page.waitForTimeout(300);

    const officialSearchInput = page.locator('input[placeholder*="엔트리 공식 에셋 검색"]');
    await officialSearchInput.waitFor({ state: 'visible', timeout: 5000 });
    await officialSearchInput.fill('비행기');
    await page.waitForTimeout(500);

    // Wait for official catalog search results to finish updating
    await page.locator('text=검색 결과').waitFor({ state: 'visible', timeout: 8000 });

    const officialCard = page.locator('div.group:has(img[src*="playentry.org"]):has-text("비행기")').first();
    await officialCard.waitFor({ state: 'visible', timeout: 6000 });
    await officialCard.click();
    await page.waitForTimeout(300);

    const officialConfirmBtn = page.locator('button:has-text("무대에 추가하기")');
    await officialConfirmBtn.click();
    await page.waitForTimeout(600);
    await modalTitle.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

    const officialSpriteCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const project = entry.exportProject();
      const flightObj = project.objects.find(
        (o: any) => o.name.includes('비행기') && o.sprite?.pictures?.[0]?.fileurl?.includes('playentry.org')
      );
      return {
        found: !!flightObj,
        name: flightObj?.name,
        picturesCount: flightObj?.sprite?.pictures?.length || 0,
        firstPicUrl: flightObj?.sprite?.pictures?.[0]?.fileurl || '',
      };
    });
    console.log('  ✓ Official Sprite verification:', officialSpriteCheck);
    if (!officialSpriteCheck.found || !officialSpriteCheck.firstPicUrl.includes('playentry.org')) {
      throw new Error(`FAILED: Official Entry sprite was not added correctly! Check: ${JSON.stringify(officialSpriteCheck)}`);
    }
    console.log('  🎉 Successfully added official Entry sprite from playentry.org with high-res assets!');

    // =========================================================================
    // [9/11] LLM SETTINGS, THINKING LEVEL & GEMINI CACHE UI
    // =========================================================================
    console.log('>>> [9/11] Testing LLM Settings, Thinking Level & Gemini Cache Storage UI...');
    const settingsBtn = page.locator('button[title*="설정"]').first();
    await settingsBtn.click();
    await page.waitForTimeout(300);

    const providerSelect = page.locator('select:has-text("Google Gemini")');
    await providerSelect.waitFor({ state: 'visible', timeout: 3000 });

    const customModelInput = page.locator('input[placeholder*="gemini"], input[placeholder*="직접 입력"], input[placeholder*="gpt"]');
    await customModelInput.first().waitFor({ state: 'visible', timeout: 3000 });

    const cacheSettingsHeader = page.locator('text=LLM & 컨텍스트 캐시 설정');
    await cacheSettingsHeader.waitFor({ state: 'visible', timeout: 3000 });

    const fetchModelsBtn = page.locator('button:has-text("모델 불러오기")').first();
    await fetchModelsBtn.waitFor({ state: 'visible', timeout: 3000 });

    const headerBrandText = await page.locator('header span:has-text("Vibentry")').first().isVisible();
    if (!headerBrandText) {
      throw new Error('FAILED: Expected Vibentry brand title in header!');
    }

    // Close settings panel
    await settingsBtn.click();
    await page.waitForTimeout(300);
    console.log('  ✓ LLM Settings UI, Provider Selector, Fetch Models Button & Vibentry Branding verified!');

    // Scene & deletion
    console.log('  -> Testing Scene Addition & Object Deletion UI...');
    const addSceneBtn = page.locator('button:has-text("+ 장면")').first();
    await addSceneBtn.waitFor({ state: 'visible', timeout: 3000 });
    await addSceneBtn.click();
    await page.waitForTimeout(500);

    const sceneCount = await page.evaluate(() => {
      const entry = (window as any).Entry;
      return entry.scene.scenes_.length;
    });
    console.log('  ✓ Scene count after adding:', sceneCount);
    if (sceneCount < 2) {
      throw new Error(`FAILED: Expected at least 2 scenes after clicking + 장면, got ${sceneCount}`);
    }

    const deleteObjBtn = page.locator('button[title*="삭제"], button:has-text("삭제")').first();
    await deleteObjBtn.waitFor({ state: 'visible', timeout: 3000 });
    console.log('  ✓ Object deletion button verified in workspace toolbar!');

    // =========================================================================
    // [10/11] PYTHON-DSL TRANSLATOR & 3-SCENE CODE ISOLATION
    // =========================================================================
    console.log('>>> [10/11] Testing Python-DSL to Entry Block Translator & 3-Scene Isolation...');
    const samplePythonDsl = `
def when_start():
    점수 = 0
    xy(-150, -30)
    say_t("파이썬 DSL 번역 시작!", 1)
    while True:
        move(8)
        bounce_wall()
        if is_touching("edge"):
            점수 += 10
        wait(0.05)

def when_key("space"):
    for i in range(8):
        move_y(12)
    for i in range(8):
        move_y(-12)

def when_click():
    점수 += 50
    say_t("보너스 획득! 현재 점수: " + get("점수"), 1)
`;

    const compiledThreads = compilePythonDslToEntryAST(samplePythonDsl, {
      variables: [{ id: 'var_score', name: '점수' }],
    });

    if (compiledThreads.length !== 3) {
      throw new Error(`FAILED: Expected 3 compiled threads from Python DSL, got ${compiledThreads.length}`);
    }

    const bounds0 = measureThreadBoundsDFS(compiledThreads[0]);
    const head0 = compiledThreads[0][0];
    const head1 = compiledThreads[1][0];
    console.log(
      `  ✓ Compiled 3 Python DSL threads! Thread[0] bounds=(${bounds0.width}x${bounds0.height}), T0=(${head0.x},${head0.y}), T1=(${head1.x},${head1.y})`
    );

    const injectedBlockCount = await page.evaluate((ast) => {
      const entry = (window as any).Entry;
      if (entry.scene?.scenes_?.[0]) {
        entry.scene.selectScene(entry.scene.scenes_[0]);
      }
      const obj = entry.container.getCurrentObjects()[0] || entry.container.getAllObjects()[0];
      obj.script = new entry.Code(ast, obj);
      entry.playground.injectCode();
      return obj.script.getThreads().length;
    }, compiledThreads as any);

    console.log(`  ✓ Injected Python-DSL compiled AST into EntryJS workspace! Active threads=${injectedBlockCount}`);
    if (injectedBlockCount !== 3) {
      throw new Error(`FAILED: Expected 3 active threads in EntryJS after Python DSL injection, got ${injectedBlockCount}`);
    }

    // 3-Scene isolation test
    const multiSceneVerify = await page.evaluate(() => {
      const sync = (window as any).__vibentrySyncEngine;
      const entry = (window as any).Entry;

      const patchResult = sync.applyAIPatch({
        type: 'multi_patch',
        newScenes: [
          { id: 'scene_2', name: '2단계 스테이지' },
          { id: 'scene_3', name: '3단계 보스전' },
        ],
        newObjects: [
          {
            id: 'obj_s2_hero',
            name: '스테이지용사',
            officialSpriteName: '엔트리봇',
            sceneId: 'scene_2',
            x: -100,
            y: 0,
            code: 'def when_scene_start():\n    say_t("여기는 2번째 장면입니다!", 2)\n    move_x(50)',
          },
          {
            id: 'obj_s3_boss',
            name: '스테이지용사',
            officialSpriteName: '몬스터',
            sceneId: 'scene_3',
            x: 100,
            y: 0,
            code: 'def when_scene_start():\n    say_t("여기는 3번째 장면 보스전!", 2)\n    move_x(-50)',
          },
        ],
        patches: [
          {
            objectId: '스테이지용사',
            sceneId: 'scene_2',
            code: 'def when_scene_start():\n    say_t("2번째 장면 패치 완료!", 2)\n    move_x(77)',
          },
        ],
        summary: '3개 이상 장면 생성 시 장면 2와 장면 3 코드 분리 검증',
      });

      const project = entry.exportProject();
      const s2Obj = project.objects.find((o: any) => o.id === 'obj_s2_hero');
      const s3Obj = project.objects.find((o: any) => o.id === 'obj_s3_boss');
      const s2Script = typeof s2Obj?.script === 'string' ? s2Obj.script : JSON.stringify(s2Obj?.script || []);
      const s3Script = typeof s3Obj?.script === 'string' ? s3Obj.script : JSON.stringify(s3Obj?.script || []);

      // Also verify initial sprite placement & proportional size sync on Scene 1
      if (entry.scene?.scenes_?.[0]) {
        entry.scene.selectScene(entry.scene.scenes_[0]);
      }
      const placementRes = sync.applyAIPatch({
        type: 'multi_patch',
        newObjects: [
          {
            id: 'obj_place_bg',
            name: '우주배경',
            officialSpriteName: '우주',
            isBackground: true,
            x: 0,
            y: 0,
          },
          {
            id: 'obj_place_ship',
            name: '플레이어우주선',
            officialSpriteName: '우주선',
            code: 'def when_start():\n    xy(0, -90)\n    set_size(60)\n    show()',
          },
          {
            id: 'obj_place_auto',
            name: '자동배치아이템',
            officialSpriteName: '별',
            size: 40,
          },
        ],
        summary: '배경 480x270 풀사이즈 및 스프라이트 정밀 배치/크기 검증',
      });

      const placedProject = entry.exportProject();
      const bgObj = placedProject.objects.find((o: any) => o.id === 'obj_place_bg');
      const shipObj = placedProject.objects.find((o: any) => o.id === 'obj_place_ship');
      const autoObj = placedProject.objects.find((o: any) => o.id === 'obj_place_auto');
      const bgW = (bgObj?.entity?.width || 0) * Math.abs(bgObj?.entity?.scaleX || 0);
      const bgH = (bgObj?.entity?.height || 0) * Math.abs(bgObj?.entity?.scaleY || 0);
      const shipAvgSize =
        ((shipObj?.entity?.width || 0) * Math.abs(shipObj?.entity?.scaleX || 0) +
          (shipObj?.entity?.height || 0) * Math.abs(shipObj?.entity?.scaleY || 0)) /
        2;

      // Switch back to Scene 2 for final screenshot consistency
      const scene2 = entry.scene?.scenes_?.find((s: any) => s.id === 'scene_2');
      if (scene2) entry.scene.selectScene(scene2);

      return {
        success: patchResult.success && placementRes.success,
        s2SceneId: s2Obj?.scene,
        s3SceneId: s3Obj?.scene,
        s2HasScene2Code: s2Script.includes('2번째 장면 패치 완료!') && s2Script.includes('77'),
        s3HasScene3Code: s3Script.includes('여기는 3번째 장면 보스전!') && !s3Script.includes('2번째 장면 패치 완료!'),
        bgCoverageOk: Math.abs(bgW - 480) < 2 && Math.abs(bgH - 270) < 2,
        shipPlacedFromCodeOk: shipObj?.entity?.x === 0 && shipObj?.entity?.y === -90 && Math.abs(shipAvgSize - 60) < 2,
        autoPlacedNonOriginOk: !!(autoObj && (autoObj.entity?.x !== 0 || autoObj.entity?.y !== 0)),
      };
    });

    console.log('  ✓ 3-Scene isolation & sprite placement verification:', multiSceneVerify);
    if (
      !multiSceneVerify.success ||
      multiSceneVerify.s2SceneId === multiSceneVerify.s3SceneId ||
      !multiSceneVerify.s2HasScene2Code ||
      !multiSceneVerify.s3HasScene3Code ||
      !multiSceneVerify.bgCoverageOk ||
      !multiSceneVerify.shipPlacedFromCodeOk ||
      !multiSceneVerify.autoPlacedNonOriginOk
    ) {
      throw new Error(`FAILED: Scene isolation or sprite placement verification failed! Result: ${JSON.stringify(multiSceneVerify)}`);
    }
    console.log('  🎉 Verified: Scene 2 and Scene 3 objects & scripts are 100% isolated in their respective scenes!');

    // =========================================================================
    // [11/14] BUG 1 REGRESSION: 0-OBJECT PROJECT + 24-OBJECT MULTI_PATCH WITH DELETED IDS
    // =========================================================================
    console.log('>>> [11/14] Testing Bug 1 Regression (0-object project + deletedObjectIds + 24 objects across 3 scenes)...');
    const dressUpPayload = {
      action: 'multi_patch',
      deletedObjectIds: ['7y0y'],
      newScenes: [
        { id: '7dwq', name: '시작화면' },
        { id: 'scene_2', name: '옷입히기 게임' },
        { id: 'scene_3', name: '스토리 진행' },
      ],
      variables: [
        { id: 'var_crown', name: '왕관착용', value: 0 },
        { id: 'var_glasses', name: '안경착용', value: 0 },
        { id: 'var_ribbon', name: '리본착용', value: 0 },
        { id: 'var_bag', name: '가방착용', value: 0 },
        { id: 'var_score', name: '코디점수', value: 0 },
        { id: 'var_stage', name: '스토리단계', value: 0 },
      ],
      messages: [
        { id: 'msg_change', name: '코디변경' },
        { id: 'msg_reset', name: '초기화' },
        { id: 'msg_story', name: '스토리진행' },
      ],
      newObjects: [
        // Scene 1 (5 objects)
        { id: 'obj_s1_bg', name: '공원 배경', sceneId: '7dwq', isBackground: true, officialSpriteName: '공원' },
        { id: 'obj_s1_title', name: '게임 제목', sceneId: '7dwq', objectType: 'textBox', text: '마법 무도회 옷 입히기', x: 0, y: 95, size: 100 },
        { id: 'obj_s1_hero', name: '소녀 주인공', sceneId: '7dwq', officialSpriteName: '소녀', x: -115, y: -20, size: 85, code: 'def when_start():\n    say_t("안녕! 무도회에 갈 옷을 골라줘!", 2)' },
        { id: 'obj_s1_guide', name: '초대장 안내', sceneId: '7dwq', objectType: 'textBox', text: '시작 버튼을 눌러주세요', x: 95, y: 15, size: 75 },
        { id: 'obj_s1_start_btn', name: '시작 버튼', sceneId: '7dwq', officialSpriteName: '버튼', x: 95, y: -55, size: 80, code: 'def when_click():\n    start_scene("scene_2")' },
        // Scene 2 (9 objects)
        { id: 'obj_s2_bg', name: '드레스룸 배경', sceneId: 'scene_2', isBackground: true, officialSpriteName: '방' },
        { id: 'obj_s2_hud', name: '코디 안내판', sceneId: 'scene_2', objectType: 'textBox', text: '코디 점수: 0', x: 0, y: 105, size: 80, code: 'def when_scene_start():\n    text_write(join("코디점수: ", get("코디점수")))' },
        { id: 'obj_s2_hero', name: '코디 소녀', sceneId: 'scene_2', officialSpriteName: '소녀', x: -120, y: -15, size: 95 },
        { id: 'obj_s2_crown', name: '왕관 아이템', sceneId: 'scene_2', officialSpriteName: '왕관', x: 65, y: 35, size: 42, code: 'def when_click():\n    왕관착용 = 1\n    코디점수 += 25\n    cast("코디변경")' },
        { id: 'obj_s2_glasses', name: '안경 아이템', sceneId: 'scene_2', officialSpriteName: '안경', x: 155, y: 35, size: 38, code: 'def when_click():\n    안경착용 = 1\n    코디점수 += 25\n    cast("코디변경")' },
        { id: 'obj_s2_ribbon', name: '리본 아이템', sceneId: 'scene_2', officialSpriteName: '리본', x: 65, y: -30, size: 38, code: 'def when_click():\n    리본착용 = 1\n    코디점수 += 25\n    cast("코디변경")' },
        { id: 'obj_s2_bag', name: '가방 아이템', sceneId: 'scene_2', officialSpriteName: '가방', x: 155, y: -30, size: 42, code: 'def when_click():\n    가방착용 = 1\n    코디점수 += 25\n    cast("코디변경")' },
        { id: 'obj_s2_reset_btn', name: '다시 입히기 버튼', sceneId: 'scene_2', objectType: 'textBox', text: '다시 입히기', x: -120, y: -98, size: 65, code: 'def when_click():\n    cast("초기화")' },
        { id: 'obj_s2_done_btn', name: '코디 완료 버튼', sceneId: 'scene_2', objectType: 'textBox', text: '코디 완료! 스토리 보기', x: 110, y: -98, size: 78, code: 'def when_click():\n    start_scene("scene_3")' },
        // Scene 3 (10 objects)
        { id: 'obj_s3_bg', name: '무도회 성 배경', sceneId: 'scene_3', isBackground: true, officialSpriteName: '성' },
        { id: 'obj_s3_story_box', name: '스토리 자막', sceneId: 'scene_3', objectType: 'textBox', text: '성 무도회장에 도착했다!', x: 0, y: 102, size: 90 },
        { id: 'obj_s3_hero', name: '스토리 소녀', sceneId: 'scene_3', officialSpriteName: '소녀', x: -115, y: -18, size: 90 },
        { id: 'obj_s3_crown', name: '착용 왕관', sceneId: 'scene_3', officialSpriteName: '왕관', x: -115, y: 28, size: 40, code: 'def when_scene_start():\n    if get("왕관착용") == 1:\n        show()\n    else:\n        hide()' },
        { id: 'obj_s3_glasses', name: '착용 안경', sceneId: 'scene_3', officialSpriteName: '안경', x: -115, y: 3, size: 36, code: 'def when_scene_start():\n    if get("안경착용") == 1:\n        show()\n    else:\n        hide()' },
        { id: 'obj_s3_ribbon', name: '착용 리본', sceneId: 'scene_3', officialSpriteName: '리본', x: -115, y: -18, size: 36, code: 'def when_scene_start():\n    if get("리본착용") == 1:\n        show()\n    else:\n        hide()' },
        { id: 'obj_s3_bag', name: '착용 가방', sceneId: 'scene_3', officialSpriteName: '가방', x: -75, y: -30, size: 40, code: 'def when_scene_start():\n    if get("가방착용") == 1:\n        show()\n    else:\n        hide()' },
        { id: 'obj_s3_npc', name: '성 마법사', sceneId: 'scene_3', officialSpriteName: '마법사', x: 115, y: -18, size: 90, code: 'def when_signal("스토리진행"):\n    say_t("멋진 코디구나!", 2)' },
        { id: 'obj_s3_replay_btn', name: '다시 꾸미기 버튼', sceneId: 'scene_3', objectType: 'textBox', text: '다시 꾸미기', x: -130, y: -98, size: 68, code: 'def when_click():\n    start_scene("scene_2")' },
        { id: 'obj_s3_next_btn', name: '다음 이야기 버튼', sceneId: 'scene_3', objectType: 'textBox', text: '다음 이야기', x: 130, y: -98, size: 72, code: 'def when_click():\n    스토리단계 += 1\n    cast("스토리진행")' },
      ],
      summary: '3개 장면 24개 오브젝트 옷 입히기 게임 생성',
    };

    const parsedDressUpPatch = parseAIPatchFromResponse(
      `<thinking>설계 완료</thinking>\n\n\`\`\`json\n${JSON.stringify(dressUpPayload)}\n\`\`\``,
      ''
    );

    if (
      !parsedDressUpPatch ||
      parsedDressUpPatch.type !== 'multi_patch' ||
      parsedDressUpPatch.newObjects?.length !== 24 ||
      parsedDressUpPatch.variables?.length !== 6 ||
      parsedDressUpPatch.messages?.length !== 3
    ) {
      throw new Error(
        `FAILED Bug 1 Parser check: got type=${parsedDressUpPatch?.type}, objects=${parsedDressUpPatch?.newObjects?.length}, vars=${parsedDressUpPatch?.variables?.length}, msgs=${parsedDressUpPatch?.messages?.length}`
      );
    }

    const emptyStartVerify = await page.evaluate((patch: any) => {
      const sync = (window as any).__vibentrySyncEngine;
      const entry = (window as any).Entry;

      // Clear all objects and extra scenes to simulate starting from an empty 0-object project
      while (entry.scene.scenes_.length > 1) {
        entry.scene.removeScene(entry.scene.scenes_[entry.scene.scenes_.length - 1]);
      }
      while (entry.container.objects_.length > 0) {
        entry.container.removeObject(entry.container.objects_[0]);
      }

      const emptySynced = sync.syncFromGUI();
      const applyRes = sync.applyAIPatch(patch);

      const exported = entry.exportProject();
      const scenes = entry.scene.scenes_ || [];
      const sceneCounts = scenes.map((sc: any) => ({
        id: sc.id,
        name: sc.name,
        count: (exported?.objects || []).filter((o: any) => o.scene === sc.id).length,
      }));
      const textBoxCount = (exported?.objects || []).filter((o: any) => o.objectType === 'textBox').length;
      return {
        emptySyncedNotNull: Boolean(emptySynced && Array.isArray(emptySynced.objects) && emptySynced.objects.length === 0),
        applySuccess: applyRes.success,
        applyError: applyRes.error,
        totalScenes: scenes.length,
        totalObjects: exported?.objects?.length || 0,
        sceneCounts,
        varsCount: entry.variableContainer?.variables_?.length || 0,
        msgsCount: entry.variableContainer?.messages_?.length || 0,
        textBoxCount,
        selectedSceneName: entry.scene?.selectedScene?.name,
      };
    }, parsedDressUpPatch as any);

    console.log('  ✓ 0-object -> 24-object multi_patch verification:', emptyStartVerify);
    if (
      !emptyStartVerify.emptySyncedNotNull ||
      !emptyStartVerify.applySuccess ||
      emptyStartVerify.totalScenes !== 3 ||
      emptyStartVerify.totalObjects !== 24 ||
      emptyStartVerify.sceneCounts.some((sc: any) => sc.count === 0) ||
      emptyStartVerify.varsCount < 6 ||
      emptyStartVerify.msgsCount < 3 ||
      emptyStartVerify.textBoxCount < 8
    ) {
      throw new Error(`FAILED Bug 1 Engine check: ${JSON.stringify(emptyStartVerify)}`);
    }
    console.log('  🎉 Verified Bug 1 fix: 0-object project synced cleanly and applied all 24 objects across all 3 scenes!');

    // =========================================================================
    // [12/14] BUG 2 REGRESSION: MULTI-TURN GEMINI CHAT (2ND PROMPT + MULTI-PART THOUGHTS)
    // =========================================================================
    console.log('>>> [12/14] Testing Bug 2 Regression (Turn 1 -> Turn 2 multi-turn response & Gemini parts extraction)...');
    const capturedGeminiBodies: any[] = [];
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const reqUrl = route.request().url();
      const method = route.request().method();
      if (reqUrl.includes('/cachedContents')) {
        if (method === 'GET') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cachedContents: [] }) });
          return;
        }
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'cache skipped in test' } }),
        });
        return;
      }
      if (method === 'GET' && reqUrl.includes('/v1beta/models')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
        });
        return;
      }
      if (reqUrl.includes(':generateContent') || reqUrl.includes(':streamGenerateContent')) {
        const body = route.request().postDataJSON();
        capturedGeminiBodies.push(body);
        const turnNum = capturedGeminiBodies.length;
        const sseEvents =
          turnNum === 1
            ? [
                { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: '1턴 내부 추론' }] } }] },
                {
                  candidates: [
                    {
                      content: {
                        role: 'model',
                        parts: [{ text: '1턴 응답이 정상 도착했습니다.\n\n```json\n{"action":"partial_patch","summary":"1턴 완료"}\n```' }],
                      },
                      finishReason: 'STOP',
                    },
                  ],
                  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, totalTokenCount: 140 },
                },
              ]
            : [
                { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: '2턴 내부 추론' }] } }] },
                {
                  candidates: [
                    {
                      content: { role: 'model', parts: [{ text: '2턴 후속 응답도 정상 도착했습니다!' }] },
                      finishReason: 'STOP',
                    },
                  ],
                  usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 30, totalTokenCount: 170 },
                },
              ];
        const sseBody = sseEvents.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: sseBody,
        });
        return;
      }
      await route.continue();
    });

    // Configure Gemini settings via UI so Turn 1 and Turn 2 go through real Gemini handler
    await settingsBtn.click();
    await page.waitForTimeout(250);
    await providerSelect.selectOption('gemini');
    const apiKeyInput = page.locator('input[placeholder*="AIza"], input[type="password"]').first();
    await apiKeyInput.fill('AIzaMockTestKeyForE2E123');
    await customModelInput.first().fill('gemini-2.5-flash');
    await settingsBtn.click();
    await page.waitForTimeout(250);

    const chatInput = page.locator('textarea[placeholder*="엔트리봇"]').first();
    const sendBtn = page.locator('button[title*="프롬프트 전송"]').first();

    // Send Turn 1
    await chatInput.fill('첫 번째 테스트 질문입니다');
    await sendBtn.click();
    await page.locator('text=1턴 응답이 정상 도착했습니다.').waitFor({ state: 'visible', timeout: 8000 });

    // Send Turn 2 immediately after Turn 1
    await chatInput.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => {
      const ta = document.querySelector('textarea') as HTMLTextAreaElement | null;
      return Boolean(ta && !ta.disabled);
    });
    await chatInput.fill('두 번째 후속 질문입니다');
    await sendBtn.click();
    await page.locator('text=2턴 후속 응답도 정상 도착했습니다!').waitFor({ state: 'visible', timeout: 8000 });

    await page.unroute('https://generativelanguage.googleapis.com/**');

    if (
      capturedGeminiBodies.length !== 2 ||
      !Array.isArray(capturedGeminiBodies[1]?.contents) ||
      capturedGeminiBodies[1].contents.length < 3 ||
      capturedGeminiBodies[1].contents[capturedGeminiBodies[1].contents.length - 1]?.role !== 'user'
    ) {
      throw new Error(
        `FAILED Bug 2 Multi-turn check: turns=${capturedGeminiBodies.length}, turn2Roles=${JSON.stringify(
          capturedGeminiBodies[1]?.contents?.map((c: any) => c.role)
        )}`
      );
    }
    console.log(
      '  ✓ Verified Bug 2 fix: Turn 1 & Turn 2 multi-part Gemini replies received! Turn 2 history roles:',
      capturedGeminiBodies[1].contents.map((c: any) => c.role)
    );

    // =========================================================================
    // [13/14] BUG 3 REGRESSION: CHAT COLLAPSE RESIZES ENTRY WORKSPACE & TRASHCAN
    // =========================================================================
    console.log('>>> [13/14] Testing Bug 3 Regression (Chat sidebar collapse/reopen resizes EntryJS & trashcan)...');
    const readWorkspaceMetrics = () =>
      page.evaluate(() => {
        const entry = (window as any).Entry;
        const svg = document.querySelector('svg.entryBoard');
        const rect = svg?.getBoundingClientRect();
        const trashcan = entry?.playground?.mainWorkspace?.trashcan;
        const trashRect = trashcan?.svgGroup?.getBoundingClientRect?.();
        return {
          svgWidth: Math.round(rect?.width || 0),
          trashX: typeof trashcan?._x === 'number' ? Math.round(trashcan._x) : null,
          trashDomLeft: trashRect ? Math.round(trashRect.left) : null,
        };
      });

    const beforeMetrics = await readWorkspaceMetrics();

    // Blur textarea and collapse sidebar via Ctrl+J (works cleanly across viewport states)
    await page.keyboard.press('Escape');
    await chatInput.evaluate((el) => (el as HTMLTextAreaElement).blur());
    await page.keyboard.press('Control+j');
    await page.waitForTimeout(350);

    const collapsedMetrics = await readWorkspaceMetrics();

    // Reopen AI sidebar via floating reopen button
    const reopenBtn = page.locator('button[title*="AI 어시스턴트 열기"]').first();
    await reopenBtn.waitFor({ state: 'visible', timeout: 3000 });
    await reopenBtn.click();
    await page.waitForTimeout(350);

    const reopenedMetrics = await readWorkspaceMetrics();

    console.log('  ✓ Workspace & Trashcan X resize metrics:', {
      before: beforeMetrics,
      collapsed: collapsedMetrics,
      reopened: reopenedMetrics,
    });
    if (
      collapsedMetrics.svgWidth <= beforeMetrics.svgWidth + 200 ||
      collapsedMetrics.trashX === null ||
      beforeMetrics.trashX === null ||
      collapsedMetrics.trashX <= beforeMetrics.trashX + 200 ||
      collapsedMetrics.trashDomLeft === null ||
      beforeMetrics.trashDomLeft === null ||
      collapsedMetrics.trashDomLeft <= beforeMetrics.trashDomLeft + 200 ||
      reopenedMetrics.trashX === null ||
      reopenedMetrics.trashX >= collapsedMetrics.trashX - 200
    ) {
      throw new Error(
        `FAILED Bug 3 Resize check: before=${JSON.stringify(beforeMetrics)}, collapsed=${JSON.stringify(
          collapsedMetrics
        )}, reopened=${JSON.stringify(reopenedMetrics)}`
      );
    }
    console.log('  🎉 Verified Bug 3 fix: Collapsing/reopening AI chat resizes EntryJS board and moves FieldTrashcan!');

    // =========================================================================
    // [14/14] CAPTURING FINAL VISUAL SCREENSHOT
    // =========================================================================
    console.log('>>> [14/14] Capturing final visual screenshot...');
    const screenshotBuffer = await page.screenshot({ fullPage: true });

    const targetPaths = [
      '/home/plaaat0102/.gemini/antigravity-cli/brain/6f32e7e5-b1e0-4d7b-a8e3-12d64627158d/viventry-vibe-coded.png',
      '/home/plaaat0102/.gemini/antigravity-cli/brain/7e4bb1c2-2a3b-4539-9d76-46eb4c02fe4b/viventry-vibe-coded.png',
      '/home/plaaat0102/workspace/projects/vibentry/vibentry-vibe-coded.png',
      '/home/plaaat0102/workspace/projects/vibentry/viventry-vibe-coded.png',
      '/tmp/viventry-vibe-coded.png',
    ];

    for (const p of targetPaths) {
      try {
        const dir = path.dirname(p);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(p, screenshotBuffer);
        console.log(`  ✓ Screenshot saved: ${p}`);
      } catch (err: any) {
        // Continue to other destinations if a sandbox restricted directory fails
      }
    }

    // =========================================================================
    // [15/18] REVERSE-COMPILATION CONTEXT & DRY-RUN VALIDATOR (4 FATAL CHECKS)
    // =========================================================================
    console.log('>>> [15/18] Testing Reverse-Compilation Context & Dry-Run Validator...');
    const sampleAstForDecompile = compilePythonDslToEntryAST(
      `def when_start():
    점수 = 0
    for i in range(4):
        move_x(10)
    if 점수 == 0:
        say_t("안녕", 1)
    else:
        hide()`,
      { variables: [{ id: 'var_score_15', name: '점수' }] }
    );
    const decompiledDsl = decompileEntryScriptToDsl(sampleAstForDecompile, {
      variables: [{ id: 'var_score_15', name: '점수' }],
    });
    if (
      !decompiledDsl.includes('def when_start():') ||
      !decompiledDsl.includes('점수 = 0') ||
      !decompiledDsl.includes('for i in range(4):') ||
      !decompiledDsl.includes('move_x(10)')
    ) {
      throw new Error(`FAILED Suite 15 decompile check: ${decompiledDsl}`);
    }

    const manyObjectsProject: any = {
      name: '다중 오브젝트 요약 테스트',
      scenes: [{ id: 's1', name: '장면 1' }],
      variables: [{ id: 'var_score_15', name: '점수', value: 0, variableType: 'variable', visible: true, x: 0, y: 0 }],
      messages: [],
      functions: [],
      objects: Array.from({ length: 12 }, (_, idx) => ({
        id: `obj_many_${idx}`,
        name: `오브젝트_${idx}`,
        objectType: 'sprite',
        scene: 's1',
        script: sampleAstForDecompile,
      })),
    };
    const compactSummaryStr = buildCompactProjectSummaryText(manyObjectsProject, 'obj_many_5');
    const compactSummaryObj = JSON.parse(compactSummaryStr);
    const focusedEntry = compactSummaryObj.objects.find((o: any) => o.id === 'obj_many_5');
    const compressedTailEntry = compactSummaryObj.objects.find((o: any) => o.id === 'obj_many_11');
    if (
      !focusedEntry?.isSelected ||
      typeof focusedEntry?.scriptDsl !== 'string' ||
      !focusedEntry.scriptDsl.includes('move_x(10)') ||
      !compressedTailEntry?.scriptSummary
    ) {
      throw new Error(
        `FAILED Suite 15 compact summary check: focused=${JSON.stringify(focusedEntry)}, tail=${JSON.stringify(
          compressedTailEntry
        )}`
      );
    }

    // Dry-run check 1: JSON syntax error
    const dryJsonErr = validatePatchDryRun({
      rawResponse: '설명\n\n```json\n{"action":"partial_patch", broken\n```',
      patch: undefined,
      project: manyObjectsProject,
    });
    // Dry-run check 2: DSL syntax error
    const dryDslErr = validatePatchDryRun({
      patch: {
        type: 'partial_patch',
        objectId: 'obj_many_0',
        code: 'def when_magic():\n    move_x(',
        summary: 'bad dsl',
      },
      project: manyObjectsProject,
    });
    // Dry-run check 3: AST schema unsupported block
    const dryAstErr = validatePatchDryRun({
      patch: {
        type: 'partial_patch',
        objectId: 'obj_many_0',
        targetScript: [[{ type: 'when_run_button_click', params: [null] }, { type: 'hallucinated_magic_block', params: [null] }]],
        summary: 'bad ast',
      },
      project: manyObjectsProject,
    });
    // Dry-run check 4: Undeclared variable, signal, list, scene
    const dryUndeclaredErr = validatePatchDryRun({
      patch: {
        type: 'partial_patch',
        objectId: 'obj_many_0',
        sceneId: 'scene_99',
        targetScript: [
          [
            { type: 'when_run_button_click', params: [null] },
            { type: 'set_variable', params: ['var_ghost', '1', null] },
            { type: 'message_cast', params: ['msg_ghost', null] },
            { type: 'add_value_to_list', params: ['hi', 'list_ghost', null] },
            { type: 'start_scene', params: ['scene_99', null] },
          ],
        ],
        summary: 'undeclared refs',
      },
      project: manyObjectsProject,
    });
    // Dry-run check 5: Safe-zone violation (480x270 safe zone is x: -200..200, y: -105..105)
    const drySafeZoneErr = validatePatchDryRun({
      patch: {
        type: 'add_object',
        newObjects: [
          {
            id: 'obj_oob',
            name: '이탈캐릭터',
            x: 320,
            y: -180,
          },
        ],
        summary: 'out of bounds',
      },
      project: manyObjectsProject,
    });
    // Dry-run check 6: Valid patch
    const dryValidOk = validatePatchDryRun({
      patch: {
        type: 'partial_patch',
        objectId: 'obj_many_0',
        variables: [{ id: 'var_new_ok', name: '새점수', value: 0 }],
        x: 120,
        y: -40,
        code: 'def when_start():\n    xy(120, -40)\n    새점수 = 0\n    for i in range(4):\n        move_x(10)',
        summary: 'valid patch',
      },
      project: manyObjectsProject,
    });

    if (
      dryJsonErr.isValid ||
      !dryJsonErr.fatalErrors.some((e) => e.category === 'json_parse') ||
      dryDslErr.isValid ||
      !dryDslErr.fatalErrors.some((e) => e.category === 'dsl_parse') ||
      dryAstErr.isValid ||
      !dryAstErr.fatalErrors.some((e) => e.category === 'ast_schema') ||
      dryUndeclaredErr.isValid ||
      dryUndeclaredErr.fatalErrors.filter((e) => e.category === 'undeclared_ref').length < 4 ||
      drySafeZoneErr.isValid ||
      !drySafeZoneErr.fatalErrors.some((e) => e.category === 'safe_zone') ||
      !dryValidOk.isValid
    ) {
      throw new Error(
        `FAILED Suite 15 dry-run checks: json=${dryJsonErr.isValid}, dsl=${dryDslErr.isValid}, ast=${dryAstErr.isValid}, ref=${dryUndeclaredErr.fatalErrors.length}, safe=${drySafeZoneErr.isValid}, ok=${dryValidOk.isValid}`
      );
    }
    console.log('  ✓ Verified reverse-compiled DSL context & all 4 Dry-Run validation gates!');

    // =========================================================================
    // [16/18] SELF-REPAIR LOOP E2E (GEMINI SSE MOCK WITH BROKEN 1ST ATTEMPT)
    // =========================================================================
    console.log('>>> [16/18] Testing Automatic Self-Repair Loop & LearningGuide Rendering...');
    const selfRepairBodies: any[] = [];
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const reqUrl = route.request().url();
      const method = route.request().method();
      if (reqUrl.includes('/cachedContents')) {
        if (method === 'GET') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cachedContents: [] }) });
          return;
        }
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'cache skipped in self-repair test' } }),
        });
        return;
      }
      if (reqUrl.includes(':generateContent') || reqUrl.includes(':streamGenerateContent')) {
        const body = route.request().postDataJSON();
        selfRepairBodies.push(body);
        const attemptNum = selfRepairBodies.length;

        if (attemptNum === 1) {
          // Intentionally emit fatal safe_zone + undeclared_ref errors on attempt 1
          const brokenPayload = {
            action: 'multi_patch',
            newObjects: [
              {
                id: 'obj_repair_star',
                name: '수리별',
                officialSpriteName: '별',
                x: 340,
                y: -170,
                code: 'def when_start():\n    xy(340, -170)\n    미선언변수 += 1',
              },
            ],
            summary: '오류 있는 별 생성',
          };
          const sse = `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: `별을 만들게요.\n\n\`\`\`json\n${JSON.stringify(brokenPayload)}\n\`\`\`` }],
                },
                finishReason: 'STOP',
              },
            ],
          })}\n\n`;
          await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: sse });
          return;
        }

        // Slight delay on attempt 2 so UI status banner can be observed reliably
        await new Promise((r) => setTimeout(r, 350));
        const fixedPayload = {
          action: 'multi_patch',
          variables: [{ id: 'var_repair_score', name: '별점수', value: 0 }],
          newObjects: [
            {
              id: 'obj_repair_star',
              name: '수리별',
              officialSpriteName: '별',
              x: 130,
              y: 35,
              size: 40,
              code: 'def when_start():\n    xy(130, 35)\n    set_size(40)\n    별점수 = 0\n    while True:\n        rotate(5)',
            },
          ],
          learningGuide: {
            concepts: ['순차', '반복', '변수'],
            algorithmSteps: [
              '수리별을 안전 영역 (130, 35)에 놓아요.',
              '별점수 변수를 0으로 정한 뒤 계속 돌게 해요.',
            ],
            whyThisWorks: '변수를 먼저 만들고 안전 영역 안에 배치해야 화면 안에서 정상 동작해요.',
            tryYourselfMission: '회전 각도 5를 15로 바꾸어 보세요!',
          },
          summary: '자동 수정된 별 오브젝트 생성',
        };
        const sseFixed = `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    text: `<thinking>\n[1. 요구사항 분석]\n- 별 오브젝트와 점수 변수를 안전하게 배치합니다.\n</thinking>\n\n안전하게 고쳐서 **수리별**을 추가했어요!\n\n\`\`\`json\n${JSON.stringify(
                      fixedPayload
                    )}\n\`\`\``,
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        })}\n\n`;
        await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: sseFixed });
        return;
      }
      await route.continue();
    });

    await page.locator('[data-testid="mode-btn-learn"]').click();
    await page.waitForFunction(() => {
      const ta = document.querySelector('textarea') as HTMLTextAreaElement | null;
      return Boolean(ta && !ta.disabled);
    });
    await chatInput.fill('안전한 별 오브젝트 하나 추가해줘');
    await sendBtn.click();

    await page.locator('[data-testid="self-repair-status"]').waitFor({ state: 'visible', timeout: 8000 });
    const statusBannerText = await page.locator('[data-testid="self-repair-status"]').innerText();
    if (!statusBannerText.includes('블록에 오류가 있는지 확인하고 자동으로 고치는 중...')) {
      throw new Error(`FAILED Suite 16 status banner mismatch: ${statusBannerText}`);
    }

    await page.locator('text=자동 수정된 별 오브젝트 생성').waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('text=알고리즘 풀이 노트').last().waitFor({ state: 'visible', timeout: 5000 });
    await page.unroute('https://generativelanguage.googleapis.com/**');

    const lastFeedbackSent = JSON.stringify(selfRepairBodies[1]?.contents || []);
    if (
      selfRepairBodies.length !== 2 ||
      !lastFeedbackSent.includes('드라이런 사전 검증 오류 보고') ||
      !lastFeedbackSent.includes('safe_zone') ||
      !lastFeedbackSent.includes('undeclared_ref')
    ) {
      throw new Error(
        `FAILED Suite 16 repair request check: calls=${selfRepairBodies.length}, feedback=${lastFeedbackSent.slice(0, 400)}`
      );
    }
    console.log('  ✓ Verified Self-Repair loop (status banner + error feedback retry + LearningGuide)!');

    // =========================================================================
    // [17/18] NO-API-KEY 체험 모드 + 3 MODES + 3 STARTER CARDS + 1-CLICK UNDO
    // =========================================================================
    console.log('>>> [17/18] Testing No-API-Key Experience Mode, 3 Modes, Starter Cards & 1-Click Undo...');
    // Clear API key via settings to enter No-API-Key 체험 모드
    await settingsBtn.click();
    await page.waitForTimeout(200);
    const apiKeyField = page.locator('input[type="password"]').first();
    await apiKeyField.fill('');
    await settingsBtn.click();
    await page.waitForTimeout(200);

    const statusBadgeText = await page.locator('[data-testid="connection-status-badge"]').innerText();
    if (!statusBadgeText.includes('체험 모드 · API 키 없이 실행 중')) {
      throw new Error(`FAILED Suite 17 badge check: got "${statusBadgeText}"`);
    }

    // Reset workspace to a clean 1-object default project and clear chat to expose starter cards
    await page.evaluate(() => {
      const entry = (window as any).Entry;
      const sync = (window as any).__vibentrySyncEngine;
      entry.clearProject();
      entry.loadProject();
      sync.syncFromGUI();
    });

    const resetChatBtn = page.locator('button[title="대화 초기화"]').first();
    await resetChatBtn.click();
    await page.locator('[data-testid="starter-cards"]').waitFor({ state: 'visible', timeout: 5000 });

    // 17-1: Card 1 ([순차·반복] 도형 그리기 -> Learn Mode + Undo)
    await page.locator('[data-testid="starter-pattern"]').click();
    await page.locator('text=알고리즘 풀이 노트').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('button:has-text("이 적용 되돌리기")').first().waitFor({ state: 'visible', timeout: 5000 });

    const patternAppliedCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const bot = entry.exportProject()?.objects?.[0];
      const str = JSON.stringify(bot?.script || []);
      return (
        str.includes('start_drawing') &&
        str.includes('repeat_basic') &&
        Number(bot?.entity?.x) === -45 &&
        Number(bot?.entity?.y) === 45
      );
    });
    if (!patternAppliedCheck) {
      throw new Error('FAILED Suite 17 Card 1: start_drawing/repeat_basic or centered (-45, 45) start not found in EntryJS script!');
    }

    // 1-Click Undo on Card 1
    await page.locator('button:has-text("이 적용 되돌리기")').first().click();
    await page.locator('text=되돌리기 완료').first().waitFor({ state: 'visible', timeout: 5000 });
    const patternRevertedCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const bot = entry.exportProject()?.objects?.[0];
      const str = JSON.stringify(bot?.script || []);
      return !str.includes('start_drawing');
    });
    if (!patternRevertedCheck) {
      throw new Error('FAILED Suite 17 Card 1 Undo: start_drawing still present after undo!');
    }
    console.log('  ✓ Verified Card 1 ([순차·반복] 도형 그리기), LearningGuide & 1-click Undo!');

    // 17-2: Card 2 ([선택·변수] 퀴즈 게임 뼈대 -> Scaffold Mode + Undo)
    await resetChatBtn.click();
    await page.locator('[data-testid="starter-quiz"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-testid="starter-quiz"]').click();
    await page.locator('text=알고리즘 풀이 노트').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('button:has-text("이 적용 되돌리기")').first().waitFor({ state: 'visible', timeout: 5000 });

    const quizModePressed = await page.locator('[data-testid="mode-btn-scaffold"]').getAttribute('aria-pressed');
    const quizAppliedCheck = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const proj = entry.exportProject();
      const hasBg = proj.objects.some((o: any) => o.name.includes('배경'));
      const hasTitleBox = proj.objects.some((o: any) => o.objectType === 'textBox');
      const hasScoreVar = proj.variables.some((v: any) => v.name === '점수');
      return { totalObjects: proj.objects.length, hasBg, hasTitleBox, hasScoreVar };
    });
    if (quizModePressed !== 'true' || !quizAppliedCheck.hasBg || !quizAppliedCheck.hasTitleBox || !quizAppliedCheck.hasScoreVar) {
      throw new Error(`FAILED Suite 17 Card 2: mode=${quizModePressed}, check=${JSON.stringify(quizAppliedCheck)}`);
    }

    // Undo Card 2 and verify object count returns to 1
    await page.locator('button:has-text("이 적용 되돌리기")').first().click();
    await page.locator('text=되돌리기 완료').first().waitFor({ state: 'visible', timeout: 5000 });
    const quizRevertedCount = await page.evaluate(() => (window as any).Entry.exportProject()?.objects?.length || 0);
    if (quizRevertedCount !== 1) {
      throw new Error(`FAILED Suite 17 Card 2 Undo: expected 1 object after undo, got ${quizRevertedCount}`);
    }
    console.log('  ✓ Verified Card 2 ([선택·변수] 퀴즈 뼈대), Scaffold Mode & 1-click Undo!');

    // 17-3: Card 3 ([디버깅·문제해결] -> Debug Coach Mode: no auto-overwrite, manual apply + undo)
    await page.evaluate(() => {
      const entry = (window as any).Entry;
      const sync = (window as any).__vibentrySyncEngine;
      const bot = entry.container.getCurrentObjects()[0];
      // Inject a classic beginner bug: move_x without loop
      bot.script = new entry.Code([[{ type: 'when_run_button_click', params: [null], x: 40, y: 50 }, { type: 'move_x', params: [10, null] }]], bot);
      entry.playground.injectCode();
      sync.syncFromGUI();
    });

    await resetChatBtn.click();
    await page.locator('[data-testid="starter-debug"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-testid="starter-debug"]').click();
    await page.locator('button:has-text("수정 예시 적용해보기")').waitFor({ state: 'visible', timeout: 10000 });

    const debugModePressed = await page.locator('[data-testid="mode-btn-debug"]').getAttribute('aria-pressed');
    const debugNotOverwritten = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const bot = entry.exportProject()?.objects?.[0];
      const str = JSON.stringify(bot?.script || []);
      return str.includes('move_x') && !str.includes('repeat_inf');
    });
    if (debugModePressed !== 'true' || !debugNotOverwritten) {
      throw new Error(`FAILED Suite 17 Card 3: mode=${debugModePressed}, notOverwritten=${debugNotOverwritten}`);
    }

    // Student clicks manual apply button -> applies fix, then can undo
    await page.locator('button:has-text("수정 예시 적용해보기")').click();
    await page.locator('button:has-text("이 적용 되돌리기")').first().waitFor({ state: 'visible', timeout: 5000 });
    const debugManualApplied = await page.evaluate(() => {
      const entry = (window as any).Entry;
      const bot = entry.exportProject()?.objects?.[0];
      return JSON.stringify(bot?.script || []).includes('repeat_inf');
    });
    if (!debugManualApplied) {
      throw new Error('FAILED Suite 17 Card 3 manual apply: repeat_inf not applied!');
    }
    console.log('  ✓ Verified Card 3 ([디버깅·문제해결]), Debug Non-Overwrite & Manual Apply!');

    // =========================================================================
    // [18/18] SNAPSHOT STACK CAP (MAX 10) & ELEMENTARY JARGON AUDIT & CAPTURE
    // =========================================================================
    console.log('>>> [18/18] Testing Snapshot Stack Cap (<=10) & Elementary-Friendly UI Terms...');
    const snapshotCountAfter12 = await page.evaluate(() => {
      const store = (window as any).__vibentryStore;
      store.getState().clearProjectSnapshots();
      const proj = store.getState().currentProject;
      for (let i = 1; i <= 12; i++) {
        store.getState().pushProjectSnapshot({
          summary: `스냅샷 ${i}`,
          project: proj,
          selectedSceneId: store.getState().selectedSceneId,
          selectedObjectId: store.getState().selectedObjectId,
        });
      }
      const list = store.getState().projectSnapshots;
      return { length: list.length, firstSummary: list[0]?.summary, lastSummary: list[list.length - 1]?.summary };
    });
    if (
      snapshotCountAfter12.length !== 10 ||
      snapshotCountAfter12.firstSummary !== '스냅샷 3' ||
      snapshotCountAfter12.lastSummary !== '스냅샷 12'
    ) {
      throw new Error(`FAILED Suite 18 snapshot stack cap: ${JSON.stringify(snapshotCountAfter12)}`);
    }

    // Switch back to empty chat + run Card 1 so final showcase screenshot shows LearningGuide + Undo + clean UI
    await resetChatBtn.click();
    await page.locator('[data-testid="starter-pattern"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-testid="starter-pattern"]').click();
    await page.locator('text=알고리즘 풀이 노트').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('button:has-text("이 적용 되돌리기")').first().waitFor({ state: 'visible', timeout: 5000 });

    const chatPanelText = await page.locator('[data-testid="chat-panel"]').innerText();
    const leakedJargon = chatPanelText.match(/\b(AST|DSL|JSON|Patch|SSE|Thinking)\b/gi);
    if (leakedJargon && leakedJargon.length > 0) {
      throw new Error(`FAILED Suite 18 developer jargon audit: found ${JSON.stringify(leakedJargon)}`);
    }
    console.log('  ✓ Verified max 10 snapshot stack & 0 developer jargon leaked in default ChatPanel!');

    const eduScreenshotBuffer = await page.screenshot({ fullPage: true });
    const eduTargetPaths = [
      '/home/plaaat0102/workspace/projects/vibentry/vibentry-edu-verified.png',
      '/home/plaaat0102/.gemini/antigravity-cli/brain/3c270d44-7e25-4113-94cc-42850c13947b/vibentry-edu-verified.png',
    ];
    for (const p of eduTargetPaths) {
      try {
        const dir = path.dirname(p);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(p, eduScreenshotBuffer);
        console.log(`  ✓ Educational UI Screenshot saved: ${p}`);
      } catch {
        // ignore
      }
    }

    // =========================================================================
    // [19/19] Custom .ent Import -> Stage Render -> Re-export Binary Preservation & Save Modal
    // =========================================================================
    console.log('>>> [19/19] Testing .ent custom sprite import/export binary preservation & unsaved prompt...');
    const fflateMod = await import('fflate');
    const zlibMod = await import('node:zlib');
    const fmMod = await import('./src/lib/fileManager');
    const crc32Fn = (buf: Buffer): number => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      return (c ^ 0xffffffff) >>> 0;
    };
    const mkChunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      const t = Buffer.from(type, 'ascii');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32Fn(Buffer.concat([t, data])), 0);
      return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(4, 0);
    ihdr.writeUInt32BE(4, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const rawPixels = Buffer.alloc((1 + 4 * 4) * 4);
    for (let y = 0; y < 4; y++) {
      const rOff = y * 17;
      rawPixels[rOff] = 0;
      for (let x = 0; x < 4; x++) {
        rawPixels[rOff + 1 + x * 4] = 250;
        rawPixels[rOff + 1 + x * 4 + 1] = 204;
        rawPixels[rOff + 1 + x * 4 + 2] = 21;
        rawPixels[rOff + 1 + x * 4 + 3] = 255;
      }
    }
    const customPngBytes = new Uint8Array(
      Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        mkChunk('IHDR', ihdr),
        mkChunk('IDAT', zlibMod.deflateSync(rawPixels)),
        mkChunk('IEND', Buffer.alloc(0)),
      ])
    );
    const customSvgBytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#3b82f6"/></svg>'
    );
    const sampleEntJson = {
      id: 'e2e_ent_roundtrip',
      name: '커스텀스프라이트테스트',
      scenes: [{ id: 's_custom_1', name: '시작장면' }],
      objects: [
        {
          id: 'obj_c1',
          name: '커스텀아이콘',
          objectType: 'sprite',
          scene: 's_custom_1',
          rotateMethod: 'free',
          selectedPictureId: 'p_c1',
          entity: { x: 0, y: 0, regX: 2, regY: 2, scaleX: 1, scaleY: 1, rotation: 0, direction: 90, width: 4, height: 4, visible: true },
          script: [],
          sprite: {
            name: '커스텀아이콘',
            category: { main: 'other' },
            pictures: [
              { id: 'p_c1', name: '커스텀아이콘', filename: 'aa11bb22cc33dd44', imageType: 'png', dimension: { width: 4, height: 4 } },
            ],
            sounds: [],
          },
        },
        {
          id: 'obj_c2',
          name: '커스텀배경SVG',
          objectType: 'sprite',
          scene: 's_custom_1',
          rotateMethod: 'free',
          selectedPictureId: 'p_c2',
          entity: { x: 0, y: 0, regX: 12, regY: 12, scaleX: 1, scaleY: 1, rotation: 0, direction: 90, width: 24, height: 24, visible: true },
          script: [],
          sprite: {
            name: '커스텀배경SVG',
            category: { main: 'background' },
            pictures: [
              { id: 'p_c2', name: '커스텀배경SVG', filename: 'ee55ff6600112233', imageType: 'svg', dimension: { width: 24, height: 24 } },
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
    const entTar = fmMod.createTar([
      { name: 'temp/project.json', data: new TextEncoder().encode(JSON.stringify(sampleEntJson)) },
      { name: 'temp/aa/11/image/aa11bb22cc33dd44.png', data: customPngBytes },
      { name: 'temp/aa/11/thumb/aa11bb22cc33dd44.png', data: customPngBytes },
      { name: 'temp/ee/55/image/ee55ff6600112233.svg', data: customSvgBytes },
    ]);
    const entGz = fflateMod.gzipSync(entTar, { level: 6 });
    const tmpEntUploadPath = `/tmp/vibentry-e2e-custom-${Date.now()}.ent`;
    fs.writeFileSync(tmpEntUploadPath, entGz);

    try {
      await page.locator('input[type="file"][accept=".ent"]').setInputFiles(tmpEntUploadPath);
      await page.waitForFunction(
        () => {
          const objs = (window as any).Entry?.container?.objects_ || [];
          const p = objs.find((o: any) => o.name === '커스텀아이콘')?.entity?.object?.image;
          const s = objs.find((o: any) => o.name === '커스텀배경SVG')?.entity?.object?.image;
          return Boolean(p && (p.naturalWidth || p.width) > 0 && s && (s.naturalWidth || s.width) > 0);
        },
        null,
        { timeout: 15000 }
      );

      // Re-export via "저장" button and inspect downloaded .ent contents
      const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
      await page.locator('button[title="현재 프로젝트를 .ent 파일로 저장"]').click();
      const download = await downloadPromise;
      const downloadedPath = await download.path();
      if (!downloadedPath) throw new Error('FAILED Suite 19: download.path() is null');
      const reExportGz = fs.readFileSync(downloadedPath);
      const reExportEntries = fmMod.readTar(fflateMod.gunzipSync(new Uint8Array(reExportGz)));
      if (!reExportEntries.some((e) => e.name === 'temp/aa/11/image/aa11bb22cc33dd44.png')) {
        throw new Error('FAILED Suite 19: re-exported .ent missing PNG custom sprite binary!');
      }
      if (!reExportEntries.some((e) => e.name === 'temp/ee/55/image/ee55ff6600112233.svg')) {
        throw new Error('FAILED Suite 19: re-exported .ent missing SVG custom sprite binary!');
      }

      // Mutate project (add scene) -> hasUnsavedChanges becomes true -> "열기" pops modal
      await page.locator('button[title="새 장면 추가"]').click();
      await page.locator('[data-testid="unsaved-dot"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('button[title=".ent 프로젝트 파일 열기"]').click();
      const unsavedModal = page.locator('[data-testid="unsaved-open-modal"]');
      await unsavedModal.waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('[data-testid="unsaved-open-cancel"]').click();
      await unsavedModal.waitFor({ state: 'hidden', timeout: 5000 });

      // Verify About / Credits button & modal inside Settings drawer
      await page.locator('button[title="교사/고급 설정"]').click();
      await page.locator('[data-testid="about-credits-btn"]').click();
      const aboutModal = page.locator('[data-testid="about-credits-modal"]');
      await aboutModal.waitFor({ state: 'visible', timeout: 5000 });
      const aboutText = await aboutModal.innerText();
      if (
        !aboutText.includes('https://github.com/plaaat/vibentry') ||
        !aboutText.includes('EntryJS') ||
        !aboutText.includes('Apache-2.0')
      ) {
        throw new Error(`FAILED Suite 19 About modal content check: ${aboutText}`);
      }
      await page.locator('[data-testid="about-credits-close"]').click();
      await aboutModal.waitFor({ state: 'hidden', timeout: 5000 });
      console.log('  ✓ Verified custom .ent import/re-export binary preservation, unsaved modal, & GitHub/EntryJS credits modal!');
    } finally {
      fs.rmSync(tmpEntUploadPath, { force: true });
    }

    console.log('\n🎉 ALL 19 E2E VERIFICATION SUITES PASSED! 100% HEALTHY!');
  } finally {
    if (browser) {
      await browser.close();
    }
    if (viteProcess) {
      console.log('Shutting down background Vite process...');
      viteProcess.kill('SIGTERM');
    }
  }
}

runE2ETest().catch((err) => {
  console.error('❌ E2E Test Failed:', err);
  process.exit(1);
});
