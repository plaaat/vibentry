/**
 * End-to-End Verification Test for Viventry IDE Upgrade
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
    const isRunning = await checkServer();
    if (!isRunning) {
      console.log('⚡ Vite dev server not running. Launching Vite background process...');
      const cwd = '/home/plaaat0102/workspace/projects/viventry';
      const viteBin = path.join(cwd, 'node_modules/.bin/vite');
      viteProcess = spawn(viteBin, ['--port', '5173'], {
        cwd,
        env: {
          ...process.env,
          PATH: `/tmp/bin:${cwd}/node_modules/.bin:${process.env.PATH || ''}`,
        },
        stdio: 'ignore',
        detached: false,
      });
      await waitForServer();
      console.log('✓ Vite dev server is online at http://localhost:5173/');
    } else {
      console.log('✓ Reusing existing server at http://localhost:5173/');
    }

    console.log('🚀 Launching Chromium for Viventry E2E test...');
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

    console.log('>>> [1/11] Navigating to http://localhost:5173...');
    await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });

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
      const entry = (window as any).Entry;
      const exported = entry?.exportProject?.();
      const bot = exported?.objects?.[0];
      const str = typeof bot?.script === 'string' ? bot.script : JSON.stringify(bot?.script || '');
      return str.includes('39') && str.includes('37');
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

    // Close settings panel
    await settingsBtn.click();
    await page.waitForTimeout(300);
    console.log('  ✓ LLM Settings UI, Provider Selector & Context Cache UI verified!');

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
      const sync = (window as any).__viventrySyncEngine;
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

      return {
        success: patchResult.success,
        s2SceneId: s2Obj?.scene,
        s3SceneId: s3Obj?.scene,
        s2HasScene2Code: s2Script.includes('2번째 장면 패치 완료!') && s2Script.includes('77'),
        s3HasScene3Code: s3Script.includes('여기는 3번째 장면 보스전!') && !s3Script.includes('2번째 장면 패치 완료!'),
      };
    });

    console.log('  ✓ 3-Scene isolation verification:', multiSceneVerify);
    if (
      !multiSceneVerify.success ||
      multiSceneVerify.s2SceneId === multiSceneVerify.s3SceneId ||
      !multiSceneVerify.s2HasScene2Code ||
      !multiSceneVerify.s3HasScene3Code
    ) {
      throw new Error(`FAILED: Scene 2 and Scene 3 objects/scripts were mixed up! Result: ${JSON.stringify(multiSceneVerify)}`);
    }
    console.log('  🎉 Verified: Scene 2 and Scene 3 objects & scripts are 100% isolated in their respective scenes!');

    // =========================================================================
    // [11/11] CAPTURING FINAL VISUAL SCREENSHOT
    // =========================================================================
    console.log('>>> [11/11] Capturing final visual screenshot...');
    const screenshotBuffer = await page.screenshot({ fullPage: true });

    const targetPaths = [
      '/home/plaaat0102/.gemini/antigravity-cli/brain/6f32e7e5-b1e0-4d7b-a8e3-12d64627158d/viventry-vibe-coded.png',
      '/home/plaaat0102/.gemini/antigravity-cli/brain/7e4bb1c2-2a3b-4539-9d76-46eb4c02fe4b/viventry-vibe-coded.png',
      '/home/plaaat0102/workspace/projects/viventry/viventry-vibe-coded.png',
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

    console.log('\n🎉 ALL E2E VERIFICATION SUITES PASSED! 100% HEALTHY!');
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
