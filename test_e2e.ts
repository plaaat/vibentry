/**
 * End-to-End Test for Entry AI Vibe-Coding IDE
 * Tests:
 * 1. EntryJS initialization & canvas rendering
 * 2. Bidirectional Sync: AI vibe coding prompt "점프 기능 추가"
 * 3. Partial Patch application to Entry workspace
 * 4. AST export verification
 * 5. Visual screenshot capture
 */
import { chromium } from 'playwright';

async function runE2ETest() {
  console.log('🚀 Launching Chromium for Viventry E2E test...');
  const browser = await chromium.launch({
    headless: true,
  });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  // Listen for console logs
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.log(`[Browser Console Error] ${msg.text()}`);
    }
  });

  console.log('>>> [1/5] Navigating to http://127.0.0.1:5173...');
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });

  console.log('>>> [2/5] Waiting for EntryJS engine initialization...');
  await page.waitForFunction(() => {
    const entry = (window as any).Entry;
    return !!(entry && entry.container && entry.stage && entry.getMainWS && entry.getMainWS());
  }, { timeout: 15000 });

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

  console.log('>>> [3/5] Testing AI Vibe-Coding: Clicking Jump Prompt Chip...');
  // Click the quick prompt button: "🚀 점프 기능 추가 (스페이스바)"
  const jumpBtn = page.locator('button:has-text("점프 기능 추가")');
  await jumpBtn.waitFor({ state: 'visible', timeout: 5000 });
  await jumpBtn.click();

  console.log('>>> [4/5] Waiting for AI streaming response and patch application...');
  // Wait for patch applied indicator
  await page.waitForSelector('text=엔트리 워크스페이스에 즉시 반영됨', { timeout: 10000 });
  console.log('✓ AI patch successfully applied to workspace!');

  // Verify that new blocks are in Entry AST
  const updatedAST = await page.evaluate(() => {
    const entry = (window as any).Entry;
    const exported = entry.exportProject();
    const botObj = exported.objects[0];
    return {
      threadsCount: botObj.script.length,
      hasSpaceKey: JSON.stringify(botObj.script).includes('when_some_key_pressed'),
      hasMoveY: JSON.stringify(botObj.script).includes('move_y'),
    };
  });

  console.log('✓ Updated AST verification:', updatedAST);
  if (!updatedAST.hasSpaceKey || !updatedAST.hasMoveY) {
    throw new Error('FAILED: Patch AST did not contain expected jump blocks!');
  }

  console.log('>>> [5/5] Capturing final visual screenshot...');
  const screenshotPath = '/tmp/viventry-vibe-coded.png';
  await page.screenshot({ path: screenshotPath });
  console.log(`✓ Screenshot saved to ${screenshotPath}`);

  await browser.close();
  console.log('\n🎉 E2E TEST PASSED! All Vibe-Coding requirements fully verified!');
}

runE2ETest().catch((err) => {
  console.error('❌ E2E Test Failed:', err);
  process.exit(1);
});
