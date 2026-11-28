/**
 * LLM Client & Prompt Engine for Entry Vibe-Coding
 */
import type {
  AICacheInfo,
  AIPatchAction,
  AgentAction,
  AgentThinkingStep,
  ConsoleErrorItem,
  DryRunValidationResult,
  EntryProject,
  EntryThread,
  LearningGuide,
  LearningMode,
  LLMProvider,
  LLMSettings,
  NewObjectSpec,
} from '../types/entry';
import { useEntryStore } from '../store/useEntryStore';
import { validateAndNormalizeAST, validatePatchDryRun } from './astValidator';
import {
  getCacheStorageItem,
  setCacheStorageItem,
  getOrPrepareGeminiCache,
  recordGeminiUsage,
  recordCacheHit,
  hashString,
} from './cacheManager';
import { loadOfficialSpriteCatalog } from './entryOfficialCatalog';
import {
  compilePythonDslToEntryAST,
  layoutThreadsAlgorithmically,
  type TranslationContext,
} from './pythonToEntryTranslator';
import { ENTRY_SYSTEM_PROMPT, buildSystemPrompt } from './systemPrompt';
import { decompileEntryScriptToDsl, type DecompileContext } from './syncEngine';

export { ENTRY_SYSTEM_PROMPT, buildSystemPrompt };

/**
 * Extract a balanced `{ ... }` JSON object starting at `startBraceIndex`,
 * properly tracking string literals and escape sequences (immune to inner backticks/braces).
 */
function extractBalancedJson(
  text: string,
  startBraceIndex: number
): { json: string; endIndex: number } | null {
  if (text[startBraceIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = startBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return { json: text.slice(startBraceIndex, i + 1), endIndex: i + 1 };
        }
      }
    }
  }
  return null;
}

/**
 * Remove fenced ```json { ... } ``` (or ``` { ... } ```) blocks safely even when JSON strings contain backticks.
 */
function stripFencedJsonBlocks(text: string): string {
  let result = '';
  let cursor = 0;
  const openRegex = /```(?:json)?\s*\{/gi;
  let match: RegExpExecArray | null;

  while ((match = openRegex.exec(text)) !== null) {
    if (match.index < cursor) continue;
    const braceIdx = match.index + match[0].length - 1;
    const balanced = extractBalancedJson(text, braceIdx);
    if (balanced) {
      result += text.slice(cursor, match.index);
      let cutEnd = balanced.endIndex;
      while (cutEnd < text.length && /\s/.test(text[cutEnd])) {
        cutEnd++;
      }
      if (text.slice(cutEnd, cutEnd + 3) === '```') {
        cutEnd += 3;
      } else {
        cutEnd = balanced.endIndex;
      }
      cursor = cutEnd;
      openRegex.lastIndex = cutEnd;
    } else {
      const afterBrace = text.slice(braceIdx);
      const standaloneClose = afterBrace.match(/\n```(?=\s|$)/);
      if (standaloneClose && standaloneClose.index !== undefined) {
        result += text.slice(cursor, match.index);
        cursor = braceIdx + standaloneClose.index + standaloneClose[0].length;
        openRegex.lastIndex = cursor;
      } else {
        result += text.slice(cursor, match.index);
        cursor = text.length;
        break;
      }
    }
  }

  result += text.slice(cursor);
  return result;
}

/**
 * Strips raw ```json ... ``` or ```python ... ``` code blocks (including in-progress streaming blocks)
 * from the assistant message so the user only sees concise, readable Korean explanations.
 * Also formats <thinking> tags cleanly without breaking JSON syntax.
 */
export function stripJsonCodeBlocks(rawText: string, fallbackSummary?: string): string {
  if (!rawText) return fallbackSummary ? `✅ ${fallbackSummary}` : '';

  // 1. Remove completed ```json ... ``` or ``` ... ``` blocks containing JSON braces (handling inner backticks)
  let cleaned = stripFencedJsonBlocks(rawText);
  cleaned = cleaned.replace(/```(?:python|py)\s*[\s\S]*?```/gi, '');

  // 2. Remove an unclosed trailing ```json / ```python block during streaming
  cleaned = cleaned.replace(/```(?:json)?\s*\{[\s\S]*$/gi, '');
  cleaned = cleaned.replace(/```(?:json|python|py)[\s\S]*$/gi, '');

  // 3. Clean up leftover headings like "### JSON" or excess blank lines
  cleaned = cleaned
    .replace(/^#+\s*(?:JSON|Python|코드).*$/gim, '')
    .trim();

  // 4. Strip <thinking> tags from main display content (rendered separately in Thinking Timeline UI)
  cleaned = cleaned.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
  cleaned = cleaned.replace(/<think(?:ing)?>[\s\S]*$/gi, '');

  // 5. Remove leftover separator dashes at start/end
  cleaned = cleaned.replace(/^\s*---+\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  if (!cleaned && fallbackSummary) {
    return `**${fallbackSummary}** 작업을 엔트리 워크스페이스에 적용했습니다.`;
  }

  return cleaned;
}

/**
 * Extracts raw thinking and content from text with <thinking>...</thinking>
 */
export function extractThinking(text: string): {
  thinking: string;
  content: string;
  isComplete: boolean;
} {
  if (!text) return { thinking: '', content: '', isComplete: false };

  const openMatch = text.match(/<think(?:ing)?>/i);
  if (!openMatch || openMatch.index === undefined) {
    return { thinking: '', content: text, isComplete: false };
  }

  const openIdx = openMatch.index + openMatch[0].length;
  const closeMatch = text.slice(openIdx).match(/<\/think(?:ing)?>/i);

  if (!closeMatch || closeMatch.index === undefined) {
    // In-progress thinking
    const thinking = text.slice(openIdx).trim();
    return { thinking, content: '', isComplete: false };
  }

  const closeIdx = openIdx + closeMatch.index;
  const thinking = text.slice(openIdx, closeIdx).trim();
  const content = text.slice(closeIdx + closeMatch[0].length).trim();
  return { thinking, content, isComplete: true };
}

/**
 * Parses individual thinking steps (e.g. [1. 요구사항 분석], [2. 필요 변수/오브젝트 설계], etc.)
 */
export function parseThinkingSteps(
  thinkingText: string,
  isComplete = true
): AgentThinkingStep[] {
  if (!thinkingText || !thinkingText.trim()) return [];

  const stepHeaderRegex = /(?:^|\n)\s*(?:\[|\#+\s*)?([0-9]+[\.\:\s\)\-]\s*[^\]\n\:]+|Step\s*[0-9]+[^\]\n\:]+|[1-4]단계[^\]\n\:]+)\]?\s*:?\s*/gi;

  const matches: Array<{ title: string; index: number; length: number }> = [];
  let m: RegExpExecArray | null;

  while ((m = stepHeaderRegex.exec(thinkingText)) !== null) {
    matches.push({
      title: m[1].trim(),
      index: m.index,
      length: m[0].length,
    });
  }

  if (matches.length === 0) {
    return [
      {
        title: '에이전트 추론 및 계획',
        content: thinkingText.trim(),
        status: isComplete ? 'completed' : 'in_progress',
      },
    ];
  }

  const steps: AgentThinkingStep[] = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const next = matches[i + 1];
    const startIndex = cur.index + cur.length;
    const endIndex = next ? next.index : thinkingText.length;
    const body = thinkingText.slice(startIndex, endIndex).trim();
    const isLast = i === matches.length - 1;

    steps.push({
      title: cur.title.startsWith('[') ? cur.title : `[${cur.title}]`,
      content: body,
      status: !isLast || isComplete ? 'completed' : 'in_progress',
    });
  }

  return steps;
}

/**
 * Streaming parser for <thinking> tags during live generation
 */
export function parseThinkingStream(streamText: string): {
  thinking: string;
  thinkingSteps: AgentThinkingStep[];
  content: string;
  isThinking: boolean;
} {
  const extracted = extractThinking(streamText);
  const steps = parseThinkingSteps(extracted.thinking, extracted.isComplete);
  const isThinking = (streamText.includes('<thinking>') || streamText.includes('<think>')) && !extracted.isComplete;

  return {
    thinking: extracted.thinking,
    thinkingSteps: steps,
    content: extracted.content,
    isThinking,
  };
}


/**
 * Models for each provider (Hardcoded presets removed; dynamically fetched or entered by user)
 */
export const DEFAULT_PROVIDER_MODELS: Record<LLMProvider, string[]> = {
  gemini: [],
  openai: [],
  anthropic: [],
  ollama: [],
  mock: [
    '스마트 프리셋 (오프라인)',
  ],
};

/**
 * Fetches available AI models dynamically using the user's API key,
 * backed by Browser Cache Storage (`window.caches`).
 */
export async function fetchAvailableModels(
  settings: LLMSettings,
  forceRefresh = false
): Promise<string[]> {
  const { provider, apiKey, baseUrl } = settings;

  if (provider === 'mock') {
    return DEFAULT_PROVIDER_MODELS.mock;
  }

  if (!apiKey?.trim() && provider !== 'ollama') {
    return DEFAULT_PROVIDER_MODELS[provider] || [];
  }

  const cacheKey = `models:${provider}:${hashString((apiKey || '') + (baseUrl || ''))}`;
  if (!forceRefresh) {
    const cachedModels = await getCacheStorageItem<string[]>(cacheKey);
    if (cachedModels && cachedModels.length > 0) {
      return cachedModels;
    }
  }

  try {
    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`;
      const res = await fetch(url);
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message || `Gemini API 오류 (${res.status}: ${res.statusText})`);
      }
      const data = await res.json();
      if (!Array.isArray(data.models)) {
        throw new Error('Gemini 모델 목록 응답 형식이 올바르지 않습니다.');
      }

      const contentModels = data.models
        .filter((m: any) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m: any) => String(m.name || '').replace(/^models\//, ''))
        .filter(
          (name: string) =>
            name &&
            !name.includes('embedding') &&
            !name.includes('aqa') &&
            !name.includes('imagen') &&
            !name.includes('veo') &&
            !name.includes('tts') &&
            !name.includes('audio') &&
            !name.includes('vision') &&
            !name.includes('learnlm') &&
            !name.includes('robotics')
        );

      // Sort models: prioritize Gemini 3.x and 2.5 series
      const rankGemini = (name: string): number => {
        if (name.includes('3-flash') || name.includes('3.1-flash')) return 120;
        if (name.includes('3.1-pro') || name.includes('3-pro')) return 115;
        if (name.includes('2.5-flash') && !name.includes('lite')) return 105;
        if (name.includes('2.5-pro')) return 100;
        if (name.includes('2.5-flash-lite')) return 95;
        if (name.includes('2.0-flash')) return 85;
        return 10;
      };

      contentModels.sort((a: string, b: string) => rankGemini(b) - rankGemini(a));
      const finalModels = contentModels.length > 0 ? contentModels : DEFAULT_PROVIDER_MODELS.gemini;
      await setCacheStorageItem(cacheKey, finalModels, 30 * 60 * 1000);
      return finalModels;
    }

    if (provider === 'openai') {
      const base = (baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
      const url = `${base}/models`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
        },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message || `OpenAI API 오류 (${res.status}: ${res.statusText})`);
      }
      const data = await res.json();
      const list: any[] = data.data || [];
      const chatModels = list
        .map((m: any) => m.id as string)
        .filter(
          (id: string) =>
            (id.startsWith('gpt-5') ||
              id.startsWith('gpt-4') ||
              id.startsWith('o4') ||
              id.startsWith('o3') ||
              id.startsWith('o1') ||
              id.startsWith('chatgpt')) &&
            !id.includes('realtime') &&
            !id.includes('audio') &&
            !id.includes('transcription') &&
            !id.includes('tts') &&
            !id.includes('image')
        );

      const rankOpenAI = (id: string): number => {
        if (id === 'gpt-5') return 120;
        if (id === 'gpt-5-mini') return 115;
        if (id.startsWith('o4-mini')) return 110;
        if (id === 'o3') return 105;
        if (id === 'gpt-4.1') return 100;
        if (id === 'gpt-4.1-mini') return 95;
        if (id === 'gpt-4o') return 90;
        if (id === 'gpt-4o-mini') return 85;
        return 10;
      };

      chatModels.sort((a: string, b: string) => rankOpenAI(b) - rankOpenAI(a));
      const finalModels = chatModels.length > 0 ? chatModels : DEFAULT_PROVIDER_MODELS.openai;
      await setCacheStorageItem(cacheKey, finalModels, 30 * 60 * 1000);
      return finalModels;
    }

    if (provider === 'anthropic') {
      const base = (baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
      const url = `${base}/v1/models`;
      const fallbackAnthropicModels = [
        'claude-sonnet-4-5',
        'claude-opus-4-5',
        'claude-3-7-sonnet-latest',
        'claude-3-5-sonnet-latest',
        'claude-3-5-haiku-latest',
      ];
      try {
        const res = await fetch(url, {
          headers: {
            'x-api-key': apiKey.trim(),
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            const errData = await res.json().catch(() => null);
            throw new Error(
              errData?.error?.message || `Anthropic API 인증 오류 (${res.status}: ${res.statusText})`
            );
          }
          throw new Error(`Anthropic API 오류 (${res.status})`);
        }
        const data = await res.json();
        const models: string[] = Array.isArray(data?.data)
          ? data.data.map((m: any) => String(m.id || '')).filter(Boolean)
          : [];
        const rankAnthropic = (id: string): number => {
          if (id.includes('claude-sonnet-4-5') || id.includes('claude-4-5')) return 120;
          if (id.includes('claude-opus-4-5')) return 115;
          if (id.includes('claude-4') || id.includes('claude-sonnet-4') || id.includes('claude-opus-4')) return 110;
          if (id.includes('claude-3-7')) return 100;
          if (id.includes('claude-3-5-sonnet')) return 95;
          if (id.includes('claude-3-5-haiku')) return 90;
          return 20;
        };
        models.sort((a, b) => rankAnthropic(b) - rankAnthropic(a));
        const finalModels = models.length > 0 ? models : fallbackAnthropicModels;
        await setCacheStorageItem(cacheKey, finalModels, 30 * 60 * 1000);
        return finalModels;
      } catch (err: any) {
        if (err?.message?.includes('인증 오류') || err?.message?.includes('401') || err?.message?.includes('403')) {
          throw err;
        }
        if (apiKey.trim().startsWith('sk-ant-')) {
          await setCacheStorageItem(cacheKey, fallbackAnthropicModels, 10 * 60 * 1000);
          return fallbackAnthropicModels;
        }
        throw err;
      }
    }

    if (provider === 'ollama') {
      const base = (baseUrl || 'http://localhost:11434').replace(/\/$/, '');
      const url = `${base}/api/tags`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Ollama 연결 실패 (${res.status})`);
      }
      const data = await res.json();
      if (Array.isArray(data.models) && data.models.length > 0) {
        const models = data.models.map((m: any) => m.name);
        await setCacheStorageItem(cacheKey, models, 10 * 60 * 1000);
        return models;
      }
      return DEFAULT_PROVIDER_MODELS.ollama;
    }
  } catch (err: any) {
    console.warn(`Failed to fetch models for ${provider}:`, err);
    throw err;
  }

  return DEFAULT_PROVIDER_MODELS[provider] || [];
}

function normalizeLearningGuide(raw: unknown): LearningGuide | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const concepts = Array.isArray(obj.concepts)
    ? obj.concepts.map((c) => String(c ?? '').trim()).filter(Boolean)
    : [];
  const algorithmSteps = Array.isArray(obj.algorithmSteps)
    ? obj.algorithmSteps.map((s) => String(s ?? '').trim()).filter(Boolean)
    : [];
  const whyThisWorks = typeof obj.whyThisWorks === 'string' ? obj.whyThisWorks.trim() : '';
  const tryYourselfMission =
    typeof obj.tryYourselfMission === 'string' ? obj.tryYourselfMission.trim() : '';

  if (
    concepts.length === 0 &&
    algorithmSteps.length === 0 &&
    !whyThisWorks &&
    !tryYourselfMission
  ) {
    return undefined;
  }

  return {
    concepts: concepts.length > 0 ? concepts : ['순차'],
    algorithmSteps,
    whyThisWorks,
    tryYourselfMission,
  };
}

function createDebugAnalysisForProject(
  project: EntryProject | null | undefined,
  targetObjectId: string,
  userPrompt: string
): {
  objectId: string;
  objectName: string;
  decompiledDsl: string;
  diagnosis: string;
  hint1: string;
  hint2: string;
  fixCode: string;
  fixSummary: string;
  concepts: string[];
  mission: string;
} {
  const decompileCtx: DecompileContext = {
    variables: project?.variables?.map((v) => ({ id: v.id, name: v.name })),
    lists: ((project as (EntryProject & { lists?: Array<{ id?: string; name?: string }> }) | null)?.lists || []).map(
      (l) => ({ id: l.id, name: l.name })
    ),
    messages: project?.messages?.map((m) => ({ id: m.id, name: m.name })),
    scenes: project?.scenes?.map((s) => ({ id: s.id, name: s.name })),
    objects: project?.objects?.map((o) => ({ id: o.id, name: o.name })),
  };

  const targetObj =
    project?.objects?.find((o) => o.id === targetObjectId || o.name === targetObjectId) ||
    project?.objects?.find((o) => o.objectType !== 'textBox' && !o.lock) ||
    project?.objects?.[0];

  const objectId = targetObj?.id || targetObjectId || '엔트리봇';
  const objectName = targetObj?.name || '엔트리봇';
  const decompiledDsl = targetObj?.script
    ? decompileEntryScriptToDsl(targetObj.script, decompileCtx, {
        maxThreads: 6,
        maxLines: 40,
        maxDepth: 6,
      })
    : '';

  const lowerDsl = decompiledDsl.toLowerCase();

  // Case 1: Empty or event-only script
  const nonCommentLines = decompiledDsl
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const hasOnlyHeader =
    nonCommentLines.length <= 1 ||
    (nonCommentLines.length === 2 && nonCommentLines[0].startsWith('def ') && nonCommentLines[1] === 'pass');

  if (!decompiledDsl.trim() || hasOnlyHeader) {
    return {
      objectId,
      objectName,
      decompiledDsl,
      diagnosis: `'${objectName}'에 시작 블록만 있거나 아직 움직이는 블록이 연결되지 않았어요.`,
      hint1: '먼저 [시작] 꾸러미의 "시작하기 버튼을 클릭했을 때" 블록 아래에 움직임 블록을 붙여 보세요.',
      hint2: '한 번만 움직이고 멈추지 않으려면 [흐름] 꾸러미의 "계속 반복하기" 안에 이동 블록과 "화면 끝에 닿으면 튕기기"를 넣어야 해요.',
      fixCode: `def when_start():
    xy(-120, -40)
    show()
    while True:
        move(5)
        bounce_wall()
        wait(0.05)`,
      fixSummary: `'${objectName}' 시작 블록 및 왕복 이동 예시 적용`,
      concepts: ['디버깅', '순차', '반복'],
      mission: '수정 예시를 확인한 뒤, 이동 속도 5를 10으로 바꾸면 어떻게 달라지는지 관찰해 보세요!',
    };
  }

  // Case 2: Orphaned blocks without an event header
  if (decompiledDsl.includes('[이벤트 블록 없음')) {
    return {
      objectId,
      objectName,
      decompiledDsl,
      diagnosis: `'${objectName}'에 동작 블록은 있지만 맨 위에 시작 신호(이벤트) 블록이 빠져 있어서 실행 버튼을 눌러도 작동하지 않아요.`,
      hint1: '블록 묶음의 맨 위에 "시작하기 버튼을 클릭했을 때" 또는 "키를 눌렀을 때" 블록이 붙어 있는지 확인해 보세요.',
      hint2: '연결되지 않은 블록들을 끌어다가 시작 블록 아래에 딸깍 붙여 주면 바로 실행돼요!',
      fixCode: `def when_start():
    xy(0, -40)
    while True:
        move(5)
        bounce_wall()`,
      fixSummary: `'${objectName}' 누락된 시작 이벤트 블록 연결`,
      concepts: ['디버깅', '순차'],
      mission: '내 블록 묶음 맨 위에 직접 [시작하기 버튼을 클릭했을 때] 블록을 끼워 넣어 보세요!',
    };
  }

  // Case 3: Movement without a loop (runs only once)
  const hasMovement =
    lowerDsl.includes('move(') || lowerDsl.includes('move_x(') || lowerDsl.includes('move_y(');
  const hasLoop =
    lowerDsl.includes('while true:') ||
    lowerDsl.includes('for i in range(') ||
    lowerDsl.includes('while ');
  const hasKeyOrClickEvent =
    lowerDsl.includes('def when_key(') || lowerDsl.includes('def when_click(');

  if (hasMovement && !hasLoop && !hasKeyOrClickEvent) {
    return {
      objectId,
      objectName,
      decompiledDsl,
      diagnosis: `'${objectName}'의 이동 블록이 반복 블록 밖에 있어서 시작하자마자 딱 1번만 움직이고 멈춰요.`,
      hint1: '컴퓨터는 블록을 위에서 아래로 한 번만 빠르게 읽고 끝내요. 계속 움직이게 하려면 감싸는 블록이 필요해요.',
      hint2: '[흐름] 꾸러미에서 "계속 반복하기" 블록을 꺼내 이동 블록을 감싸고, 벽에 닿았을 때 튕기기 블록을 함께 넣어 보세요.',
      fixCode: `def when_start():
    xy(-120, -40)
    while True:
        move(6)
        bounce_wall()
        wait(0.05)`,
      fixSummary: `'${objectName}' 반복 블록 및 벽 튕기기 보완`,
      concepts: ['디버깅', '반복'],
      mission: '내 코드에서 이동 블록을 [계속 반복하기] 안쪽으로 직접 옮겨 넣어 보세요!',
    };
  }

  // Case 4: Infinite loop movement without wall bounce/edge check
  if (
    lowerDsl.includes('while true:') &&
    hasMovement &&
    !lowerDsl.includes('bounce_wall()') &&
    !lowerDsl.includes('wall')
  ) {
    return {
      objectId,
      objectName,
      decompiledDsl,
      diagnosis: `'${objectName}'가 계속 이동하지만 화면 끝(벽)을 확인하는 블록이 없어서 화면 밖으로 사라질 수 있어요.`,
      hint1: '계속 반복하기 안에서 화면 끝에 닿았을 때 방향을 바꾸거나 제자리로 돌아오는 확인이 필요해요.',
      hint2: '반복 블록 안에 "화면 끝에 닿으면 튕기기" 블록을 추가하거나, "만약 벽에 닿았는가? 라면" 조건 블록을 넣어 보세요.',
      fixCode: `def when_start():
    xy(-120, -40)
    while True:
        move(6)
        bounce_wall()
        wait(0.05)`,
      fixSummary: `'${objectName}' 화면 끝 튕기기 안전장치 추가`,
      concepts: ['디버깅', '반복', '선택'],
      mission: '내 블록의 반복하기 맨 아래에 [화면 끝에 닿으면 튕기기] 블록을 직접 추가해 보세요!',
    };
  }

  // Case 5: Healthy script - give constructive debugging checklist & improvement option
  return {
    objectId,
    objectName,
    decompiledDsl,
    diagnosis: `'${objectName}'의 현재 블록은 시작 신호와 실행 흐름이 잘 연결되어 있어요! (요청: "${userPrompt}") 더 안정적으로 만들려면 시작할 때 처음 위치를 고정해 주는 것이 좋아요.`,
    hint1: '실행하기를 두 번 눌렀을 때도 캐릭터가 항상 같은 출발점에서 시작하는지 확인해 보세요.',
    hint2: '시작하기 블록 바로 아래에 "x: -120, y: -40 위치로 이동하기"와 "모양 보이기" 블록을 넣으면 매번 깔끔하게 다시 시작할 수 있어요.',
    fixCode: `def when_start():
    xy(-120, -40)
    show()
    while True:
        move(6)
        next_shape()
        bounce_wall()
        wait(0.1)`,
    fixSummary: `'${objectName}' 시작 위치 초기화 및 안전 이동 예시`,
    concepts: ['디버깅', '순차', '반복'],
    mission: '시작하기를 여러 번 눌러 보면서 캐릭터가 매번 같은 위치에서 출발하는지 확인해 보세요!',
  };
}

/**
 * Generate Smart Preset Responses & Agentic ReAct Reasoning (Offline / No-API-Key 체험 모드)
 * Supports all 3 elementary learning modes (learn / scaffold / debug),
 * Python-DSL compilation, and rich LearningGuide cards.
 */
export function generateSmartPresetResponse(
  userPrompt: string,
  targetObjectId: string,
  allObjects?: Array<{ id: string; name: string }>,
  learningMode: LearningMode = 'learn',
  project?: EntryProject | null
): {
  content: string;
  patch: AIPatchAction;
  thinking: string;
  thinkingSteps: AgentThinkingStep[];
  actions: AgentAction[];
  learningGuide: LearningGuide;
} {
  const p = userPrompt.toLowerCase();
  const effectiveTargetId = targetObjectId || allObjects?.[0]?.id || '엔트리봇';
  const hasExistingTarget = Boolean(
    targetObjectId || (allObjects && allObjects.length > 0)
  );

  // 0. Debugging Coach Mode (or explicit debugging/error prompt)
  if (
    learningMode === 'debug' ||
    p.includes('디버깅') ||
    p.includes('오류') ||
    p.includes('고치') ||
    p.includes('버그') ||
    p.includes('힌트') ||
    p.includes('찾아')
  ) {
    const analysis = createDebugAnalysisForProject(project, effectiveTargetId, userPrompt);
    const compiledFix = compilePythonDslToEntryAST(analysis.fixCode, {
      project: project || undefined,
      objects: allObjects,
    });
    const validatedFix = validateAndNormalizeAST(compiledFix).threads;

    const thinking = `[1. 요구사항 분석]
- 학생 요청: "${userPrompt}"
- 목표: '${analysis.objectName}' 오브젝트의 현재 블록 구성을 직접 살펴보고, 바로 덮어쓰지 않으면서 오류 원인과 해결 힌트를 안내합니다.

[2. 블록 설계 및 현재 상태 진단]
- 점검 대상: '${analysis.objectName}'
- 진단 결과: ${analysis.diagnosis}

[3. 실행 계획]
- 1단계: 현재 블록에서 확인된 원인을 쉬운 말로 설명합니다.
- 2단계: 스스로 고쳐볼 수 있도록 1단계·2단계 힌트를 안내하고, 원할 때만 눌러 적용할 수 있는 수정 예시를 준비합니다.`;

    const learningGuide: LearningGuide = {
      concepts: analysis.concepts,
      algorithmSteps: [
        `현재 '${analysis.objectName}' 블록의 시작 이벤트와 흐름을 확인해요.`,
        `원인 파악: ${analysis.diagnosis}`,
        `힌트 1: ${analysis.hint1}`,
        `힌트 2: ${analysis.hint2}`,
      ],
      whyThisWorks:
        '컴퓨터는 우리가 조립한 블록을 위에서 아래로 순서대로(순차) 실행하기 때문에, 시작 신호가 빠지거나 반복 블록 밖에 있으면 생각한 대로 움직이지 않아요.',
      tryYourselfMission: analysis.mission,
    };

    const actions: AgentAction[] = [
      {
        action: 'patch_script',
        objectId: analysis.objectId,
        code: analysis.fixCode,
        targetScript: validatedFix,
        summary: analysis.fixSummary,
      },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: analysis.objectId,
      code: analysis.fixCode,
      targetScript: validatedFix,
      learningGuide,
      summary: analysis.fixSummary,
    };

    const explanation = `🧭 **디버깅 코치 진단 결과 ('${analysis.objectName}')**\n- **발견한 점**: ${analysis.diagnosis}\n- **1단계 힌트**: ${analysis.hint1}\n- **2단계 힌트**: ${analysis.hint2}\n\n내 블록은 아직 그대로 유지했어요! 먼저 직접 고쳐보고, 필요할 때 아래 **수정 예시 적용해보기** 버튼을 눌러 보세요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 0-1. Pattern Shape Drawing (2022 실과 [순차·반복] 원클릭 카드 1)
  if (
    p.includes('도형') ||
    p.includes('사각형') ||
    p.includes('삼각형') ||
    p.includes('오각형') ||
    p.includes('붓') ||
    p.includes('그리')
  ) {
    const sides = p.includes('삼각형') ? 3 : p.includes('오각형') ? 5 : 4;
    const shapeName = sides === 3 ? '정삼각형' : sides === 5 ? '정오각형' : '정사각형';
    const turnAngle = Math.round(360 / sides);
    const sideLen = sides === 5 ? 70 : 90;
    const startX = sides === 5 ? -35 : -45;
    const startY = 45;

    const code =
      learningMode === 'scaffold'
        ? `def when_start():
    erase_all()
    xy(${startX}, ${startY})
    set_size(70)
    set_direction(90)
    set_color("#2563eb")
    set_thickness(4)
    start_drawing()
    move(${sideLen})
    add_direction(${turnAngle})
    say_t("🧩 반복 블록으로 나머지 변을 채워 ${shapeName}을 완성해 보세요!", 2)`
        : `def when_start():
    erase_all()
    xy(${startX}, ${startY})
    set_size(70)
    set_direction(90)
    set_color("#2563eb")
    set_thickness(4)
    start_drawing()
    for i in range(${sides}):
        move(${sideLen})
        add_direction(${turnAngle})
        wait(0.3)
    stop_drawing()
    say_t("${shapeName} 완성!", 2)`;

    const compiled = compilePythonDslToEntryAST(code, {
      project: project || undefined,
      objects: allObjects,
    });
    const shapeScript = validateAndNormalizeAST(compiled).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '반복'],
      algorithmSteps:
        learningMode === 'scaffold'
          ? [
              `먼저 화면을 깨끗이 지우고(모두 지우기) 출발 위치 (${startX}, ${startY})에 놓아요.`,
              '파란색 붓을 선택하고 붓 그리기를 시작해요.',
              '한 번 이동하고 회전하는 예시 블록을 보고, 반복 블록으로 나머지 변을 직접 채워 보세요.',
            ]
          : [
              `모두 지우기로 화면을 깨끗하게 만들고 출발 위치 (${startX}, ${startY})로 이동해요.`,
              '붓 색깔(#2563eb)과 굵기(4)를 정한 뒤 그리기 시작 블록을 실행해요.',
              `${sideLen}만큼 앞으로 이동하고 ${turnAngle}도씩 방향을 바꾸는 과정을 ${sides}번 반복해요.`,
              '반복이 끝나면 그리기 멈추기로 깔끔하게 마무리해요.',
            ],
      whyThisWorks: `다각형을 한 바퀴 돌면 전체 회전 각도가 360도가 돼요. 그래서 360도를 변의 개수(${sides}개)로 나눈 ${turnAngle}도씩 방향을 바꾸며 ${sides}번 반복하면 빈틈없이 닫힌 ${shapeName}이 그려집니다.`,
      tryYourselfMission:
        learningMode === 'scaffold'
          ? `한 변 이동+회전 블록을 [${sides}번 반복하기] 블록 안으로 넣어 ${shapeName}을 완성해 보세요!`
          : `반복 횟수를 3번으로, 회전 각도를 120도로 바꾸어 정삼각형을 그려 보세요!`,
    };

    const thinking = `[1. 요구사항 분석]
- 학생 요청: "${userPrompt}"
- 목표: 붓 블록과 반복 구조를 이용해 ${shapeName}을 그리는 원리를 이해합니다.

[2. 블록 설계 및 무대 배치]
- 주인공 오브젝트를 무대 중앙 상단 (${startX}, ${startY})에 배치해 아래쪽 시계방향 회전 시 도형이 잘리지 않게 하고 붓 색깔·굵기를 설정합니다.
- ${learningMode === 'scaffold' ? '기초 붓 세팅과 1회 이동만 구성하고 반복 블록은 학생 미션으로 남깁니다.' : `변의 수 ${sides}회 반복과 회전 각도 ${turnAngle}°(${turnAngle} × ${sides} = 360°)를 연결합니다.`}

[3. 실행 계획]
- 1단계: 붓 초기화 및 시작 좌표 설정
- 2단계: ${learningMode === 'scaffold' ? '학생 직접 완성용 도형 뼈대 적용' : `${shapeName} 반복 그리기 블록 적용`}`;

    const summaryText =
      learningMode === 'scaffold'
        ? `${shapeName} 그리기 뼈대 블록 준비`
        : `${shapeName} 그리기 알고리즘(${sides}번 반복 · ${turnAngle}도 회전) 적용`;

    const actions: AgentAction[] = hasExistingTarget
      ? [
          {
            action: 'patch_script',
            objectId: effectiveTargetId,
            x: startX,
            y: startY,
            size: 70,
            code,
            targetScript: shapeScript,
            summary: summaryText,
          },
        ]
      : [
          {
            action: 'add_object',
            id: 'obj_painter_bot',
            name: '엔트리봇',
            officialSpriteName: '엔트리봇',
            x: startX,
            y: startY,
            size: 70,
            code,
            script: shapeScript,
          },
        ];

    const patch: AIPatchAction = hasExistingTarget
      ? {
          type: 'partial_patch',
          actions,
          objectId: effectiveTargetId,
          x: startX,
          y: startY,
          size: 70,
          code,
          targetScript: shapeScript,
          learningGuide,
          summary: summaryText,
        }
      : {
          type: 'add_object',
          actions,
          newObjects: [
            {
              id: 'obj_painter_bot',
              name: '엔트리봇',
              officialSpriteName: '엔트리봇',
              x: startX,
              y: startY,
              size: 70,
              code,
              script: shapeScript,
            },
          ],
          learningGuide,
          summary: summaryText,
        };

    const explanation =
      learningMode === 'scaffold'
        ? `🧩 **${shapeName} 그리기 뼈대**를 준비했어요!\n- 붓 색깔·굵기와 시작 위치 세팅은 마쳤어요.\n- 아래 **알고리즘 풀이 노트**의 미션을 보고 반복 블록을 직접 완성해 보세요.`
        : `🔍 **${shapeName}을 그리는 알고리즘**을 완성했어요!\n- 앞으로 **${sideLen}만큼 이동 → ${turnAngle}도 회전**을 **${sides}번 반복**해 도형을 완성해요.\n- 시작하기를 눌러 붓이 움직이는 순서를 관찰해 보세요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 0-2. Quiz Game Skeleton (2022 실과 [선택·변수] 원클릭 카드 2)
  if (
    p.includes('퀴즈') ||
    p.includes('정답') ||
    p.includes('뼈대') ||
    p.includes('질문') ||
    p.includes('대답')
  ) {
    const existingScoreVar = project?.variables?.find((v) => v.name === '점수');
    const scoreVarId = existingScoreVar?.id || 'var_score';
    const isScaffold = learningMode === 'scaffold' || p.includes('뼈대');
    const quizCode = isScaffold
      ? `def when_start():
    xy(-110, -35)
    set_size(75)
    show()
    점수 = 0
    show_var("점수")
    ask("엔트리에서 같은 동작을 여러 번 할 때 쓰는 블록은? (반복/선택)")
    if answer() == "반복":
        say_t("🧩 정답! 여기에 점수 +10 블록을 직접 넣어 보세요!", 2)
    else:
        say_t("🧩 오답! 여기에 아쉬워하는 안내 블록을 직접 넣어 보세요!", 2)`
      : `def when_start():
    xy(-110, -35)
    set_size(75)
    show()
    점수 = 0
    show_var("점수")
    ask("엔트리에서 같은 동작을 여러 번 할 때 쓰는 블록은? (반복/선택)")
    if answer() == "반복":
        점수 += 10
        say_t("정답이에요! 10점을 얻었어요!", 2)
    else:
        say_t("아쉬워요! 정답은 '반복'이에요.", 2)`;

    const ctxForQuiz: TranslationContext = {
      project: project || undefined,
      variables: [{ id: scoreVarId, name: '점수' }],
      objects: allObjects,
    };
    const quizScript = validateAndNormalizeAST(
      compilePythonDslToEntryAST(quizCode, ctxForQuiz)
    ).threads;

    const newObjects: NewObjectSpec[] = [
      {
        id: 'obj_quiz_bg',
        name: '교실 들판 배경',
        officialSpriteName: '들판',
        isBackground: true,
        x: 0,
        y: 0,
      },
      {
        id: 'obj_quiz_title',
        name: '퀴즈 안내 제목',
        objectType: 'textBox',
        text: '초등 SW·AI 퀴즈 도전!',
        x: 0,
        y: 95,
        size: 95,
      },
    ];

    const patches = hasExistingTarget
      ? [
          {
            objectId: effectiveTargetId,
            x: -110,
            y: -35,
            size: 75,
            code: quizCode,
            targetScript: quizScript,
            summary: '퀴즈 출제 및 정답 선택 구조 설정',
          },
        ]
      : [];

    if (!hasExistingTarget) {
      newObjects.push({
        id: 'obj_quiz_host',
        name: '퀴즈 선생님',
        officialSpriteName: '엔트리봇',
        x: -110,
        y: -35,
        size: 75,
        code: quizCode,
        script: quizScript,
      });
    }

    const learningGuide: LearningGuide = {
      concepts: ['순차', '선택', '변수'],
      algorithmSteps: isScaffold
        ? [
            '배경, 제목 글상자, 점수 변수(0점) 등 번거로운 기초 세팅을 먼저 준비해요.',
            '묻고 대답 기다리기 블록으로 학생에게 퀴즈 질문을 던져요.',
            '만약 대답 == "반복" 이라면 / 아니면 선택 블록 안에 직접 점수 변화와 반응을 채워 완성해요.',
          ]
        : [
            '배경과 제목을 배치하고 점수 변수를 0으로 초기화해요.',
            '묻고 대답 기다리기 블록으로 사용자의 입력을 받아요.',
            '대답이 "반복"과 같으면 점수를 10점 올리고, 다르면 힌트를 말해요.',
          ],
      whyThisWorks:
        '선택 구조(만약 ~라면 / 아니면)는 사용자가 입력한 대답에 따라 컴퓨터가 서로 다른 길로 행동하게 만들어요. 변수(점수)를 함께 쓰면 맞춘 횟수를 계속 기억해 누적할 수 있어요.',
      tryYourselfMission: isScaffold
        ? '정답일 때 말풍선 아래에 [점수 변수에 10만큼 더하기] 블록을 직접 끼워 넣고 실행해 보세요!'
        : '질문을 내가 만든 문제로 바꾸고, 정답일 때 얻는 점수를 20점으로 바꿔 보세요!',
    };

    const thinking = `[1. 요구사항 분석]
- 학생 요청: "${userPrompt}"
- 목표: 배경, 제목 글상자, 점수 변수 등 지루한 초기 세팅은 자동으로 만들고 선택·변수 알고리즘을 학습합니다.

[2. 블록 설계 및 무대 배치]
- 배경(0, 0), 상단 제목 글상자(0, 95), 출제 캐릭터(-110, -35)로 겹침 없이 배치합니다.
- 변수 '점수'(초깃값 0)를 선언하고 ask_and_wait + if_else로 정답을 판별합니다.

[3. 실행 계획]
- 1단계: '점수' 변수 등록 및 배경·제목 글상자 추가
- 2단계: ${isScaffold ? '핵심 점수 규칙 빈칸이 포함된 퀴즈 뼈대 블록 적용' : '퀴즈 정답 판별 및 점수 누적 블록 적용'}`;

    const actions: AgentAction[] = [
      { action: 'create_variable', id: scoreVarId, name: '점수', value: 0 },
      ...newObjects.map((o) => ({ action: 'add_object' as const, ...o })),
      ...patches.map((pt) => ({
        action: 'patch_script' as const,
        objectId: pt.objectId,
        x: pt.x,
        y: pt.y,
        size: pt.size,
        code: pt.code,
        targetScript: pt.targetScript,
        summary: pt.summary,
      })),
    ];

    const summaryText = isScaffold
      ? '퀴즈 게임 배경·글상자·선택 구조 뼈대 생성'
      : '퀴즈 게임 및 점수 변수 정답 판별 구현';

    const patch: AIPatchAction = {
      type: 'multi_patch',
      actions,
      variables: [{ id: scoreVarId, name: '점수', value: 0 }],
      newObjects,
      patches: patches.length > 0 ? patches : undefined,
      learningGuide,
      summary: summaryText,
    };

    const explanation = isScaffold
      ? `🧩 **퀴즈 게임 뼈대**를 빠르게 만들어 두었어요!\n- 배경, 제목 글상자, 점수 변수와 질문 블록 세팅 완료\n- 이제 **만약 ~라면 / 아니면** 안쪽의 점수 계산과 반응을 직접 완성해 보세요!`
      : `🔍 **퀴즈 게임과 점수 계산 알고리즘**을 완성했어요!\n- 대답이 정답(\`"반복"\`)이면 **점수 +10**, 틀리면 힌트를 알려줘요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 1. Multi-object patch detection
  if (
    allObjects &&
    allObjects.length > 1 &&
    (p.includes('둘 다') ||
      p.includes('함께') ||
      p.includes('모두') ||
      p.includes('동시') ||
      p.includes('상호작용') ||
      p.includes('충돌') ||
      p.includes('각각') ||
      (p.includes('엔트리봇') && (p.includes('장애물') || p.includes('별') || p.includes('공') || p.includes('적'))))
  ) {
    const obj0 =
      allObjects.find((o) => o.name.includes('엔트리봇')) ||
      allObjects.find((o) => p.includes(o.name.toLowerCase())) ||
      allObjects[0];
    const obj1 =
      allObjects.find((o) => o.id !== obj0.id && o.name.includes('장애물')) ||
      allObjects.find((o) => o.id !== obj0.id && p.includes(o.name.toLowerCase())) ||
      allObjects.find((o) => o.id !== obj0.id) ||
      allObjects[1];

    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: '${obj0.name}'과 '${obj1.name}' 2개 오브젝트를 동시에 조작하고, 충돌 시 점수가 감점되는 상호작용을 구성합니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 타겟 오브젝트 1: '${obj0.name}' (방향키 조작 및 충돌 감지)
- 타겟 오브젝트 2: '${obj1.name}' (우측에서 좌측으로 무한 순찰)
- 변수: '점수' (초깃값 10, 충돌 시 -1점)

[3. 실행 계획]
- 1단계: '점수' 변수 등록
- 2단계: '${obj0.name}' 충돌 감지 및 이동 블록 적용
- 3단계: '${obj1.name}' 왼쪽 순찰 블록 적용`;

    const rawScriptObj0: EntryThread[] = [
      [
        { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
        { type: 'locate_xy', params: [-140, 0, null] },
        {
          type: 'repeat_inf',
          params: [null],
          statements: [
            [
              {
                type: '_if',
                params: [{ type: 'reach_something', params: [null, obj1.id, null] }, null],
                statements: [
                  [
                    { type: 'dialog_time', params: ['앗! 부딪혔다!', 1, 'speak', null] },
                    { type: 'change_variable', params: ['var_score', -1, null] },
                  ],
                ],
              },
            ],
          ],
        },
      ],
      [
        { type: 'when_some_key_pressed', params: [null, '39'], x: 40, y: 220 },
        { type: 'move_x', params: [15, null] },
        { type: 'change_to_next_shape', params: ['next', null] },
      ],
      [
        { type: 'when_some_key_pressed', params: [null, '37'], x: 260, y: 220 },
        { type: 'move_x', params: [-15, null] },
        { type: 'change_to_next_shape', params: ['next', null] },
      ],
    ];

    const rawScriptObj1: EntryThread[] = [
      [
        { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
        { type: 'locate_xy', params: [180, 0, null] },
        {
          type: 'repeat_inf',
          params: [null],
          statements: [
            [
              { type: 'move_x', params: [-7, null] },
              {
                type: '_if',
                params: [{ type: 'reach_something', params: [null, 'wall_left', null] }, null],
                statements: [[{ type: 'locate_x', params: [220, null] }]],
              },
            ],
          ],
        },
      ],
    ];

    const scriptObj0 = validateAndNormalizeAST(rawScriptObj0).threads;
    const scriptObj1 = validateAndNormalizeAST(rawScriptObj1).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '반복', '선택', '변수'],
      algorithmSteps: [
        `'${obj0.name}'은 (-140, 0)에서 시작하고 '${obj1.name}'은 (180, 0)에서 왼쪽으로 이동해요.`,
        `'${obj1.name}'이 왼쪽 벽에 닿으면 다시 오른쪽(x: 220)으로 돌아와 반복해요.`,
        `'${obj0.name}'이 '${obj1.name}'에 닿았는지 계속 확인하고, 닿으면 점수를 1점 줄여요.`,
      ],
      whyThisWorks:
        '두 오브젝트가 각자의 반복 블록 안에서 동시에 움직이기 때문에, 장애물은 계속 다가오고 주인공은 매 순간 충돌 여부를 검사하며 반응할 수 있어요.',
      tryYourselfMission: `장애물의 이동 속도 -7을 -12로 바꾸어 난이도를 높여 보세요!`,
    };

    const actions: AgentAction[] = [
      { action: 'create_variable', id: 'var_score', name: '점수', value: 10 },
      { action: 'patch_script', objectId: obj0.id, targetScript: scriptObj0, summary: `'${obj0.name}' 키보드 조작 및 충돌 감지` },
      { action: 'patch_script', objectId: obj1.id, targetScript: scriptObj1, summary: `'${obj1.name}' 좌측 순찰 이동` },
    ];

    const patch: AIPatchAction = {
      type: 'multi_patch',
      actions,
      patches: [
        { objectId: obj0.id, targetScript: scriptObj0, summary: `'${obj0.name}' 키보드 조작 및 충돌 감지` },
        { objectId: obj1.id, targetScript: scriptObj1, summary: `'${obj1.name}' 좌측 순찰 이동` },
      ],
      variables: [{ id: 'var_score', name: '점수', value: 10 }],
      learningGuide,
      summary: `'${obj0.name}' 및 '${obj1.name}' 2개 오브젝트 동시 스크립트 수정`,
    };

    const explanation = `⚡ **'${obj0.name}'**과 **'${obj1.name}'** 2개 오브젝트의 동작을 동시에 만들었어요!\n- **${obj0.name}**: 방향키 조작 및 ${obj1.name}과 충돌 시 말풍선(-1점)\n- **${obj1.name}**: 오른쪽에서 왼쪽으로 무한 순찰 이동`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 2. Open Modal request (모달, 팝업, 에셋, 라이브러리)
  if (p.includes('모달') || p.includes('팝업') || p.includes('라이브러리') || p.includes('에셋 선택') || p.includes('스프라이트 선택')) {
    const modalType = (p.includes('소리') ? 'sound' : p.includes('모양') || p.includes('사진') ? 'picture' : p.includes('확장') ? 'expansion' : p.includes('인공지능') || p.includes('ai') ? 'aiUtilize' : 'sprite') as any;

    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 직접 그림이나 소리를 골라 넣을 수 있도록 오브젝트 보관함(${modalType})을 엽니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 보관함 창 열기 액션 준비

[3. 실행 계획]
- 1단계: 오브젝트 보관함 창을 열어 원하는 모양이나 소리를 고르게 합니다.`;

    const learningGuide: LearningGuide = {
      concepts: ['순차'],
      algorithmSteps: [
        '오브젝트 보관함에서 마음에 드는 캐릭터나 배경, 소리를 찾아 선택해요.',
        '무대에 추가하기 버튼을 눌러 내 작품에 가져와요.',
      ],
      whyThisWorks: '엔트리의 다양한 공식 그림과 소리를 활용하면 내가 상상한 이야기를 더 생생하게 표현할 수 있어요.',
      tryYourselfMission: '마음에 드는 새 오브젝트를 하나 추가한 뒤 시작하기 버튼을 눌러 보세요!',
    };

    const actions: AgentAction[] = [
      { action: 'open_modal', modalType, message: `오브젝트 보관함(${modalType})을 열었습니다.` },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: effectiveTargetId,
      actions,
      learningGuide,
      summary: `오브젝트 보관함(${modalType}) 열기`,
    };

    const explanation = `📦 **오브젝트 보관함**을 열었어요!\n- 원하는 캐릭터, 모양, 소리를 자유롭게 선택해 보세요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 3. Scene management
  if (p.includes('장면') && (p.includes('추가') || p.includes('생성') || p.includes('만들'))) {
    const sceneId = `scene_${Date.now()}`;
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 다음 단계로 넘어갈 수 있도록 '2단계 장면'을 새로 만들고 시작 블록을 연결합니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 신규 장면: '2단계 장면'
- 2번째 장면이 시작되었을 때 반갑게 인사하는 블록을 구성합니다.

[3. 실행 계획]
- 1단계: '2단계 장면' 추가
- 2단계: 장면 시작 블록과 말하기 블록 연결`;

    const rawSceneScript: EntryThread[] = [
      [
        { type: 'when_scene_start', params: [null], x: 40, y: 50 },
        { type: 'dialog', params: ['2단계 장면에 오신 것을 환영합니다!', 'speak'] },
      ],
    ];
    const validatedSceneScript = validateAndNormalizeAST(rawSceneScript).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '신호'],
      algorithmSteps: [
        '새 장면(2단계 장면)을 프로젝트에 추가해요.',
        '"장면이 시작되었을 때" 블록 아래에 인사말 말하기 블록을 연결해요.',
      ],
      whyThisWorks: '장면을 나누면 시작 화면, 게임 화면, 결과 화면을 깔끔하게 분리해서 각각 다른 블록을 실행할 수 있어요.',
      tryYourselfMission: '1번째 장면에서 특정 키를 누르면 [다음 장면 시작하기] 블록이 실행되게 연결해 보세요!',
    };

    const actions: AgentAction[] = [
      { action: 'patch_script', objectId: effectiveTargetId, targetScript: validatedSceneScript, summary: '2단계 장면 시작 블록' },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: effectiveTargetId,
      actions,
      targetScript: validatedSceneScript,
      newScenes: [{ id: sceneId, name: '2단계 장면' }],
      learningGuide,
      summary: '2단계 장면 추가 및 시작 블록 작성',
    };

    const explanation = `🎬 **'2단계 장면'**을 새로 만들고 시작 블록을 준비했어요!\n- 장면 전환과 안내 말풍선 준비 완료`;
    const jsonBlock = JSON.stringify({ actions, newScenes: patch.newScenes, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 4. Object Addition logic (장애물, 바위, 별, 공, 몬스터, 우주선, 글상자 등)
  if (
    p.includes('오브젝트') ||
    p.includes('장애물') ||
    p.includes('바위') ||
    p.includes('몬스터') ||
    p.includes('아이템') ||
    p.includes('황금 별') ||
    p.includes('통통볼') ||
    p.includes('축구공') ||
    p.includes('우주선') ||
    p.includes('글상자') ||
    (p.includes('추가') &&
      (p.includes('공') || p.includes('별') || p.includes('적') || p.includes('하트') || p.includes('로켓')))
  ) {
    let spec: NewObjectSpec = {
      name: '바위 장애물',
      officialSpriteName: '바위',
      template: 'obstacle',
      x: 180,
      y: -40,
      script: [
        [
          { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
          {
            type: 'repeat_inf',
            params: [null],
            statements: [
              [
                { type: 'move_x', params: [-8, null] },
                {
                  type: '_if',
                  params: [
                    { type: 'reach_something', params: [null, 'wall_left', null] },
                    null,
                  ],
                  statements: [[{ type: 'locate_x', params: [220, null] }]],
                },
              ],
            ],
          },
        ],
      ],
    };

    let guide: LearningGuide = {
      concepts: ['순차', '반복', '선택'],
      algorithmSteps: [
        '바위 장애물을 오른쪽(x: 180, y: -40)에 배치해요.',
        '계속 반복하기 안에서 x좌표를 -8씩 줄여 왼쪽으로 이동해요.',
        '만약 왼쪽 벽에 닿으면 x: 220 위치로 되돌아가 다시 다가와요.',
      ],
      whyThisWorks: '왼쪽으로 조금씩 이동하다가 벽에 닿았을 때 오른쪽 끝으로 순간 이동시키면, 장애물 1개만으로도 끝없이 다가오는 게임 효과를 만들 수 있어요.',
      tryYourselfMission: '바위의 이동 값 -8을 -15로 바꾸면 얼마나 빠르게 다가오는지 확인해 보세요!',
    };

    if (p.includes('공') || p.includes('볼')) {
      spec = {
        name: '통통볼',
        template: 'ball',
        officialSpriteName: '축구공',
        x: 0,
        y: 60,
        script: [
          [
            { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
            { type: 'direction_absolute', params: [45, null] },
            {
              type: 'repeat_inf',
              params: [null],
              statements: [
                [
                  { type: 'move_direction', params: [10, null] },
                  { type: 'bounce_wall', params: [null] },
                ],
              ],
            },
          ],
        ],
      };
      guide = {
        concepts: ['순차', '반복'],
        algorithmSteps: [
          '통통볼의 이동 방향을 45도 대각선으로 정해요.',
          '계속 반복하기 안에서 10만큼 이동하고 벽에 닿으면 튕겨요.',
        ],
        whyThisWorks: '대각선(45도) 방향으로 계속 이동하면서 화면 끝에 닿으면 튕기기 블록을 실행하면 공이 사방으로 자연스럽게 튕겨 다녀요.',
        tryYourselfMission: '이동 방향 45도를 25도나 70도로 바꾸어 튕기는 각도가 어떻게 달라지는지 살펴보세요!',
      };
    } else if (p.includes('별') || p.includes('아이템') || p.includes('코인')) {
      const collisionTarget = effectiveTargetId;
      spec = {
        name: '황금 별',
        officialSpriteName: '별',
        template: 'star',
        x: 120,
        y: 40,
        script: [
          [
            { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
            {
              type: 'repeat_inf',
              params: [null],
              statements: [
                [
                  { type: 'rotate_relative', params: [5, null] },
                  {
                    type: '_if',
                    params: [
                      { type: 'reach_something', params: [null, collisionTarget, null] },
                      null,
                    ],
                    statements: [
                      [
                        { type: 'change_variable', params: ['var_score', 10, null] },
                        {
                          type: 'locate_xy',
                          params: [
                            { type: 'calc_rand', params: [null, -180, null, 180, null] },
                            { type: 'calc_rand', params: [null, -90, null, 90, null] },
                            null,
                          ],
                        },
                      ],
                    ],
                  },
                ],
              ],
            },
          ],
        ],
      };
      guide = {
        concepts: ['반복', '선택', '변수'],
        algorithmSteps: [
          '황금 별이 제자리에서 조금씩 회전하며 반짝여요.',
          '엔트리봇에 닿았는지 계속 확인해요.',
          '닿으면 점수를 10점 올리고 무작위(랜덤) 위치로 순간 이동해요.',
        ],
        whyThisWorks: '무작위 수 블록으로 x(-180~180)와 y(-90~90) 좌표를 매번 다르게 뽑아주면 별이 무대 밖으로 나가지 않으면서 매번 새로운 곳에 나타나요.',
        tryYourselfMission: '회전 각도 5를 15로 늘리거나, 별에 닿았을 때 얻는 점수를 50점으로 바꿔 보세요!',
      };
    }

    if (spec.script) {
      spec.script = validateAndNormalizeAST(spec.script).threads;
    }

    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: '${spec.name}' 오브젝트를 새로 추가하고 무대에서 자동으로 움직이는 블록을 연결합니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 신규 오브젝트: '${spec.name}' (위치: (${spec.x}, ${spec.y}))
- ${p.includes('별') ? "점수 획득을 위한 '점수' 변수 등록" : '반복 이동 및 조건 확인 블록 설계'}

[3. 실행 계획]
- ${p.includes('별') ? `1단계: '점수' 변수 만들기\n- 2단계: '${spec.name}' 오브젝트 추가` : `1단계: '${spec.name}' 오브젝트 무대에 추가`}`;

    const actions: AgentAction[] = [
      ...(p.includes('별') ? [{ action: 'create_variable' as const, id: 'var_score', name: '점수', value: 0 }] : []),
      { action: 'add_object', ...spec },
    ];

    const patch: AIPatchAction = {
      type: 'add_object',
      actions,
      newObjects: [spec],
      variables: p.includes('별') ? [{ id: 'var_score', name: '점수', value: 0 }] : undefined,
      learningGuide: guide,
      summary: `'${spec.name}' 새 오브젝트 추가 및 블록 설정`,
    };

    const explanation = `✨ **'${spec.name}'** 오브젝트를 무대에 새로 추가하고 동작 블록을 만들었어요!\n- 처음 위치: \`(${spec.x}, ${spec.y})\`\n- 시작하기 버튼을 누르면 바로 움직이기 시작해요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide: guide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide: guide,
    };
  }

  // 5. Jump logic (점프, jump, 스페이스바)
  if (p.includes('점프') || p.includes('jump')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 스페이스바를 눌렀을 때 엔트리봇이 위로 올라갔다가 부드럽게 다시 내려와 착지하는 점프 동작을 만듭니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 타겟 오브젝트: 엔트리봇
- 횟수 반복 블록과 y좌표 바꾸기 블록(위로 +12, 아래로 -12)을 대칭으로 배치해 점프를 구현합니다.

[3. 실행 계획]
- 1단계: 시작 시 앞으로 걸어가며 벽에 튕기는 블록 연결
- 2단계: 스페이스 키를 눌렀을 때 상승·하강 반복 블록 배치`;

    const rawJumpScript: EntryThread[] =
      learningMode === 'scaffold'
        ? [
            [
              { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
              {
                type: 'repeat_inf',
                params: [null],
                statements: [
                  [
                    { type: 'move_direction', params: [2, null] },
                    { type: 'change_to_next_shape', params: ['next', null] },
                    { type: 'wait_second', params: [0.1, null] },
                    { type: 'bounce_wall', params: [null] },
                  ],
                ],
              },
            ],
            [
              { type: 'when_some_key_pressed', params: [null, '32'], x: 40, y: 220 },
              {
                type: 'repeat_basic',
                params: [8, null],
                statements: [[{ type: 'move_y', params: [12, null] }]],
              },
              {
                type: 'dialog_time',
                params: ['🧩 내려오는 반복 블록을 직접 붙여 보세요!', 2, 'speak', null],
              },
            ],
          ]
        : [
            [
              { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
              {
                type: 'repeat_inf',
                params: [null],
                statements: [
                  [
                    { type: 'move_direction', params: [2, null] },
                    { type: 'change_to_next_shape', params: ['next', null] },
                    { type: 'wait_second', params: [0.1, null] },
                    { type: 'bounce_wall', params: [null] },
                  ],
                ],
              },
            ],
            [
              { type: 'when_some_key_pressed', params: [null, '32'], x: 40, y: 220 },
              {
                type: 'repeat_basic',
                params: [8, null],
                statements: [[{ type: 'move_y', params: [12, null] }]],
              },
              {
                type: 'wait_second',
                params: [0.05, null],
              },
              {
                type: 'repeat_basic',
                params: [8, null],
                statements: [[{ type: 'move_y', params: [-12, null] }]],
              },
            ],
          ];

    const jumpScript = validateAndNormalizeAST(rawJumpScript).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '반복'],
      algorithmSteps: [
        '시작하기를 누르면 엔트리봇이 앞으로 걸어가며 모양을 바꿔요.',
        '스페이스 키를 누르면 y좌표를 +12씩 8번 반복해 위로 올라가요.',
        '잠깐 기다린 뒤 y좌표를 -12씩 8번 반복해 제자리로 내려와요.',
      ],
      whyThisWorks:
        '한 번에 +96을 이동하면 순간 이동처럼 보이지만, +12씩 8번 나누어 반복하면 눈에 보이는 부드러운 점프 움직임이 돼요. 올라간 만큼(+96) 똑같이 내려오면(-96) 원래 바닥 높이에 정확히 착지해요.',
      tryYourselfMission: '올라가는 반복 횟수 8을 12로 바꾸면 점프 높이가 얼마나 높아지는지 실험해 보세요! (내려오는 횟수도 같이 맞춰 주세요)',
    };

    const actions: AgentAction[] = [
      {
        action: 'patch_script',
        objectId: effectiveTargetId,
        targetScript: jumpScript,
        summary: '스페이스바 점프 및 전진 걷기 적용',
      },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: effectiveTargetId,
      targetScript: jumpScript,
      learningGuide,
      summary: '스페이스바(Space) 점프 및 전진 걷기 적용',
    };

    const explanation = `🚀 **스페이스바 점프 기능**을 적용했어요!\n- **스페이스바**를 누르면 위로 올라갔다가(\`+12\` × 8번) 바닥으로 내려와 착지(\`-12\` × 8번)해요.\n- 시작 시 앞으로 걸어가며 벽에 닿으면 튕겨요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 6. 4-way arrow keys (방향키, 조작, 이동, arrow, move)
  if (p.includes('방향키') || p.includes('조작') || p.includes('이동') || p.includes('arrow') || p.includes('move')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 상/하/좌/우 화살표 키를 눌렀을 때 엔트리봇이 4방향으로 움직이도록 블록을 구성합니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 타겟 오브젝트: 엔트리봇
- 오른쪽/왼쪽 키는 x좌표를 ±15 바꾸고, 위/아래 키는 y좌표를 ±15 바꾸도록 4개의 키보드 이벤트를 배치합니다.

[3. 실행 계획]
- 1단계: 엔트리봇에 4방향 키보드 이벤트 블록을 등록합니다.`;

    const rawArrowScript: EntryThread[] = [
      [
        { type: 'when_some_key_pressed', params: [null, '39'], x: 40, y: 50 },
        { type: 'move_x', params: [15, null] },
        { type: 'change_to_next_shape', params: ['next', null] },
      ],
      [
        { type: 'when_some_key_pressed', params: [null, '37'], x: 40, y: 150 },
        { type: 'move_x', params: [-15, null] },
        { type: 'change_to_next_shape', params: ['next', null] },
      ],
      [
        { type: 'when_some_key_pressed', params: [null, '38'], x: 260, y: 50 },
        { type: 'move_y', params: [15, null] },
      ],
      [
        { type: 'when_some_key_pressed', params: [null, '40'], x: 260, y: 150 },
        { type: 'move_y', params: [-15, null] },
      ],
    ];

    const arrowScript = validateAndNormalizeAST(rawArrowScript).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '선택'],
      algorithmSteps: [
        '오른쪽 화살표(→)를 누르면 x좌표를 +15 바꾸고 걷는 모양으로 바꿔요.',
        '왼쪽 화살표(←)를 누르면 x좌표를 -15 바꾸고 걷는 모양으로 바꿔요.',
        '위쪽(↑)/아래쪽(↓) 화살표를 누르면 y좌표를 각각 +15, -15 바꿔요.',
      ],
      whyThisWorks:
        '엔트리 무대는 가로축(x)과 세로축(y) 좌표평면으로 되어 있어요. 오른쪽·위는 +값, 왼쪽·아래는 -값을 더하면 캐릭터를 원하는 방향으로 정확하게 조종할 수 있어요.',
      tryYourselfMission: '이동 거리 15를 30으로 바꾸면 캐릭터가 얼마나 크게 성큼성큼 움직이는지 확인해 보세요!',
    };

    const actions: AgentAction[] = [
      {
        action: 'patch_script',
        objectId: effectiveTargetId,
        targetScript: arrowScript,
        summary: '상/하/좌/우 4방향 방향키 조작 블록 적용',
      },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: effectiveTargetId,
      targetScript: arrowScript,
      learningGuide,
      summary: '상/하/좌/우 4방향 방향키 조작 블록 적용',
    };

    const explanation = `🎮 **4방향 화살표 키 조작 블록**을 적용했어요!\n- **좌/우 화살표(←, →)**: x좌표 ±15 이동 및 걷는 모양 변경\n- **상/하 화살표(↑, ↓)**: y좌표 ±15 이동`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 7. Score & Variable logic (점수, 변수, 클릭, score)
  if (p.includes('점수') || p.includes('타이머') || p.includes('변수') || p.includes('score') || p.includes('클릭')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: '점수' 변수를 만들고, 오브젝트를 클릭할 때마다 점수가 10점씩 올라가게 만듭니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 변수: '점수' (초깃값 0)
- 시작하기 클릭 시 점수를 0으로 초기화하고 순찰 이동, 오브젝트 클릭 시 점수 +10 블록 배치

[3. 실행 계획]
- 1단계: '점수' 변수 생성
- 2단계: 클릭 시 점수 증가 및 말풍선 블록 등록`;

    const rawScoreScript: EntryThread[] = [
      [
        { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
        { type: 'set_variable', params: ['var_score', '0', null] },
        { type: 'dialog_time', params: ['나를 클릭하면 점수가 올라가!', 2, 'speak', null] },
        {
          type: 'repeat_inf',
          params: [null],
          statements: [
            [
              { type: 'move_direction', params: [5, null] },
              { type: 'bounce_wall', params: [null] },
              { type: 'wait_second', params: [0.2, null] },
              { type: 'change_to_next_shape', params: ['next', null] },
            ],
          ],
        },
      ],
      [
        { type: 'when_object_click', params: [null], x: 300, y: 50 },
        { type: 'change_variable', params: ['var_score', 10, null] },
        { type: 'dialog_time', params: ['나를 잡았다! +10점!', 1, 'speak', null] },
      ],
    ];

    const scoreScript = validateAndNormalizeAST(rawScoreScript).threads;

    const learningGuide: LearningGuide = {
      concepts: ['순차', '반복', '변수'],
      algorithmSteps: [
        '시작하기를 누르면 점수 변수를 0으로 초기화해요.',
        '계속 반복하기 안에서 엔트리봇이 무대를 돌아다녀요.',
        '엔트리봇을 마우스로 클릭하면 점수에 10을 더하고 말풍선을 띄워요.',
      ],
      whyThisWorks:
        '변수는 점수를 저장해 두는 상자예요. 시작할 때 상자를 0으로 비워 두고(초기화), 클릭할 때마다 10씩 더하면 점수가 차곡차곡 쌓여요.',
      tryYourselfMission: '클릭했을 때 오르는 점수를 10에서 50으로 바꾸거나, 이동 속도 5를 10으로 높여 보세요!',
    };

    const actions: AgentAction[] = [
      { action: 'create_variable', id: 'var_score', name: '점수', value: 0 },
      { action: 'patch_script', objectId: effectiveTargetId, targetScript: scoreScript, summary: '점수 변수 생성 및 클릭 시 +10점 획득 적용' },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: effectiveTargetId,
      variables: [{ id: 'var_score', name: '점수', value: 0 }],
      targetScript: scoreScript,
      learningGuide,
      summary: '점수 변수 생성 및 클릭 시 +10점 획득 적용',
    };

    const explanation = `⏱️ **'점수' 변수**를 만들고 **클릭 놀이**를 연결했어요!\n- 시작하기를 누르면 점수가 0으로 초기화돼요.\n- 오브젝트를 클릭할 때마다 점수가 10점씩 올라가고 말풍선으로 알려줘요.`;
    const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
      learningGuide,
    };
  }

  // 8. General Fallback Preset
  const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 요청한 동작에 맞게 움직이고 화면 끝에서 튕기는 기본 상호작용 블록을 설계합니다.

[2. 필요 변수/오브젝트 및 블록 설계]
- 타겟 오브젝트: 엔트리봇
- 시작하기 클릭 이벤트 아래에 말풍선 안내와 계속 반복 이동 블록을 연결합니다.

[3. 실행 계획]
- 1단계: 타겟 오브젝트에 기본 이동 및 반복 블록 적용`;

  const rawPatrolScript: EntryThread[] = [
    [
      { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
      { type: 'dialog_time', params: [`${userPrompt} 동작 시작!`, 1.5, 'speak', null] },
      {
        type: 'repeat_inf',
        params: [null],
        statements: [
          [
            { type: 'move_direction', params: [6, null] },
            { type: 'change_to_next_shape', params: ['next', null] },
            { type: 'wait_second', params: [0.15, null] },
            { type: 'bounce_wall', params: [null] },
          ],
        ],
      },
    ],
  ];

  const patrolScript = validateAndNormalizeAST(rawPatrolScript).threads;

  const learningGuide: LearningGuide = {
    concepts: ['순차', '반복'],
    algorithmSteps: [
      '시작하기 버튼을 누르면 반가운 인사말을 1.5초 동안 말해요.',
      '계속 반복하기 안에서 6만큼 이동하고 다음 모양으로 바꿔요.',
      '화면 끝에 닿으면 자동으로 방향을 튕겨요.',
    ],
    whyThisWorks:
      '이동하기와 다음 모양으로 바꾸기 사이에 짧은 기다리기(0.15초)를 넣으면 캐릭터가 실제로 걸어가는 것처럼 자연스럽게 보여요.',
    tryYourselfMission: '기다리기 0.15초를 0.05초로 줄이면 걸음 속도가 얼마나 빨라지는지 확인해 보세요!',
  };

  const actions: AgentAction[] = [
    { action: 'patch_script', objectId: effectiveTargetId, targetScript: patrolScript, summary: `${userPrompt} 기능 블록 적용` },
  ];

  const patch: AIPatchAction = {
    type: 'partial_patch',
    actions,
    objectId: effectiveTargetId,
    targetScript: patrolScript,
    learningGuide,
    summary: `${userPrompt} 기능 블록 적용`,
  };

  const explanation = `✅ 요청하신 **"${userPrompt}"** 동작에 맞춰 앞으로 이동하며 벽에 닿으면 튕기는 블록을 만들었어요!`;
  const jsonBlock = JSON.stringify({ actions, learningGuide, summary: patch.summary }, null, 2);

  return {
    content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
    patch,
    thinking,
    thinkingSteps: parseThinkingSteps(thinking, true),
    actions,
    learningGuide,
  };
}

/** Backwards-compatible alias for generateSmartPresetResponse */
export const generateSmartMockPatch = generateSmartPresetResponse;


/**
 * Build a TranslationContext combining current project state + newly declared variables/lists/messages/scenes/objects
 */
function buildTranslationContext(
  project?: EntryProject | null,
  parsed?: any
): TranslationContext {
  const variables = [
    ...(project?.variables || []).map((v) => ({ id: v.id, name: v.name })),
    ...(Array.isArray(parsed?.variables) ? parsed.variables : [])
      .filter((v: any) => v && v.name)
      .map((v: any) => ({ id: v.id || `var_${v.name}`, name: v.name })),
  ];
  const lists = [
    ...((project as any)?.lists || []).map((l: any) => ({ id: l.id, name: l.name })),
    ...(Array.isArray(parsed?.lists) ? parsed.lists : [])
      .filter((l: any) => l && l.name)
      .map((l: any) => ({ id: l.id || `list_${l.name}`, name: l.name })),
  ];
  const messages = [
    ...(project?.messages || []).map((m) => ({ id: m.id, name: m.name })),
    ...(Array.isArray(parsed?.messages) ? parsed.messages : [])
      .filter((m: any) => m && m.name)
      .map((m: any) => ({ id: m.id || `msg_${m.name}`, name: m.name })),
  ];
  const scenes = [
    ...(project?.scenes || []).map((s) => ({ id: s.id, name: s.name })),
    ...(Array.isArray(parsed?.newScenes) ? parsed.newScenes : [])
      .filter((s: any) => s && s.name)
      .map((s: any) => ({ id: s.id || `scene_${s.name}`, name: s.name })),
  ];
  const objects = [
    ...(project?.objects || []).map((o) => ({
      id: o.id,
      name: o.name,
      pictures: o.sprite?.pictures?.map((p) => ({ id: p.id, name: p.name })),
      sounds: o.sprite?.sounds?.map((s) => ({ id: s.id, name: s.name })),
    })),
    ...(Array.isArray(parsed?.newObjects) ? parsed.newObjects : [])
      .filter((o: any) => o && o.name)
      .map((o: any) => ({ id: o.id || `obj_${o.name}`, name: o.name })),
  ];

  return { variables, lists, messages, scenes, objects };
}

/**
 * Compile `code` (Python DSL) or layout `script` / `targetScript` using the DFS/BFS layout engine
 */
function resolveScriptOrCode(
  rawScript: EntryThread[] | undefined,
  rawCode: string | undefined,
  ctx: TranslationContext
): EntryThread[] | undefined {
  if (typeof rawCode === 'string' && rawCode.trim()) {
    const compiled = compilePythonDslToEntryAST(rawCode, ctx);
    if (compiled.length > 0) {
      const validated = validateAndNormalizeAST(compiled);
      return validated.threads;
    }
  }
  if (Array.isArray(rawScript) && rawScript.length > 0) {
    const validated = validateAndNormalizeAST(rawScript);
    return layoutThreadsAlgorithmically(validated.threads);
  }
  return rawScript;
}

const PATCH_OBJECT_KEYS = [
  'actions',
  'action',
  'patches',
  'objects',
  'newObjects',
  'targetScript',
  'script',
  'code',
  'deletedObjectIds',
  'newScenes',
  'deletedSceneIds',
  'variables',
  'lists',
  'messages',
  'project',
];

function hasPatchKeys(obj: any): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return PATCH_OBJECT_KEYS.some((k) => k in obj && obj[k] !== undefined);
}

/**
 * Extract the parsed patch JSON object from raw LLM output.
 * Handles inner backticks inside JSON strings via balanced `{ ... }` scanning and
 * falls back to matching up to the last closing ``` fence or raw balanced JSON.
 */
function extractJsonPatchPayload(fullResponse: string): any | null {
  if (!fullResponse) return null;

  const tryExtractFrom = (text: string): any | null => {
    if (!text) return null;

    // 1. Try fenced ```json { ... } ``` or ``` { ... } ``` blocks
    const fencedCandidates: any[] = [];
    const fenceRegex = /```(?:json)?\s*\{/gi;
    let m: RegExpExecArray | null;
    while ((m = fenceRegex.exec(text)) !== null) {
      const braceIdx = m.index + m[0].length - 1;
      const balanced = extractBalancedJson(text, braceIdx);
      if (balanced) {
        try {
          const parsed = JSON.parse(balanced.json);
          if (parsed && typeof parsed === 'object') {
            fencedCandidates.push(parsed);
            fenceRegex.lastIndex = balanced.endIndex;
            continue;
          }
        } catch {
          // fall through to last-fence fallback
        }
      }

      // Fallback when inner formatting/backticks prevented balanced match: slice to last closing ```
      const lastFenceIdx = text.lastIndexOf('```');
      if (lastFenceIdx > braceIdx) {
        const inner = text.slice(braceIdx, lastFenceIdx);
        const lastBrace = inner.lastIndexOf('}');
        if (lastBrace !== -1) {
          try {
            const parsed = JSON.parse(inner.slice(0, lastBrace + 1));
            if (parsed && typeof parsed === 'object') {
              fencedCandidates.push(parsed);
            }
          } catch {
            // ignore
          }
        }
      }
    }

    if (fencedCandidates.length > 0) {
      const withPatchKeys = fencedCandidates.filter(hasPatchKeys);
      return withPatchKeys.length > 0
        ? withPatchKeys[withPatchKeys.length - 1]
        : fencedCandidates[fencedCandidates.length - 1];
    }

    // 2. Fallback: raw unfenced balanced JSON object with patch keys
    let pos = 0;
    while (pos < text.length) {
      const braceIdx = text.indexOf('{', pos);
      if (braceIdx === -1) break;
      const balanced = extractBalancedJson(text, braceIdx);
      if (balanced) {
        try {
          const parsed = JSON.parse(balanced.json);
          if (hasPatchKeys(parsed)) {
            return parsed;
          }
        } catch {
          // ignore
        }
        pos = balanced.endIndex;
      } else {
        pos = braceIdx + 1;
      }
    }

    return null;
  };

  // Prefer content outside <thinking>...</thinking> so reasoning examples never hijack real patches
  const strippedThinking = fullResponse.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
  return tryExtractFrom(strippedThinking) ?? tryExtractFrom(fullResponse);
}

export function extractLearningGuideFromResponse(fullResponse: string): LearningGuide | undefined {
  const parsed = extractJsonPatchPayload(fullResponse);
  return normalizeLearningGuide(parsed?.learningGuide);
}

/**
 * Parse the JSON (or Python DSL) code block from raw LLM output into an AIPatchAction
 */
export function parseAIPatchFromResponse(
  fullResponse: string,
  targetId: string,
  project?: EntryProject | null
): AIPatchAction | undefined {
  const parsed = extractJsonPatchPayload(fullResponse);

  // Fallback: if no JSON block was emitted, check if the AI emitted a ```python ... ``` DSL block directly
  if (!parsed) {
    const strippedThinking = fullResponse.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
    const pyMatch =
      strippedThinking.match(/```(?:python|py)\s*([\s\S]*?)```/i) ||
      fullResponse.match(/```(?:python|py)\s*([\s\S]*?)```/i);
    if (pyMatch && pyMatch[1]?.trim()) {
      const ctx = buildTranslationContext(project);
      const compiled = compilePythonDslToEntryAST(pyMatch[1], ctx);
      if (compiled.length > 0) {
        return {
          type: 'partial_patch',
          objectId: targetId,
          code: pyMatch[1],
          targetScript: compiled,
          patches: [{ objectId: targetId, code: pyMatch[1], targetScript: compiled }],
          summary: '파이썬 코드 블록 번역 및 알고리즘 배치 적용',
        };
      }
    }
    return undefined;
  }

  try {
    const parsedLearningGuide = normalizeLearningGuide(parsed.learningGuide);
    const guideField = parsedLearningGuide ? { learningGuide: parsedLearningGuide } : {};
    const translationCtx = buildTranslationContext(project, parsed);

    // 0. Support Multi-Action Tool Execution Schema (parsed.actions)
    if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
      const actions: AgentAction[] = [];
      const variables: Array<{ id?: string; name: string; value: any; variableType?: string }> =
        Array.isArray(parsed.variables) ? [...parsed.variables] : [];
      const lists: Array<{ id?: string; name: string; items?: any[] }> =
        Array.isArray(parsed.lists) ? [...parsed.lists] : [];
      const messages: Array<{ id: string; name: string }> =
        Array.isArray(parsed.messages) ? [...parsed.messages] : [];
      const newScenes: Array<{ id?: string; name: string }> =
        Array.isArray(parsed.newScenes) ? [...parsed.newScenes] : [];
      const deletedSceneIds: string[] = Array.isArray(parsed.deletedSceneIds)
        ? [...parsed.deletedSceneIds]
        : [];
      const deletedObjectIds: string[] = Array.isArray(parsed.deletedObjectIds)
        ? [...parsed.deletedObjectIds]
        : [];
      const newObjects: NewObjectSpec[] = Array.isArray(parsed.newObjects)
        ? parsed.newObjects.map((obj: NewObjectSpec) => {
            const resolvedScript = resolveScriptOrCode(obj.script, obj.code, translationCtx);
            return {
              ...obj,
              ...(resolvedScript ? { script: resolvedScript } : {}),
            };
          })
        : [];
      const patches: Array<{
        objectId: string;
        sceneId?: string;
        x?: number;
        y?: number;
        size?: number;
        scale?: number;
        direction?: number;
        rotation?: number;
        visible?: boolean;
        targetScript: EntryThread[];
        code?: string;
        summary?: string;
      }> = [];

      const pushUniqueId = (arr: string[], val?: string) => {
        if (val && typeof val === 'string' && !arr.includes(val)) {
          arr.push(val);
        }
      };

      for (const act of parsed.actions) {
        if (!act || typeof act !== 'object') continue;
        if (act.action === 'create_variable' && act.name) {
          const varObj = {
            id: act.id || `var_${act.name}`,
            name: act.name,
            value: act.value ?? 0,
            variableType: act.variableType || 'variable',
          };
          if (!variables.some((v) => v.id === varObj.id || v.name === varObj.name)) {
            variables.push(varObj);
          }
          translationCtx.variables = [
            ...(translationCtx.variables || []),
            { id: varObj.id, name: varObj.name },
          ];
          actions.push({ ...act, id: varObj.id });
        } else if (act.action === 'add_object') {
          const rawScript = resolveScriptOrCode(act.script, act.code, translationCtx);
          const validatedScript = rawScript ? validateAndNormalizeAST(rawScript).threads : undefined;
          const objSpec: NewObjectSpec = {
            id: act.id,
            name: act.name || act.officialSpriteName || '새 오브젝트',
            template: act.template,
            officialSpriteName: act.officialSpriteName,
            officialSpriteId: act.officialSpriteId,
            objectType: act.objectType || 'sprite',
            isBackground: act.isBackground,
            sceneId: act.sceneId || act.scene,
            x: act.x,
            y: act.y,
            size: act.size,
            scale: act.scale,
            direction: act.direction,
            rotation: act.rotation,
            visible: act.visible,
            text: act.text,
            code: act.code,
            script: validatedScript,
          };
          newObjects.push(objSpec);
          translationCtx.objects = [
            ...(translationCtx.objects || []),
            { id: objSpec.id || `obj_${objSpec.name}`, name: objSpec.name },
          ];
          actions.push({ ...act, script: validatedScript });
        } else if (act.action === 'patch_script') {
          const objId = act.objectId || targetId;
          const rawScript = resolveScriptOrCode(act.targetScript || act.script, act.code, translationCtx);
          const validatedScript = rawScript ? validateAndNormalizeAST(rawScript).threads : [];
          patches.push({
            objectId: objId,
            sceneId: act.sceneId || act.scene,
            x: act.x,
            y: act.y,
            size: act.size,
            scale: act.scale,
            direction: act.direction,
            rotation: act.rotation,
            visible: act.visible,
            code: act.code,
            targetScript: validatedScript,
            summary: act.summary,
          });
          actions.push({ ...act, objectId: objId, targetScript: validatedScript });
        } else if (act.action === 'open_modal') {
          actions.push(act);
        } else if (act.action === 'delete_object') {
          pushUniqueId(deletedObjectIds, act.objectId || act.id || act.name);
          if (Array.isArray(act.deletedObjectIds)) {
            for (const delId of act.deletedObjectIds) {
              pushUniqueId(deletedObjectIds, delId);
            }
          }
          actions.push(act);
        } else {
          actions.push(act);
        }
      }

      return {
        type: 'multi_patch',
        actions,
        variables: variables.length > 0 ? variables : undefined,
        lists: lists.length > 0 ? lists : undefined,
        messages: messages.length > 0 ? messages : undefined,
        newObjects: newObjects.length > 0 ? newObjects : undefined,
        patches: patches.length > 0 ? patches : undefined,
        deletedObjectIds: deletedObjectIds.length > 0 ? deletedObjectIds : undefined,
        newScenes: newScenes.length > 0 ? newScenes : undefined,
        deletedSceneIds: deletedSceneIds.length > 0 ? deletedSceneIds : undefined,
        objectId: patches[0]?.objectId || targetId,
        targetScript: patches[0]?.targetScript,
        ...guideField,
        summary: parsed.summary || `${actions.length}개 에이전트 액션 순차 실행`,
      };
    }

    // Compile `code` inside `newObjects` if present
    const resolvedNewObjects: NewObjectSpec[] | undefined = Array.isArray(parsed.newObjects)
      ? parsed.newObjects.map((obj: NewObjectSpec) => {
          const resolvedScript = resolveScriptOrCode(obj.script, obj.code, translationCtx);
          return {
            ...obj,
            ...(resolvedScript ? { script: resolvedScript } : {}),
          };
        })
      : undefined;

    // Check for multiple patches / objects with scripts or Python `code`
    const rawPatches: any[] = Array.isArray(parsed.patches)
      ? parsed.patches
      : Array.isArray(parsed.objects)
      ? parsed.objects
      : [];

    const validPatches = rawPatches
      .map((p: any) => {
        const objectId = (p.objectId || p.id || p.name) as string;
        const sceneId = (p.sceneId || p.scene || p.sceneName) as string | undefined;
        const targetScript = resolveScriptOrCode(p.targetScript || p.script, p.code, translationCtx);
        return {
          objectId,
          sceneId,
          x: typeof p.x === 'number' ? p.x : undefined,
          y: typeof p.y === 'number' ? p.y : undefined,
          size: typeof p.size === 'number' ? p.size : undefined,
          scale: typeof p.scale === 'number' ? p.scale : undefined,
          direction: typeof p.direction === 'number' ? p.direction : undefined,
          rotation: typeof p.rotation === 'number' ? p.rotation : undefined,
          visible: typeof p.visible === 'boolean' ? p.visible : undefined,
          code: p.code as string | undefined,
          targetScript: targetScript as EntryThread[],
          summary: p.summary as string | undefined,
        };
      })
      .filter((p) => p.objectId && Array.isArray(p.targetScript) && p.targetScript.length > 0);

    const topLevelScript = resolveScriptOrCode(
      parsed.targetScript || parsed.script,
      parsed.code,
      translationCtx
    );

    const hasNewObjects = Array.isArray(resolvedNewObjects) && resolvedNewObjects.length > 0;
    const hasVariables = Array.isArray(parsed.variables) && parsed.variables.length > 0;
    const hasLists = Array.isArray(parsed.lists) && parsed.lists.length > 0;
    const hasMessages = Array.isArray(parsed.messages) && parsed.messages.length > 0;
    const hasValidPatches = validPatches.length > 0;
    const hasTopLevelScript = Array.isArray(topLevelScript) && topLevelScript.length > 0;
    const hasNewScenes = Array.isArray(parsed.newScenes) && parsed.newScenes.length > 0;
    const hasDeletedSceneIds = Array.isArray(parsed.deletedSceneIds) && parsed.deletedSceneIds.length > 0;
    const hasDeletedObjectIds = Array.isArray(parsed.deletedObjectIds) && parsed.deletedObjectIds.length > 0;

    // Standalone object deletion ONLY when no multi_patch / newObjects / variables / lists / messages / patches / script exist
    if (
      parsed.action !== 'multi_patch' &&
      !hasNewObjects &&
      !hasVariables &&
      !hasLists &&
      !hasMessages &&
      !hasValidPatches &&
      !hasTopLevelScript &&
      (parsed.action === 'delete_object' || hasDeletedObjectIds)
    ) {
      return {
        type: 'delete_object',
        objectId: parsed.objectId,
        deletedObjectIds: hasDeletedObjectIds ? parsed.deletedObjectIds : undefined,
        newScenes: hasNewScenes ? parsed.newScenes : undefined,
        deletedSceneIds: hasDeletedSceneIds ? parsed.deletedSceneIds : undefined,
        ...guideField,
        summary: parsed.summary || '오브젝트 삭제',
      };
    }

    if (validPatches.length > 1 || parsed.action === 'multi_patch') {
      const multiPatches = hasValidPatches
        ? validPatches
        : hasTopLevelScript
        ? [
            {
              objectId: parsed.objectId || targetId,
              sceneId: parsed.sceneId || parsed.scene,
              code: parsed.code as string | undefined,
              targetScript: topLevelScript!,
            },
          ]
        : validPatches;
      return {
        type: 'multi_patch',
        patches: multiPatches,
        objectId: multiPatches[0]?.objectId || parsed.objectId || targetId,
        targetScript: multiPatches[0]?.targetScript,
        newObjects: hasNewObjects ? resolvedNewObjects : undefined,
        deletedObjectIds: hasDeletedObjectIds ? parsed.deletedObjectIds : undefined,
        newScenes: hasNewScenes ? parsed.newScenes : undefined,
        deletedSceneIds: hasDeletedSceneIds ? parsed.deletedSceneIds : undefined,
        variables: hasVariables ? parsed.variables : undefined,
        lists: hasLists ? parsed.lists : undefined,
        messages: hasMessages ? parsed.messages : undefined,
        ...guideField,
        summary:
          parsed.summary ||
          (multiPatches.length > 0
            ? `${multiPatches.length}개 오브젝트 스크립트 동시 수정`
            : hasNewObjects
            ? `${resolvedNewObjects!.length}개 오브젝트 추가 및 설정`
            : '멀티 패치 적용'),
      };
    }

    if (
      (parsed.action === 'add_object' || hasNewObjects) &&
      hasNewObjects &&
      !hasTopLevelScript &&
      !hasValidPatches
    ) {
      return {
        type: 'add_object',
        newObjects: resolvedNewObjects,
        deletedObjectIds: hasDeletedObjectIds ? parsed.deletedObjectIds : undefined,
        newScenes: hasNewScenes ? parsed.newScenes : undefined,
        deletedSceneIds: hasDeletedSceneIds ? parsed.deletedSceneIds : undefined,
        variables: hasVariables ? parsed.variables : undefined,
        lists: hasLists ? parsed.lists : undefined,
        messages: hasMessages ? parsed.messages : undefined,
        ...guideField,
        summary: parsed.summary || '새 오브젝트 추가',
      };
    }

    if (validPatches.length === 1) {
      return {
        type: 'partial_patch',
        objectId: validPatches[0].objectId,
        sceneId: validPatches[0].sceneId,
        x: validPatches[0].x,
        y: validPatches[0].y,
        size: validPatches[0].size,
        scale: validPatches[0].scale,
        direction: validPatches[0].direction,
        rotation: validPatches[0].rotation,
        visible: validPatches[0].visible,
        code: validPatches[0].code,
        targetScript: validPatches[0].targetScript,
        patches: validPatches,
        newObjects: hasNewObjects ? resolvedNewObjects : undefined,
        deletedObjectIds: hasDeletedObjectIds ? parsed.deletedObjectIds : undefined,
        newScenes: hasNewScenes ? parsed.newScenes : undefined,
        deletedSceneIds: hasDeletedSceneIds ? parsed.deletedSceneIds : undefined,
        variables: hasVariables ? parsed.variables : undefined,
        lists: hasLists ? parsed.lists : undefined,
        messages: hasMessages ? parsed.messages : undefined,
        ...guideField,
        summary: parsed.summary || 'AI 블록 스크립트 수정',
      };
    }

    if (parsed.action === 'full_project' && parsed.project) {
      return {
        type: 'full_project',
        fullProject: parsed.project,
        ...guideField,
        summary: parsed.summary || 'AI 전체 프로젝트 갱신',
      };
    }

    if (parsed.action === 'create_variable' && parsed.name) {
      return {
        type: 'create_variable',
        variable: { id: parsed.id, name: parsed.name, value: parsed.value || 0 },
        ...guideField,
        summary: `변수 '${parsed.name}' 생성`,
      };
    }

    if (
      parsed.action === 'partial_patch' ||
      hasTopLevelScript ||
      hasNewScenes ||
      hasDeletedSceneIds ||
      hasDeletedObjectIds ||
      hasVariables ||
      hasLists ||
      hasMessages
    ) {
      const objId = parsed.objectId || targetId;
      const topPatchPlacement = {
        x: typeof parsed.x === 'number' ? parsed.x : undefined,
        y: typeof parsed.y === 'number' ? parsed.y : undefined,
        size: typeof parsed.size === 'number' ? parsed.size : undefined,
        scale: typeof parsed.scale === 'number' ? parsed.scale : undefined,
        direction: typeof parsed.direction === 'number' ? parsed.direction : undefined,
        rotation: typeof parsed.rotation === 'number' ? parsed.rotation : undefined,
        visible: typeof parsed.visible === 'boolean' ? parsed.visible : undefined,
      };
      return {
        type: 'partial_patch',
        objectId: objId,
        sceneId: parsed.sceneId || parsed.scene,
        ...topPatchPlacement,
        code: parsed.code,
        targetScript: topLevelScript,
        patches: hasTopLevelScript
          ? [
              {
                objectId: objId,
                sceneId: parsed.sceneId || parsed.scene,
                ...topPatchPlacement,
                code: parsed.code,
                targetScript: topLevelScript!,
              },
            ]
          : undefined,
        newObjects: hasNewObjects ? resolvedNewObjects : undefined,
        deletedObjectIds: hasDeletedObjectIds ? parsed.deletedObjectIds : undefined,
        newScenes: hasNewScenes ? parsed.newScenes : undefined,
        deletedSceneIds: hasDeletedSceneIds ? parsed.deletedSceneIds : undefined,
        variables: hasVariables ? parsed.variables : undefined,
        lists: hasLists ? parsed.lists : undefined,
        messages: hasMessages ? parsed.messages : undefined,
        ...guideField,
        summary: parsed.summary || 'AI 블록 스크립트 수정',
      };
    }
  } catch (e) {
    console.warn('Failed to parse AI patch JSON:', e);
  }

  return undefined;
}

/**
 * Executes a sequence of multi-action tools (create_variable, add_object, patch_script, open_modal)
 */
export function executeSequentialActions(
  actions: AgentAction[],
  syncEngineInstance: any
): { success: boolean; executedCount: number; results: Array<{ action: string; success: boolean; error?: string }> } {
  const results: Array<{ action: string; success: boolean; error?: string }> = [];
  let allSuccess = true;
  let executedCount = 0;

  for (const act of actions) {
    try {
      if (act.action === 'create_variable' && act.name) {
        const ok = syncEngineInstance.addVariable(
          act.name,
          act.value ?? 0,
          (act.variableType as 'variable' | 'timer') || 'variable',
          act.id
        );
        results.push({ action: act.action, success: ok });
        if (ok) executedCount++;
      } else if (act.action === 'add_object' && (act.name || act.officialSpriteName)) {
        const res = syncEngineInstance.addObject({
          id: act.id,
          name: act.name || act.officialSpriteName || '새 오브젝트',
          objectType: act.objectType || 'sprite',
          isBackground: act.isBackground,
          sceneId: act.sceneId,
          template: act.template,
          officialSpriteName: act.officialSpriteName,
          officialSpriteId: act.officialSpriteId,
          x: act.x,
          y: act.y,
          size: act.size,
          scale: act.scale,
          direction: act.direction,
          rotation: act.rotation,
          visible: act.visible,
          text: act.text,
          code: act.code,
          script: act.script,
        });
        results.push({ action: act.action, success: res.success, error: res.error });
        if (res.success) executedCount++;
      } else if (act.action === 'patch_script' && (act.objectId || act.targetScript || act.code)) {
        const objId = act.objectId || syncEngineInstance.getSelectedObjectId() || '';
        let script = act.targetScript;
        if (act.code && act.code.trim()) {
          script = compilePythonDslToEntryAST(act.code, syncEngineInstance.getTranslationContext());
        }
        if (script && Array.isArray(script)) {
          const val = validateAndNormalizeAST(script);
          const res = syncEngineInstance.applyPartialScriptPatch(objId, val.threads, act.summary, {
            sceneId: act.sceneId,
            x: act.x,
            y: act.y,
            size: act.size,
            scale: act.scale,
            direction: act.direction,
            rotation: act.rotation,
            visible: act.visible,
            code: act.code,
          });
          results.push({ action: act.action, success: res.success, error: res.error });
          if (res.success) executedCount++;
        }
      } else if (act.action === 'open_modal' && act.modalType) {
        try {
          useEntryStore.getState().openAssetModal(act.modalType);
          results.push({ action: act.action, success: true });
          executedCount++;
        } catch (e: any) {
          results.push({ action: act.action, success: false, error: e.message || String(e) });
        }
      } else if (act.action === 'delete_object' && act.objectId) {
        syncEngineInstance.removeObject(act.objectId);
        results.push({ action: act.action, success: true });
        executedCount++;
      }
    } catch (err: any) {
      allSuccess = false;
      results.push({ action: act.action, success: false, error: err.message || String(err) });
    }
  }

  return { success: allSuccess, executedCount, results };
}

export interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface SendChatOptions {
  history?: ChatHistoryTurn[];
  signal?: AbortSignal;
  learningMode?: LearningMode;
  onStatus?: (status: string) => void;
}

/**
 * Combine a 120s provider timeout signal with an optional user AbortSignal
 */
function formatLiveStreamPreview(nativeThinking: string, fullResponse: string): string {
  const thinkTrimmed = nativeThinking.trim();
  if (!thinkTrimmed) return fullResponse;
  if (/<think(?:ing)?>/i.test(fullResponse)) {
    return fullResponse;
  }
  return fullResponse
    ? `<thinking>\n${thinkTrimmed}\n</thinking>\n\n${fullResponse}`
    : `<thinking>\n${thinkTrimmed}\n</thinking>`;
}

/**
 * Fetch wrapper supporting SSE streaming (idle chunk timeout + overall cap) as well as
 * non-streaming JSON responses (for proxies or mocked responses).
 */
async function fetchWithStreamingOrJson(params: {
  url: string;
  init: RequestInit;
  externalSignal?: AbortSignal;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxTotalMs?: number;
  onSseEvent?: (dataStr: string) => void;
}): Promise<{ res: Response; streamed: boolean; jsonData?: any }> {
  const {
    url,
    init,
    externalSignal,
    firstByteTimeoutMs = 120000,
    idleTimeoutMs = 90000,
    maxTotalMs = 360000,
    onSseEvent,
  } = params;

  const controller = new AbortController();
  const forwardAbort = () => {
    try {
      controller.abort((externalSignal as any)?.reason);
    } catch {
      controller.abort();
    }
  };
  if (externalSignal?.aborted) {
    forwardAbort();
  } else if (externalSignal) {
    externalSignal.addEventListener('abort', forwardAbort, { once: true });
  }

  let firstByteTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    controller.abort(new DOMException('응답 대기 시간이 초과되었습니다 (TTFT)', 'TimeoutError'));
  }, firstByteTimeoutMs);

  let maxTotalTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    controller.abort(new DOMException('전체 응답 생성 시간이 초과되었습니다 (Max Total)', 'TimeoutError'));
  }, maxTotalMs);

  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    if (firstByteTimer !== undefined) clearTimeout(firstByteTimer);
    if (maxTotalTimer !== undefined) clearTimeout(maxTotalTimer);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', forwardAbort);
    }
  };

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });

    if (firstByteTimer !== undefined) {
      clearTimeout(firstByteTimer);
      firstByteTimer = undefined;
    }

    if (!res.ok) {
      cleanup();
      return { res, streamed: false };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream') && res.body && onSseEvent) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const resetIdle = () => {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          controller.abort(new DOMException('스트리밍 청크 수신이 장시간 중단되었습니다.', 'TimeoutError'));
        }, idleTimeoutMs);
      };

      resetIdle();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.replace(/\r$/, '').trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          onSseEvent(payload);
        }
      }

      const trailing = (buffer + decoder.decode()).trim();
      if (trailing) {
        for (const rawLine of trailing.split('\n')) {
          const line = rawLine.replace(/\r$/, '').trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          onSseEvent(payload);
        }
      }

      cleanup();
      return { res, streamed: true };
    }

    const jsonData = await res.json();
    cleanup();
    return { res, streamed: false, jsonData };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function countBlocksInThread(blocks: any[]): number {
  if (!Array.isArray(blocks)) return 0;
  let count = 0;
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    count++;
    if (Array.isArray(b.statements)) {
      for (const branch of b.statements) {
        count += countBlocksInThread(branch);
      }
    }
  }
  return count;
}

function summarizeScriptThreads(script: any): any {
  if (!script) return [];
  if (typeof script === 'string') {
    try {
      script = JSON.parse(script);
    } catch {
      return script.length > 240 ? `${script.slice(0, 240)}...` : script;
    }
  }
  if (!Array.isArray(script)) return [];
  return script
    .filter((t) => Array.isArray(t) && t.length > 0)
    .map((t) => ({
      event: t[0]?.type || 'unknown',
      blockCount: countBlocksInThread(t),
      blocksPreview: t
        .slice(0, 5)
        .map((b: any) => b?.type)
        .filter(Boolean),
    }));
}

/**
 * Build a size-bounded summary of the current Entry project, reverse-compiling
 * the selected object's actual block AST into detailed Python-DSL and compacting
 * remaining objects so the LLM understands student blocks without blowing up context.
 */
export function buildCompactProjectSummaryText(
  project: EntryProject | null,
  targetId: string
): string {
  if (!project) return 'No active project';

  const projectLists = [
    ...(Array.isArray((project as any).lists) ? (project as any).lists : []),
    ...(project.variables || []).filter((v) => (v.variableType as string) === 'list'),
  ];

  const decompileCtx: DecompileContext = {
    variables: (project.variables || [])
      .filter((v) => (v.variableType as string) !== 'list')
      .map((v) => ({ id: v.id, name: v.name })),
    lists: projectLists.map((l: any) => ({ id: l.id, name: l.name })),
    messages: (project.messages || []).map((m) => ({ id: m.id, name: m.name })),
    scenes: (project.scenes || []).map((s) => ({ id: s.id, name: s.name })),
    objects: (project.objects || []).map((o) => ({ id: o.id, name: o.name })),
  };

  let otherDslCount = 0;
  const MAX_OTHER_DSL_OBJECTS = 8;

  const mappedObjects = (project.objects || []).map((o, idx) => {
    let parsedScript: any = o.script;
    if (typeof o.script === 'string') {
      try {
        parsedScript = JSON.parse(o.script);
      } catch {
        parsedScript = o.script;
      }
    }

    const isFocused = targetId ? o.id === targetId || o.name === targetId : idx === 0;
    const threadCount = Array.isArray(parsedScript)
      ? parsedScript.filter((t) => Array.isArray(t) && t.length > 0).length
      : 0;
    const blockCount = Array.isArray(parsedScript)
      ? parsedScript.reduce((acc, t) => acc + countBlocksInThread(t), 0)
      : 0;

    let scriptDsl: string | undefined;
    let scriptSummary: any;

    if (isFocused) {
      scriptDsl = decompileEntryScriptToDsl(parsedScript, decompileCtx, {
        maxThreads: 16,
        maxLines: 120,
        maxDepth: 8,
      });
    } else if (otherDslCount < MAX_OTHER_DSL_OBJECTS) {
      otherDslCount++;
      scriptDsl = decompileEntryScriptToDsl(parsedScript, decompileCtx, {
        maxThreads: 4,
        maxLines: 18,
        maxDepth: 4,
      });
    } else {
      scriptSummary = summarizeScriptThreads(parsedScript);
    }

    return {
      id: o.id,
      name: o.name,
      scene: o.scene,
      objectType: o.objectType,
      isSelected: isFocused || undefined,
      entity: o.entity
        ? {
            x: o.entity.x,
            y: o.entity.y,
            direction: o.entity.direction,
            rotation: o.entity.rotation,
            scaleX: o.entity.scaleX,
            scaleY: o.entity.scaleY,
            visible: o.entity.visible,
          }
        : undefined,
      pictures: o.sprite?.pictures?.slice(0, isFocused ? 10 : 4).map((pic) => ({ id: pic.id, name: pic.name })) || [],
      sounds: o.sprite?.sounds?.slice(0, isFocused ? 8 : 3).map((snd) => ({ id: snd.id, name: snd.name })) || [],
      threadCount,
      blockCount,
      ...(scriptDsl !== undefined ? { scriptDsl } : {}),
      ...(scriptSummary !== undefined ? { scriptSummary } : {}),
      ...(typeof o.text === 'string' && o.text ? { text: o.text } : {}),
    };
  });

  const lists = projectLists.map((l: any) => ({ id: l.id, name: l.name }));

  const baseMeta = {
    name: project.name,
    scenes: project.scenes,
    variables: (project.variables || [])
      .filter((v) => (v.variableType as string) !== 'list')
      .map((v) => ({
        id: v.id,
        name: v.name,
        value: v.value,
        variableType: v.variableType,
      })),
    ...(lists.length > 0 ? { lists } : {}),
    messages: (project.messages || []).map((m) => ({
      id: m.id,
      name: m.name,
    })),
  };

  const fullSummary = {
    ...baseMeta,
    objects: mappedObjects,
  };

  const objCount = mappedObjects.length;
  const compactFullJson = JSON.stringify(fullSummary);

  if (objCount <= 2 && compactFullJson.length <= 24000) {
    const pretty = JSON.stringify(fullSummary, null, 2);
    if (pretty.length <= 24000) {
      return pretty;
    }
    return compactFullJson;
  }

  if (compactFullJson.length <= 28000) {
    return compactFullJson;
  }

  // Fallback compaction for very large multi-object projects: keep detailed DSL only on focused object
  const ultraCompactObjects = mappedObjects.map((o, idx) => {
    const isFocused = targetId ? o.id === targetId || o.name === targetId : idx === 0;
    if (isFocused) return o;
    const rawObj = project.objects[idx];
    const { scriptDsl: _dropped, ...rest } = o;
    return {
      ...rest,
      pictures: Array.isArray(o.pictures) ? o.pictures.slice(0, 2) : [],
      sounds: Array.isArray(o.sounds) ? o.sounds.slice(0, 2) : [],
      scriptSummary: summarizeScriptThreads(rawObj?.script),
    };
  });

  return JSON.stringify({ ...baseMeta, objects: ultraCompactObjects });
}

/**
 * Normalize recent conversation history into last <= 6 non-empty turns with strict
 * `user` / `assistant` alternation ending with `assistant` (so appending the new `user` turn is valid).
 */
function normalizeConversationHistory(
  rawHistory: Array<{ role?: string; content?: string; isStreaming?: boolean }> | undefined,
  currentPrompt: string
): ChatHistoryTurn[] {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];

  const cleaned: ChatHistoryTurn[] = [];
  for (const item of rawHistory) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    if (item.isStreaming) continue;

    let text = typeof item.content === 'string' ? item.content.trim() : '';
    if (!text) continue;

    if (
      text === '요구사항을 분석하고 블록을 설계하고 있습니다...' ||
      text === '블록 코드를 설계하고 있습니다...' ||
      text.startsWith('오류가 발생했습니다:') ||
      text === '요청이 사용자에 의해 취소되었습니다.'
    ) {
      continue;
    }

    if (item.role === 'assistant') {
      text = stripJsonCodeBlocks(text).trim();
      if (!text) continue;
    }

    if (text.length > 1500) {
      text = `${text.slice(0, 1500)}...`;
    }

    cleaned.push({ role: item.role, content: text });
  }

  // Avoid duplicating current user prompt if caller already added it to history
  const trimmedPrompt = currentPrompt.trim();
  if (
    cleaned.length > 0 &&
    cleaned[cleaned.length - 1].role === 'user' &&
    cleaned[cleaned.length - 1].content.trim() === trimmedPrompt
  ) {
    cleaned.pop();
  }

  // Take last 6 messages, ensure starts with 'user', strict alternation, ends with 'assistant'
  const recent = cleaned.slice(-6);
  while (recent.length > 0 && recent[0].role !== 'user') {
    recent.shift();
  }

  const alternating: ChatHistoryTurn[] = [];
  for (const turn of recent) {
    const prev = alternating[alternating.length - 1];
    if (prev && prev.role === turn.role) {
      prev.content = `${prev.content}\n\n${turn.content}`;
    } else {
      alternating.push({ ...turn });
    }
  }

  // Since current prompt will be appended as `user`, drop any trailing unanswered `user`
  if (alternating.length > 0 && alternating[alternating.length - 1].role === 'user') {
    alternating.pop();
  }

  return alternating;
}

async function invokeLLMProviderOnce(params: {
  settings: LLMSettings;
  systemPrompt: string;
  turns: ChatHistoryTurn[];
  useCache: boolean;
  signal?: AbortSignal;
  onChunk?: (chunk: string) => void;
}): Promise<{
  fullResponse: string;
  nativeThinking: string;
  cacheInfo: AICacheInfo;
}> {
  const { settings, systemPrompt, turns, useCache, signal, onChunk } = params;
  let fullResponse = '';
  let nativeThinking = '';
  let cacheInfo: AICacheInfo = {
    mode: 'none',
    cachedTokens: 0,
    promptTokens: 0,
    outputTokens: 0,
  };

  if (settings.provider === 'gemini') {
    const modelName = (settings.model || 'gemini-2.5-flash').replace(/^models\//, '');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse&key=${settings.apiKey.trim()}`;

    const initialThinkingConfig = (() => {
      const lvl = settings.thinkingLevel || 'auto';
      if (lvl === 'off') return { thinkingBudget: 0 };
      if (lvl === 'low') return { thinkingBudget: 1024 };
      if (lvl === 'medium') return { thinkingBudget: 8192 };
      if (lvl === 'high') return { thinkingBudget: 24576 };
      return undefined;
    })();

    const geminiContents = turns.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    let cacheResolutionMode: 'explicit' | 'implicit' | 'none' = 'none';
    let activeCacheName: string | undefined;
    let cacheNote: string | undefined;

    const cacheMode = settings.cacheMode || 'auto';
    if (cacheMode !== 'implicit') {
      const resolution = await getOrPrepareGeminiCache({
        apiKey: settings.apiKey,
        model: modelName,
        systemPrompt,
        referenceFiles: settings.referenceFiles,
        ttlMinutes: settings.cacheTtlMinutes || 60,
        autoExtend: settings.autoExtendCache !== false,
        signal,
      });

      cacheResolutionMode = resolution.mode;
      cacheNote = resolution.note;

      if (resolution.mode === 'explicit' && resolution.cachedContentName) {
        activeCacheName = resolution.cachedContentName;
      }
    } else {
      cacheResolutionMode = 'implicit';
      cacheNote = '암시적 접두사 캐싱(Implicit Caching)을 적용합니다.';
    }

    let activeThinkingConfig: Record<string, any> | undefined = initialThinkingConfig;
    let activeMaxOutputTokens: number | undefined = 32768;

    const buildGeminiBody = () => ({
      ...(activeCacheName
        ? { cachedContent: activeCacheName }
        : {
            systemInstruction: {
              parts: [{ text: systemPrompt }],
            },
          }),
      contents: geminiContents,
      generationConfig: {
        temperature: settings.temperature,
        ...(activeMaxOutputTokens !== undefined ? { maxOutputTokens: activeMaxOutputTokens } : {}),
        ...(activeThinkingConfig ? { thinkingConfig: activeThinkingConfig } : {}),
      },
    });

    let lastErrMsg = '';
    let finishReason: string | undefined;
    let blockReason: string | undefined;
    let latestUsageMetadata: any;
    let succeeded = false;
    let lastChunkEmitMs = 0;

    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      fullResponse = '';
      nativeThinking = '';
      finishReason = undefined;
      blockReason = undefined;
      latestUsageMetadata = undefined;

      const { res, streamed, jsonData } = await fetchWithStreamingOrJson({
        url,
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildGeminiBody()),
        },
        externalSignal: signal,
        firstByteTimeoutMs: 120000,
        idleTimeoutMs: 90000,
        maxTotalMs: 360000,
        onSseEvent: (payload) => {
          try {
            const chunk = JSON.parse(payload);
            if (chunk?.promptFeedback?.blockReason) {
              blockReason = chunk.promptFeedback.blockReason;
            }
            if (chunk?.usageMetadata) {
              latestUsageMetadata = chunk.usageMetadata;
            }
            const cand = chunk?.candidates?.[0];
            if (cand?.finishReason) {
              finishReason = cand.finishReason;
            }
            const chunkParts: any[] = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
            for (const p of chunkParts) {
              if (!p || typeof p.text !== 'string') continue;
              if (p.thought) {
                nativeThinking += p.text;
              } else {
                fullResponse += p.text;
              }
            }
            if (onChunk) {
              const now = Date.now();
              if (now - lastChunkEmitMs >= 50) {
                lastChunkEmitMs = now;
                onChunk(formatLiveStreamPreview(nativeThinking, fullResponse));
              }
            }
          } catch {
            // ignore malformed SSE chunk
          }
        },
      });

      if (res.ok) {
        if (!streamed && jsonData) {
          const candidate = jsonData?.candidates?.[0];
          const parts: any[] = Array.isArray(candidate?.content?.parts)
            ? candidate.content.parts
            : [];
          nativeThinking = parts
            .filter((p) => p && p.thought && typeof p.text === 'string')
            .map((p) => p.text)
            .join('\n')
            .trim();
          fullResponse = parts
            .filter((p) => p && !p.thought && typeof p.text === 'string')
            .map((p) => p.text)
            .join('');
          finishReason = candidate?.finishReason;
          blockReason = jsonData?.promptFeedback?.blockReason;
          latestUsageMetadata = jsonData?.usageMetadata;
        }
        succeeded = true;
        break;
      }

      const errorData = await res.json().catch(() => null);
      lastErrMsg = String(errorData?.error?.message || '');
      const errLower = lastErrMsg.toLowerCase();

      if (res.status === 401 || errLower.includes('api key')) {
        throw new Error(lastErrMsg || `Gemini API 인증 에러: ${res.statusText}`);
      }

      const isThinkingErr =
        Boolean(activeThinkingConfig) &&
        res.status === 400 &&
        (errLower.includes('thinking') || errLower.includes('budget'));
      const isMaxTokensErr =
        activeMaxOutputTokens !== undefined &&
        res.status === 400 &&
        (errLower.includes('maxoutputtokens') ||
          errLower.includes('max_output_tokens') ||
          errLower.includes('output token'));

      if (isThinkingErr) {
        console.warn('Gemini thinkingConfig rejected, retrying without thinkingConfig...');
        activeThinkingConfig = undefined;
        continue;
      }

      if (isMaxTokensErr) {
        console.warn('Gemini maxOutputTokens rejected, retrying without maxOutputTokens...');
        activeMaxOutputTokens = undefined;
        continue;
      }

      if (activeCacheName) {
        console.warn('Gemini explicit cachedContent failed, retrying with inline systemInstruction...');
        activeCacheName = undefined;
        cacheResolutionMode = 'implicit';
        continue;
      }

      if (res.status === 400 && activeThinkingConfig) {
        activeThinkingConfig = undefined;
        continue;
      }
      if (res.status === 400 && activeMaxOutputTokens !== undefined) {
        activeMaxOutputTokens = undefined;
        continue;
      }

      throw new Error(lastErrMsg || `Gemini API 에러: ${res.status} ${res.statusText}`);
    }

    if (!succeeded) {
      throw new Error(lastErrMsg || 'Gemini API 요청 실패');
    }

    if (!fullResponse.trim()) {
      if (blockReason) {
        throw new Error(`Gemini 요청이 차단되었습니다 (blockReason: ${blockReason})`);
      }
      if (finishReason && finishReason !== 'STOP') {
        throw new Error(`Gemini 응답이 비어 있습니다 (finishReason: ${finishReason})`);
      }
      throw new Error(
        `Gemini로부터 빈 응답을 받았습니다.${finishReason ? ` (finishReason: ${finishReason})` : ''}`
      );
    }

    cacheInfo = recordGeminiUsage(
      activeCacheName ? 'explicit' : cacheResolutionMode === 'implicit' ? 'implicit' : 'none',
      latestUsageMetadata,
      activeCacheName,
      cacheNote
    );
  } else if (settings.provider === 'anthropic') {
    const endpoint = 'https://api.anthropic.com/v1/messages';
    const lvl = settings.thinkingLevel || 'auto';
    const initialThinking = (() => {
      if (lvl === 'low') return { type: 'enabled', budget_tokens: 1024 };
      if (lvl === 'medium') return { type: 'enabled', budget_tokens: 4096 };
      if (lvl === 'high') return { type: 'enabled', budget_tokens: 16000 };
      return undefined;
    })();

    const anthropicMessages = turns.map((m) => ({ role: m.role, content: m.content }));

    let activeThinking = initialThinking;
    let activeMaxTokens = activeThinking ? activeThinking.budget_tokens + 8192 : 8192;
    let useEphemeralCache = useCache;
    let useStreaming = true;

    let lastErrMsg = '';
    let stopReason: string | undefined;
    let succeeded = false;
    let lastChunkEmitMs = 0;

    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      fullResponse = '';
      nativeThinking = '';
      stopReason = undefined;

      const { res, streamed, jsonData } = await fetchWithStreamingOrJson({
        url: endpoint,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': settings.apiKey.trim(),
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: settings.model || 'claude-sonnet-4-5',
            max_tokens: activeMaxTokens,
            stream: useStreaming,
            ...(activeThinking ? { thinking: activeThinking } : {}),
            system: [
              {
                type: 'text',
                text: systemPrompt,
                ...(useEphemeralCache ? { cache_control: { type: 'ephemeral' } } : {}),
              },
            ],
            messages: anthropicMessages,
            ...(activeThinking ? {} : { temperature: settings.temperature }),
          }),
        },
        externalSignal: signal,
        firstByteTimeoutMs: 120000,
        idleTimeoutMs: 90000,
        maxTotalMs: 360000,
        onSseEvent: (payload) => {
          try {
            const evt = JSON.parse(payload);
            if (evt?.type === 'content_block_delta') {
              if (evt.delta?.type === 'thinking_delta' && typeof evt.delta.thinking === 'string') {
                nativeThinking += evt.delta.thinking;
              } else if (evt.delta?.type === 'text_delta' && typeof evt.delta.text === 'string') {
                fullResponse += evt.delta.text;
              }
              if (onChunk) {
                const now = Date.now();
                if (now - lastChunkEmitMs >= 50) {
                  lastChunkEmitMs = now;
                  onChunk(formatLiveStreamPreview(nativeThinking, fullResponse));
                }
              }
            } else if (evt?.type === 'message_delta' && evt.delta?.stop_reason) {
              stopReason = evt.delta.stop_reason;
            }
          } catch {
            // ignore malformed SSE chunk
          }
        },
      });

      if (res.ok) {
        if (!streamed && jsonData) {
          const blocks: any[] = Array.isArray(jsonData?.content) ? jsonData.content : [];
          nativeThinking = blocks
            .filter((b) => b && b.type === 'thinking' && typeof b.thinking === 'string')
            .map((b) => b.thinking)
            .join('\n')
            .trim();
          fullResponse = blocks
            .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n');
          stopReason = jsonData?.stop_reason;
        }
        succeeded = true;
        break;
      }

      const errJson = await res.json().catch(() => null);
      lastErrMsg = String(errJson?.error?.message || '');
      const errLower = lastErrMsg.toLowerCase();

      if (res.status === 401 || res.status === 403) {
        throw new Error(lastErrMsg || `Anthropic API 인증 오류: ${res.statusText}`);
      }

      if (res.status === 400) {
        if (useEphemeralCache && errLower.includes('cache_control')) {
          useEphemeralCache = false;
          continue;
        }
        if (activeThinking) {
          console.warn('Anthropic thinking not supported, retrying without thinking...');
          activeThinking = undefined;
          activeMaxTokens = 8192;
          continue;
        }
        if (activeMaxTokens > 4096) {
          console.warn('Anthropic max_tokens 8192 rejected, retrying with 4096...');
          activeMaxTokens = 4096;
          continue;
        }
        if (useStreaming) {
          useStreaming = false;
          continue;
        }
      }

      throw new Error(lastErrMsg || `Anthropic API 오류: ${res.status} ${res.statusText}`);
    }

    if (!succeeded) {
      throw new Error(lastErrMsg || 'Anthropic API 요청 실패');
    }

    if (!fullResponse.trim()) {
      throw new Error(
        `Anthropic으로부터 빈 응답을 받았습니다.${stopReason ? ` (stop_reason: ${stopReason})` : ''}`
      );
    }
  } else if (settings.provider === 'openai' || settings.provider === 'ollama') {
    const base =
      settings.baseUrl ||
      (settings.provider === 'ollama' ? 'http://localhost:11434/v1' : 'https://api.openai.com/v1');
    const endpoint = `${base.replace(/\/$/, '')}/chat/completions`;

    const lvl = settings.thinkingLevel || 'auto';
    const reasoningEffort = (() => {
      if (lvl === 'low') return 'low';
      if (lvl === 'medium') return 'medium';
      if (lvl === 'high') return 'high';
      return undefined;
    })();

    const openAIBody: Record<string, any> = {
      model: settings.model || 'gpt-5-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        ...turns.map((m) => ({ role: m.role, content: m.content })),
      ],
      stream: true,
      temperature: settings.temperature,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };

    let lastErrMsg = '';
    let finishReason: string | undefined;
    let succeeded = false;
    let lastChunkEmitMs = 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      fullResponse = '';
      nativeThinking = '';
      finishReason = undefined;

      const { res, streamed, jsonData } = await fetchWithStreamingOrJson({
        url: endpoint,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey.trim()}` } : {}),
          },
          body: JSON.stringify(openAIBody),
        },
        externalSignal: signal,
        firstByteTimeoutMs: 120000,
        idleTimeoutMs: 90000,
        maxTotalMs: 360000,
        onSseEvent: (payload) => {
          try {
            const chunk = JSON.parse(payload);
            const choice = chunk?.choices?.[0];
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
            }
            const delta = choice?.delta;
            const deltaReasoning = delta?.reasoning_content || delta?.reasoning;
            if (typeof deltaReasoning === 'string') {
              nativeThinking += deltaReasoning;
            }
            if (typeof delta?.content === 'string') {
              fullResponse += delta.content;
            }
            if (onChunk) {
              const now = Date.now();
              if (now - lastChunkEmitMs >= 50) {
                lastChunkEmitMs = now;
                onChunk(formatLiveStreamPreview(nativeThinking, fullResponse));
              }
            }
          } catch {
            // ignore malformed SSE chunk
          }
        },
      });

      if (res.ok) {
        if (!streamed && jsonData) {
          const msgObj = jsonData?.choices?.[0]?.message;
          const rawReasoning = msgObj?.reasoning_content || msgObj?.reasoning;
          if (typeof rawReasoning === 'string' && rawReasoning.trim()) {
            nativeThinking = rawReasoning.trim();
          }
          if (typeof msgObj?.content === 'string') {
            fullResponse = msgObj.content;
          } else if (Array.isArray(msgObj?.content)) {
            fullResponse = msgObj.content
              .filter((p: any) => p && typeof p.text === 'string')
              .map((p: any) => p.text)
              .join('');
          } else {
            fullResponse = '';
          }
          finishReason = jsonData?.choices?.[0]?.finish_reason;
        }
        succeeded = true;
        break;
      }

      const errJson = await res.json().catch(() => null);
      lastErrMsg = String(errJson?.error?.message || '');
      const errLower = lastErrMsg.toLowerCase();

      if (res.status === 401 || res.status === 403) {
        throw new Error(lastErrMsg || `API 인증 실패: ${res.statusText}`);
      }

      if (res.status === 400) {
        let strippedAny = false;
        if ('temperature' in openAIBody && (errLower.includes('temperature') || errLower.includes('unsupported value'))) {
          console.warn('OpenAI temperature rejected, retrying without temperature...');
          delete openAIBody.temperature;
          strippedAny = true;
        }
        if (
          'reasoning_effort' in openAIBody &&
          (errLower.includes('reasoning_effort') || errLower.includes('reasoning') || !strippedAny)
        ) {
          console.warn('OpenAI reasoning_effort not supported, retrying without reasoning_effort...');
          delete openAIBody.reasoning_effort;
          strippedAny = true;
        }
        if (!strippedAny && 'temperature' in openAIBody) {
          delete openAIBody.temperature;
          strippedAny = true;
        }
        if (!strippedAny && openAIBody.stream) {
          openAIBody.stream = false;
          strippedAny = true;
        }
        if (strippedAny) continue;
      }

      throw new Error(lastErrMsg || `API 요청 실패: ${res.status} ${res.statusText}`);
    }

    if (!succeeded) {
      throw new Error(lastErrMsg || 'API 요청 실패');
    }

    if (!fullResponse.trim()) {
      throw new Error(
        `모델로부터 빈 응답을 받았습니다.${finishReason ? ` (finish_reason: ${finishReason})` : ''}`
      );
    }
  }

  return { fullResponse, nativeThinking, cacheInfo };
}

/**
 * Call LLM API (Gemini with Context Caching + Browser Cache Storage, OpenAI, Anthropic, Ollama, or Mock fallback)
 * Runs dry-run validation (`validatePatchDryRun`) and automatic Self-Repair (up to 2 retries) before returning patches.
 */
export async function sendChatMessageToLLM(
  prompt: string,
  settings: LLMSettings,
  context: {
    project: EntryProject | null;
    selectedObjectId: string | null;
    recentErrors: ConsoleErrorItem[];
    history?: ChatHistoryTurn[];
    signal?: AbortSignal;
    learningMode?: LearningMode;
  },
  onChunk?: (chunk: string) => void,
  options?: SendChatOptions | AbortSignal
): Promise<{
  content: string;
  patch?: AIPatchAction;
  cacheInfo?: AICacheInfo;
  thinking?: string;
  thinkingSteps?: AgentThinkingStep[];
  actions?: AgentAction[];
  learningGuide?: LearningGuide;
  repairAttempts?: number;
  dryRunResult?: DryRunValidationResult;
  cancelled?: boolean;
}> {
  const optObj =
    options && typeof AbortSignal !== 'undefined' && options instanceof AbortSignal
      ? { signal: options }
      : (options as SendChatOptions | undefined);
  const signal = optObj?.signal || context.signal;
  const rawHistory = optObj?.history || context.history;
  const learningMode: LearningMode = optObj?.learningMode || context.learningMode || 'learn';
  const onStatus = optObj?.onStatus;

  const targetId =
    context.selectedObjectId ||
    context.project?.objects?.[0]?.id ||
    '';

  if (signal?.aborted) {
    return {
      content: '요청이 사용자에 의해 취소되었습니다.',
      cancelled: true,
    };
  }

  // 1. If provider is mock or no API key, use the built-in smart preset generator (No-API-Key 체험 모드)
  if (settings.provider === 'mock' || (!settings.apiKey.trim() && settings.provider !== 'ollama')) {
    const allObjs = context.project?.objects?.map((o) => ({ id: o.id, name: o.name })) || [];
    const result = generateSmartPresetResponse(prompt, targetId, allObjs, learningMode, context.project);
    const dryRun = validatePatchDryRun({
      rawResponse: result.content,
      patch: result.patch,
      project: context.project,
    });
    if (onChunk) {
      const words = result.content.split(' ');
      let accumulated = '';
      const chunkSize = 8;
      for (let i = 0; i < words.length; i += chunkSize) {
        if (signal?.aborted) {
          return {
            content: '요청이 사용자에 의해 취소되었습니다.',
            cancelled: true,
          };
        }
        const chunk = words.slice(i, i + chunkSize).join(' ');
        accumulated += (accumulated ? ' ' : '') + chunk;
        onChunk(accumulated);
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    if (signal?.aborted) {
      return {
        content: '요청이 사용자에 의해 취소되었습니다.',
        cancelled: true,
      };
    }
    const cleanDisplayContent = stripJsonCodeBlocks(result.content, result.patch?.summary);
    return {
      content: cleanDisplayContent,
      patch: dryRun.isValid ? result.patch : undefined,
      thinking: result.thinking,
      thinkingSteps: result.thinkingSteps,
      actions: result.actions,
      learningGuide: result.learningGuide,
      dryRunResult: dryRun,
    };
  }

  // Model validation when not in mock mode
  if (!settings.model || !settings.model.trim()) {
    throw new Error(
      "모델명이 지정되지 않았습니다. 설정(⚙️)에서 '모델 불러오기'를 누르거나 모델명을 직접 입력해 주세요."
    );
  }

  // 1-1. Ensure official Entry sprite catalog (2,146 items) is loaded in memory for post-LLM sprite resolution
  await loadOfficialSpriteCatalog().catch(() => {});

  // 2. Build compact reverse-compiled context payload & multi-turn conversation history
  const activeSystemPrompt = buildSystemPrompt(learningMode);
  const projectSummaryText = buildCompactProjectSummaryText(context.project, targetId);
  const normalizedHistory = normalizeConversationHistory(rawHistory, prompt);

  const userContent = `[현재 엔트리 프로젝트 상세 상태]
- 현재 학습 모드: ${learningMode}
- 현재 선택된 타겟 오브젝트 ID: "${targetId}"
- 프로젝트 전체 구조 (각 오브젝트의 현재 블록 요약(scriptDsl), 모양/소리, 변수, 신호 포함):
${projectSummaryText}

[최근 콘솔/실행 에러]
${
  context.recentErrors.length > 0
    ? context.recentErrors.map((e) => `- ${e.message}`).join('\n')
    : '에러 없음'
}

[사용자 요청]
${prompt}`;

  const historyFingerprint = normalizedHistory.map((m) => `${m.role}:${m.content}`).join('\n');
  const useCache = settings.cacheMode !== 'implicit';
  const responseCacheKey = `resp:${learningMode}:${settings.provider}:${settings.model}:${hashString(
    `${historyFingerprint}\n---\n${userContent}`
  )}`;

  // 3. Check Browser Cache Storage (`window.caches`) for an identical request on the same project state
  if (useCache) {
    const cachedResp = await getCacheStorageItem<{
      content: string;
      patch?: AIPatchAction;
      thinking?: string;
      thinkingSteps?: AgentThinkingStep[];
      actions?: AgentAction[];
      learningGuide?: LearningGuide;
    }>(responseCacheKey);

    if (cachedResp && cachedResp.content) {
      recordCacheHit('cache_storage_response', 1200);
      if (onChunk) {
        onChunk(cachedResp.content);
      }
      return {
        ...cachedResp,
        cacheInfo: {
          mode: 'none',
          cachedTokens: 0,
          promptTokens: 0,
          outputTokens: 0,
          note: '브라우저 Cache Storage 응답',
        },
      };
    }
  }

  try {
    const MAX_SELF_REPAIR_ATTEMPTS = 2;
    const conversationTurns: ChatHistoryTurn[] = [
      ...normalizedHistory,
      { role: 'user', content: userContent },
    ];

    let fullResponse = '';
    let nativeThinking = '';
    let cacheInfo: AICacheInfo = {
      mode: 'none',
      cachedTokens: 0,
      promptTokens: 0,
      outputTokens: 0,
    };
    let finalPatch: AIPatchAction | undefined;
    let finalDryRun: DryRunValidationResult = {
      isValid: true,
      fatalErrors: [],
      warnings: [],
      repairFeedback: '',
    };
    let repairAttempts = 0;

    for (let attempt = 0; attempt <= MAX_SELF_REPAIR_ATTEMPTS; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      if (attempt > 0) {
        onStatus?.('블록에 오류가 있는지 확인하고 자동으로 고치는 중...');
      }

      const providerRes = await invokeLLMProviderOnce({
        settings,
        systemPrompt: activeSystemPrompt,
        turns: conversationTurns,
        useCache,
        signal,
        onChunk: attempt === 0 ? onChunk : undefined,
      });

      fullResponse = providerRes.fullResponse;
      nativeThinking = providerRes.nativeThinking;
      cacheInfo = providerRes.cacheInfo;

      const candidatePatch = parseAIPatchFromResponse(fullResponse, targetId, context.project);
      const dryRun = validatePatchDryRun({
        rawResponse: fullResponse,
        patch: candidatePatch,
        project: context.project,
      });
      finalDryRun = dryRun;

      if (dryRun.isValid) {
        finalPatch = candidatePatch;
        break;
      }

      if (attempt < MAX_SELF_REPAIR_ATTEMPTS) {
        repairAttempts = attempt + 1;
        onStatus?.('블록에 오류가 있는지 확인하고 자동으로 고치는 중...');
        conversationTurns.push({ role: 'assistant', content: fullResponse });
        conversationTurns.push({ role: 'user', content: dryRun.repairFeedback });
      } else {
        // Keep project safe: do not inject an invalid patch after exhausting repair retries
        finalPatch = undefined;
      }
    }

    const learningGuide =
      finalPatch?.learningGuide || extractLearningGuideFromResponse(fullResponse);

    // Parse <thinking> tags and combine gracefully with native model thinking
    const thinkingParsed = parseThinkingStream(fullResponse);
    const combinedThinking =
      nativeThinking && thinkingParsed.thinking
        ? nativeThinking === thinkingParsed.thinking
          ? nativeThinking
          : `${nativeThinking}\n\n${thinkingParsed.thinking}`
        : nativeThinking || thinkingParsed.thinking;
    const combinedThinkingSteps = combinedThinking
      ? thinkingParsed.thinkingSteps.length > 0 && !nativeThinking
        ? thinkingParsed.thinkingSteps
        : parseThinkingSteps(combinedThinking, true)
      : thinkingParsed.thinkingSteps;

    // Strip JSON code block so the user only sees clean, concise explanation + formatted thinking
    let cleanDisplayContent = stripJsonCodeBlocks(fullResponse, finalPatch?.summary);

    if (!finalDryRun.isValid) {
      const errorReasons = finalDryRun.fatalErrors.map((e) => `- ${e.message}`).join('\n');
      cleanDisplayContent = `⚠️ 블록을 적용하기 전에 확인한 결과 안전하지 않은 부분이 발견되어 자동으로 넣지 않았어요.\n\n${errorReasons}\n\n요청을 조금 더 구체적으로 나누어 다시 말씀해 주시면 바로 만들어 드릴게요!`;
    } else if (!cleanDisplayContent.trim()) {
      const nonThinkingRaw = extractThinking(fullResponse).content.trim();
      if (finalPatch?.summary) {
        cleanDisplayContent = `**${finalPatch.summary}** 작업을 엔트리 작업 공간에 적용했어요.`;
      } else if (nonThinkingRaw) {
        const excerpt = nonThinkingRaw.slice(0, 400);
        cleanDisplayContent = `⚠️ AI 응답이 중간에 끊어져서 끝까지 완성되지 않았어요.\n\n${excerpt}${
          nonThinkingRaw.length > 400 ? '...' : ''
        }`;
      } else if (combinedThinking) {
        cleanDisplayContent =
          '⚠️ AI가 생각 과정만 적고 블록을 완성하지 못했어요. 질문을 나누어 다시 시도해 주세요.';
      } else {
        cleanDisplayContent = '⚠️ AI로부터 알맞은 답변을 받지 못했어요. 다시 시도해 주세요.';
      }
    }

    if (onChunk) {
      onChunk(cleanDisplayContent);
    }

    // Store in Browser Cache Storage (`window.caches`) for 15 minutes
    if (useCache && finalDryRun.isValid && cleanDisplayContent && finalPatch) {
      await setCacheStorageItem(
        responseCacheKey,
        {
          content: cleanDisplayContent,
          patch: finalPatch,
          thinking: combinedThinking || undefined,
          thinkingSteps: combinedThinkingSteps,
          actions: finalPatch.actions,
          learningGuide,
        },
        15 * 60 * 1000
      );
    }

    return {
      content: cleanDisplayContent,
      patch: finalPatch,
      cacheInfo,
      thinking: combinedThinking || undefined,
      thinkingSteps: combinedThinkingSteps,
      actions: finalPatch?.actions,
      learningGuide,
      repairAttempts,
      dryRunResult: finalDryRun,
    };
  } catch (err: any) {
    if (signal?.aborted || (err?.name === 'AbortError' && signal?.aborted)) {
      return {
        content: '요청이 사용자에 의해 취소되었습니다.',
        cancelled: true,
      };
    }

    console.error('LLM API request failed:', err);
    const isTimeout = err?.name === 'TimeoutError' || String(err?.message || '').toLowerCase().includes('timed out');
    const detailMsg = isTimeout
      ? '응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.'
      : err?.message || String(err);
    return {
      content: `⚠️ **연결 문제가 발생했어요**: ${detailMsg}\n\n(작품을 안전하게 지키기 위해 임의의 블록을 넣지 않았어요. 설정을 확인하거나 체험 모드로 이용해 보세요.)`,
    };
  }
}
