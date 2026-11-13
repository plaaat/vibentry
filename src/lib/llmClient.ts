/**
 * LLM Client & Prompt Engine for Entry Vibe-Coding
 */
import type {
  AICacheInfo,
  AIPatchAction,
  AgentAction,
  AgentThinkingStep,
  ConsoleErrorItem,
  EntryProject,
  EntryThread,
  LLMProvider,
  LLMSettings,
  NewObjectSpec,
} from '../types/entry';
import { useEntryStore } from '../store/useEntryStore';
import { validateAndNormalizeAST } from './astValidator';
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
import { ENTRY_SYSTEM_PROMPT } from './systemPrompt';

export { ENTRY_SYSTEM_PROMPT };

/**
 * Strips raw ```json ... ``` or ```python ... ``` code blocks (including in-progress streaming blocks)
 * from the assistant message so the user only sees concise, readable Korean explanations.
 * Also formats <thinking> tags cleanly without breaking JSON syntax.
 */
export function stripJsonCodeBlocks(rawText: string, fallbackSummary?: string): string {
  if (!rawText) return fallbackSummary ? `✅ ${fallbackSummary}` : '';

  // 1. Remove completed ```json ... ``` or ``` ... ``` blocks containing JSON braces
  let cleaned = rawText.replace(/```(?:json)?\s*\{[\s\S]*?```/gi, '');
  cleaned = cleaned.replace(/```(?:python|py)\s*[\s\S]*?```/gi, '');

  // 2. Remove an unclosed trailing ```json / ```python block during streaming
  cleaned = cleaned.replace(/```(?:json)?\s*\{[\s\S]*$/gi, '');
  cleaned = cleaned.replace(/```(?:json|python|py)[\s\S]*$/gi, '');

  // 3. Clean up leftover headings like "### JSON" or excess blank lines
  cleaned = cleaned
    .replace(/^#+\s*(?:JSON|Python|코드).*$/gim, '')
    .trim();

  // 4. Format <thinking> tags into readable agent reasoning markdown without breaking JSON
  if (cleaned.includes('<thinking>') || cleaned.includes('<think>')) {
    const hasClose = cleaned.includes('</thinking>') || cleaned.includes('</think>');
    if (hasClose) {
      cleaned = cleaned.replace(
        /<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi,
        (_match, p1) => {
          const trimmed = p1.trim();
          return trimmed ? `💭 **[AI 추론 및 분석 과정]**\n${trimmed}\n\n---\n` : '';
        }
      );
    } else {
      // In-progress streaming thinking
      cleaned = cleaned.replace(
        /<think(?:ing)?>([\s\S]*)$/gi,
        (_match, p1) => {
          const trimmed = p1.trim();
          return `💭 **[AI 추론 및 계획 수립 중...]**\n${trimmed}`;
        }
      );
    }
  }

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  if (!cleaned && fallbackSummary) {
    return `✅ **${fallbackSummary}** 작업을 엔트리 워크스페이스에 적용했습니다.`;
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
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey.trim()}`;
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
        .map((m: any) => m.name.replace(/^models\//, ''))
        .filter((name: string) => !name.includes('embedding') && !name.includes('aqa'));

      // Sort models: prioritize Gemini 3.x and 2.5 series
      const rankGemini = (name: string): number => {
        if (name.includes('3-flash')) return 120;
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
            !id.includes('transcription')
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
      return DEFAULT_PROVIDER_MODELS.anthropic;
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

/**
 * Generate Smart Preset Responses & Agentic ReAct Reasoning (Offline / Instant fallback)
 * Simulates realistic multi-step agent reasoning (<thinking> with 4+ detailed thought steps)
 * and executes valid Entry AST actions (using move_x, move_y, repeat_basic, etc.).
 */
export function generateSmartPresetResponse(
  userPrompt: string,
  targetObjectId: string,
  allObjects?: Array<{ id: string; name: string }>
): {
  content: string;
  patch: AIPatchAction;
  thinking: string;
  thinkingSteps: AgentThinkingStep[];
  actions: AgentAction[];
} {
  const p = userPrompt.toLowerCase();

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
- 요구사항: '${obj0.name}'과 '${obj1.name}' 2개 오브젝트를 동시에 조작하고, 충돌 시 점수가 감점되는 인터랙션을 단일 원자적 트랜잭션으로 구성합니다.

[2. 필요 변수/오브젝트 설계]
- 타겟 오브젝트 1: '${obj0.name}' (ID: ${obj0.id}) - 방향키 조작 및 충돌 감지
- 타겟 오브젝트 2: '${obj1.name}' (ID: ${obj1.id}) - 우측에서 좌측으로 무한 순찰
- 시스템 변수: '점수' (기본값 10, 충돌 시 -1점)

[3. 블록 AST 문법 검증]
- EntryJS 공식 블록 규격 준수:
  * 이동: 'change_x' 대신 공식 'move_x' 블록 사용
  * 위치 지정: 'set_x'/'set_y' 대신 공식 'locate_xy' 및 'locate_x' 블록 사용
  * 제어: 'forever' 대신 공식 'repeat_inf' (2D statements: [ [...] ]) 사용
  * 조건문: 'if' 대신 공식 '_if' 블록 사용
  * 감지: 'touching' 대신 공식 'reach_something' 블록 사용

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  1단계: 'create_variable' (점수 변수 사전 등록)
  2단계: 'patch_script' ('${obj0.name}' 스크립트 주입)
  3단계: 'patch_script' ('${obj1.name}' 순찰 스크립트 주입)`;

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
      summary: `'${obj0.name}' 및 '${obj1.name}' 2개 오브젝트 동시 스크립트 수정`,
    };

    const explanation = `⚡ **'${obj0.name}'**과 **'${obj1.name}'** 2개 오브젝트의 코드를 동시에 수정했습니다!\n- **${obj0.name}**: 방향키 조작 및 ${obj1.name}과 충돌 시 말풍선(-1점)\n- **${obj1.name}**: 오른쪽에서 왼쪽으로 무한 순찰 이동`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 2. Open Modal request (모달, 팝업, 에셋, 라이브러리)
  if (p.includes('모달') || p.includes('팝업') || p.includes('라이브러리') || p.includes('에셋 선택') || p.includes('스프라이트 선택')) {
    const modalType = (p.includes('소리') ? 'sound' : p.includes('모양') || p.includes('사진') ? 'picture' : p.includes('확장') ? 'expansion' : p.includes('인공지능') || p.includes('ai') ? 'aiUtilize' : 'sprite') as any;

    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 사용자가 직접 에셋을 탐색하고 선택할 수 있도록 에셋 매니저 팝업/모달(${modalType})을 실행합니다.

[2. 필요 변수/오브젝트 설계]
- UI 액션: 'open_modal' (modalType: '${modalType}')

[3. 블록 AST 문법 검증]
- 블록 코드 변경 불필요, 에이전트 도구 인터페이스를 통해 모달 상태를 트리거합니다.

[4. 실행 계획]
- 1단계: 'open_modal' 액션을 실행하여 에셋 선택 팝업을 띄웁니다.`;

    const actions: AgentAction[] = [
      { action: 'open_modal', modalType, message: `에셋 매니저(${modalType}) 팝업을 열었습니다.` },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: targetObjectId,
      actions,
      summary: `에셋 매니저(${modalType}) 팝업 열기`,
    };

    const explanation = `📦 **에셋 매니저 (${modalType.toUpperCase()}) 팝업**을 열었습니다!\n- 원하는 스프라이트, 모양, 소리를 자유롭게 선택해 보세요.`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 3. Scene management
  if (p.includes('장면') && (p.includes('추가') || p.includes('생성') || p.includes('만들'))) {
    const sceneId = `scene_${Date.now()}`;
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 다단계 게임을 위한 '2단계 장면'을 새로 생성하고 시작 이벤트 스레드를 구성합니다.

[2. 필요 변수/오브젝트 설계]
- 신규 장면: '2단계 장면' (ID: ${sceneId})
- 타겟 오브젝트: "${targetObjectId}"

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * 2번째 장면 시작 이벤트: 'when_scene_start' 블록 사용
  * 말하기: 'dialog' 블록 사용

[4. 실행 계획]
- 1단계: 'newScenes'에 신규 장면 등록
- 2단계: 'patch_script'로 장면 시작 스크립트 연결`;

    const rawSceneScript: EntryThread[] = [
      [
        { type: 'when_scene_start', params: [null], x: 40, y: 50 },
        { type: 'dialog', params: ['2단계 장면에 오신 것을 환영합니다!', 'speak'] },
      ],
    ];
    const validatedSceneScript = validateAndNormalizeAST(rawSceneScript).threads;

    const actions: AgentAction[] = [
      { action: 'patch_script', objectId: targetObjectId, targetScript: validatedSceneScript, summary: '2단계 장면 시작 스크립트' },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: targetObjectId,
      actions,
      targetScript: validatedSceneScript,
      newScenes: [{ id: sceneId, name: '2단계 장면' }],
      summary: '2단계 장면 추가 및 시작 스크립트 작성',
    };

    const explanation = `🎬 **'2단계 장면'**을 새로 생성하고 시작 블록을 구성했습니다.\n- 장면 전환 및 초기화 준비 완료`;
    const jsonBlock = JSON.stringify({ actions, newScenes: patch.newScenes, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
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
    } else if (p.includes('별') || p.includes('아이템') || p.includes('코인')) {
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
                  { type: 'rotate_by_angle', params: [5, null] },
                  {
                    type: '_if',
                    params: [
                      { type: 'reach_something', params: [null, targetObjectId, null] },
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
    }

    if (spec.script) {
      spec.script = validateAndNormalizeAST(spec.script).threads;
    }

    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: '${spec.name}' 오브젝트를 새로 추가하고 무대에서 자동 이동 및 인터랙션하는 스크립트를 연결합니다.

[2. 필요 변수/오브젝트 설계]
- 신규 오브젝트: '${spec.name}' (위치: (${spec.x}, ${spec.y}))
- ${p.includes('별') ? "점수 획득을 위한 '점수' 변수 등록" : "자율 반복 동작 스레드 설계"}

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * 'forever' 대신 공식 'repeat_inf' (2D statements: [ [...] ]) 사용
  * 'change_x' 대신 공식 'move_x' 사용
  * 'if' 대신 공식 '_if' 사용
  * 'bounce_edge' 대신 공식 'bounce_wall' 사용

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  ${p.includes('별') ? "1단계: 'create_variable' (점수)\n  2단계: 'add_object' ('" + spec.name + "')" : "1단계: 'add_object' ('" + spec.name + "')"} `;

    const actions: AgentAction[] = [
      ...(p.includes('별') ? [{ action: 'create_variable' as const, id: 'var_score', name: '점수', value: 0 }] : []),
      { action: 'add_object', ...spec },
    ];

    const patch: AIPatchAction = {
      type: 'add_object',
      actions,
      newObjects: [spec],
      variables: p.includes('별') ? [{ id: 'var_score', name: '점수', value: 0 }] : undefined,
      summary: `'${spec.name}' 새 오브젝트 추가 및 스크립트 설정`,
    };

    const explanation = `✨ **'${spec.name}'** 오브젝트를 무대에 새로 추가하고 동작 블록을 구성했습니다.\n- 초기 위치: \`(${spec.x}, ${spec.y})\`\n- 시작하기 클릭 시 즉시 자동 움직임 동작 실행`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 5. Jump logic (점프, jump, 스페이스바)
  if (p.includes('점프') || p.includes('jump')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 스페이스바(키코드 32)를 눌렀을 때 엔트리봇이 위로 솟구쳐 올랐다가 중력 가속도에 의해 부드럽게 원래 위치로 착지하는 물리 점프 애니메이션을 구현합니다.
- 시작하기 버튼 클릭 시 전진 걷기 및 벽에 튕기기 루프를 연결하여 생동감 있는 동작을 완성합니다.

[2. 필요 변수/오브젝트 설계]
- 타겟 오브젝트: "${targetObjectId}" (엔트리봇)
- 추가 변수는 불필요하며, 반복 제어문과 y좌표 증감 블록의 조합으로 포물선 점프 궤적을 연출합니다.

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * y좌표 변경: LLM 비표준 이름 'change_y' 대신 반드시 공식 'move_y' 블록 사용
  * 횟수 반복: 비표준 'repeat' 대신 공식 'repeat_basic' 블록 사용
  * 제어 블록은 2D nested statements 배열 규격(statements: [ [ { type: 'move_y', params: [12, null] } ] ]) 준수
  * 이벤트 시작: 'when_some_key_pressed' (키코드 '32': 스페이스바)

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  1단계: 'patch_script' 도구를 호출하여 엔트리봇 스크립트 AST를 업데이트합니다.
  2단계: 스페이스바 이벤트 스레드에 상승 루프(move_y +12 x 8회)와 하강 루프(move_y -12 x 8회)를 배치합니다.`;

    const rawJumpScript: EntryThread[] = [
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

    const actions: AgentAction[] = [
      {
        action: 'patch_script',
        objectId: targetObjectId,
        targetScript: jumpScript,
        summary: '스페이스바 점프 및 전진 걷기 적용',
      },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: targetObjectId,
      targetScript: jumpScript,
      summary: '스페이스바(Space) 점프 및 전진 걷기 적용',
    };

    const explanation = `🚀 **스페이스바 점프 기능**을 적용했습니다.\n- **스페이스바**를 누르면 위로 상승(\`move_y(12)\` × 8회) 후 착지(\`move_y(-12)\` × 8회)\n- 시작 시 앞으로 걸어가며 벽에 닿으면 튕김`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 6. 4-way arrow keys (방향키, 조작, 이동, arrow, move)
  if (p.includes('방향키') || p.includes('조작') || p.includes('이동') || p.includes('arrow') || p.includes('move')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 사용자가 상/하/좌/우 화살표 방향키를 눌렀을 때 엔트리봇이 4방향으로 자유롭게 움직이도록 키보드 이벤트 스레드를 구성합니다.

[2. 필요 변수/오브젝트 설계]
- 타겟 오브젝트: "${targetObjectId}" (엔트리봇)
- 4방향 독립 이벤트 스레드 매핑:
  * 오른쪽(39): x +15, 걷는 모양 변경
  * 왼쪽(37): x -15, 걷는 모양 변경
  * 위쪽(38): y +15
  * 아래쪽(40): y -15

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * x좌표 변경: 'change_x' 대신 공식 'move_x' 블록 사용
  * y좌표 변경: 'change_y' 대신 공식 'move_y' 블록 사용
  * 모양 변경: 공식 'change_to_next_shape' 블록 사용
  * 이벤트: 'when_some_key_pressed' (params: [null, keyCode])

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  1단계: 'patch_script' 도구로 엔트리봇에 4개 방향키 이벤트 스레드를 등록합니다.`;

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

    const actions: AgentAction[] = [
      {
        action: 'patch_script',
        objectId: targetObjectId,
        targetScript: arrowScript,
        summary: '상/하/좌/우 4방향 방향키 조작 스크립트 적용',
      },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: targetObjectId,
      targetScript: arrowScript,
      summary: '상/하/좌/우 4방향 방향키 조작 스크립트 적용',
    };

    const explanation = `🎮 **4방향 화살표 키 조작 스크립트**를 적용했습니다.\n- **좌/우 방향키(←, →)**: x좌표 ±15 이동 및 걷는 모양 변경\n- **상/하 방향키(↑, ↓)**: y좌표 ±15 이동`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 7. Score & Variable logic (점수, 변수, 클릭, score)
  if (p.includes('점수') || p.includes('타이머') || p.includes('변수') || p.includes('score') || p.includes('클릭')) {
    const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 프로젝트에 '점수' 변수를 생성하고, 엔트리봇을 마우스로 클릭할 때마다 점수가 10점씩 올라가며 말풍선으로 안내하는 인터랙션을 설계합니다.

[2. 필요 변수/오브젝트 설계]
- 변수: '점수' (ID: 'var_score', 기본값: 0)
- 타겟 오브젝트: "${targetObjectId}" (엔트리봇)
- 이벤트: 시작하기 클릭 시 순찰 이동, 오브젝트 클릭 시 점수 획득

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * 변수 설정: 'set_variable' 블록 사용
  * 변수 증가: 'change_variable' 블록 사용
  * 말하기: 'dialog_time' 블록 사용
  * 클릭 이벤트: 'when_object_click' 블록 사용

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  1단계: 'create_variable' (점수 변수 생성)
  2단계: 'patch_script' (클릭 시 점수 증가 및 말풍선 스레드 등록)`;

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

    const actions: AgentAction[] = [
      { action: 'create_variable', id: 'var_score', name: '점수', value: 0 },
      { action: 'patch_script', objectId: targetObjectId, targetScript: scoreScript, summary: '점수 변수 생성 및 클릭 시 +10점 획득 로직 적용' },
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      actions,
      objectId: targetObjectId,
      variables: [{ id: 'var_score', name: '점수', value: 0 }],
      targetScript: scoreScript,
      summary: '점수 변수 생성 및 클릭 시 +10점 획득 로직 적용',
    };

    const explanation = `⏱️ **'점수' 변수**를 생성하고 **클릭 인터랙션**을 연결했습니다!\n- 시작하기를 누르면 점수가 0으로 초기화됩니다.\n- 오브젝트를 클릭할 때마다 점수가 10점 올라가며 말풍선으로 알려줍니다.`;
    const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

    return {
      content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
      patch,
      thinking,
      thinkingSteps: parseThinkingSteps(thinking, true),
      actions,
    };
  }

  // 8. General Fallback Preset
  const thinking = `[1. 요구사항 분석]
- 사용자 요청: "${userPrompt}"
- 요구사항: 사용자의 자연어 명령을 심층 분석하여 엔트리 프로젝트 상태에 최적화된 인터랙티브 블록 스크립트를 도출합니다.

[2. 필요 변수/오브젝트 설계]
- 타겟 오브젝트: "${targetObjectId}"
- 이벤트 스레드 구성: 시작하기 버튼 클릭 이벤트 및 부드러운 순찰 애니메이션 루프 연결.

[3. 블록 AST 문법 검증]
- 엔트리 공식 블록 규격 준수:
  * 이동: 공식 'move_direction' 및 'bounce_wall' 블록 사용
  * 횟수 반복: 비표준 'repeat' 대신 공식 'repeat_basic' 블록 사용
  * 무한 반복: 비표준 'forever' 대신 공식 'repeat_inf' (2D statements 배열) 사용
  * 말하기: 공식 'dialog_time' 블록 사용

[4. 실행 계획]
- 순차적 Multi-Action 실행:
  1단계: 'patch_script' 도구로 타겟 오브젝트의 스크립트 AST를 업데이트합니다.`;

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

  const actions: AgentAction[] = [
    { action: 'patch_script', objectId: targetObjectId, targetScript: patrolScript, summary: `${userPrompt} 기능 블록 적용` },
  ];

  const patch: AIPatchAction = {
    type: 'partial_patch',
    actions,
    objectId: targetObjectId,
    targetScript: patrolScript,
    summary: `${userPrompt} 기능 블록 적용`,
  };

  const explanation = `✅ 요청하신 **"${userPrompt}"** 동작에 맞춰 앞으로 이동하며 벽에 닿으면 튕기는 스크립트를 구성했습니다.`;
  const jsonBlock = JSON.stringify({ actions, summary: patch.summary }, null, 2);

  return {
    content: `<thinking>\n${thinking}\n</thinking>\n\n${explanation}\n\n\`\`\`json\n${jsonBlock}\n\`\`\``,
    patch,
    thinking,
    thinkingSteps: parseThinkingSteps(thinking, true),
    actions,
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

/**
 * Parse the JSON (or Python DSL) code block from raw LLM output into an AIPatchAction
 */
export function parseAIPatchFromResponse(
  fullResponse: string,
  targetId: string,
  project?: EntryProject | null
): AIPatchAction | undefined {
  const jsonMatch = fullResponse.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);

  // Fallback: if no JSON block was emitted, check if the AI emitted a ```python ... ``` DSL block directly
  if (!jsonMatch) {
    const pyMatch = fullResponse.match(/```(?:python|py)\s*([\s\S]*?)```/i);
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
          summary: 'Python DSL 코드 블록 번역 및 알고리즘 배치 적용',
        };
      }
    }
    return undefined;
  }

  try {
    const parsed = JSON.parse(jsonMatch[1]);
    const translationCtx = buildTranslationContext(project, parsed);

    // 0. Support Multi-Action Tool Execution Schema (parsed.actions)
    if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
      const actions: AgentAction[] = [];
      const variables: Array<{ id?: string; name: string; value: any; variableType?: string }> = [];
      const newObjects: NewObjectSpec[] = [];
      const patches: Array<{
        objectId: string;
        sceneId?: string;
        targetScript: EntryThread[];
        code?: string;
        summary?: string;
      }> = [];

      for (const act of parsed.actions) {
        if (act.action === 'create_variable' && act.name) {
          const varObj = {
            id: act.id || `var_${act.name}`,
            name: act.name,
            value: act.value ?? 0,
            variableType: act.variableType || 'variable',
          };
          variables.push(varObj);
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
            x: act.x,
            y: act.y,
            text: act.text,
            code: act.code,
            script: validatedScript,
          };
          newObjects.push(objSpec);
          actions.push({ ...act, script: validatedScript });
        } else if (act.action === 'patch_script') {
          const objId = act.objectId || targetId;
          const rawScript = resolveScriptOrCode(act.targetScript || act.script, act.code, translationCtx);
          const validatedScript = rawScript ? validateAndNormalizeAST(rawScript).threads : [];
          patches.push({
            objectId: objId,
            sceneId: act.sceneId,
            code: act.code,
            targetScript: validatedScript,
            summary: act.summary,
          });
          actions.push({ ...act, objectId: objId, targetScript: validatedScript });
        } else if (act.action === 'open_modal') {
          actions.push(act);
        } else if (act.action === 'delete_object') {
          actions.push(act);
        }
      }

      return {
        type: 'multi_patch',
        actions,
        variables: variables.length > 0 ? variables : undefined,
        newObjects: newObjects.length > 0 ? newObjects : undefined,
        patches: patches.length > 0 ? patches : undefined,
        objectId: patches[0]?.objectId || targetId,
        targetScript: patches[0]?.targetScript,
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

    // Scene management / Object deletion in patch
    if (parsed.action === 'delete_object' || (Array.isArray(parsed.deletedObjectIds) && parsed.deletedObjectIds.length > 0 && !parsed.patches && !parsed.targetScript && !parsed.code)) {
      return {
        type: 'delete_object',
        deletedObjectIds: parsed.deletedObjectIds,
        newObjects: resolvedNewObjects,
        newScenes: Array.isArray(parsed.newScenes) ? parsed.newScenes : undefined,
        deletedSceneIds: Array.isArray(parsed.deletedSceneIds) ? parsed.deletedSceneIds : undefined,
        summary: parsed.summary || '오브젝트 삭제',
      };
    }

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
          code: p.code as string | undefined,
          targetScript: targetScript as EntryThread[],
          summary: p.summary as string | undefined,
        };
      })
      .filter((p) => p.objectId && Array.isArray(p.targetScript) && p.targetScript.length > 0);

    if (validPatches.length > 1 || parsed.action === 'multi_patch') {
      return {
        type: 'multi_patch',
        patches: validPatches,
        objectId: validPatches[0]?.objectId || targetId,
        targetScript: validPatches[0]?.targetScript,
        newObjects: resolvedNewObjects,
        deletedObjectIds: Array.isArray(parsed.deletedObjectIds) ? parsed.deletedObjectIds : undefined,
        newScenes: Array.isArray(parsed.newScenes) ? parsed.newScenes : undefined,
        deletedSceneIds: Array.isArray(parsed.deletedSceneIds) ? parsed.deletedSceneIds : undefined,
        variables: Array.isArray(parsed.variables) ? parsed.variables : undefined,
        lists: Array.isArray(parsed.lists) ? parsed.lists : undefined,
        messages: Array.isArray(parsed.messages) ? parsed.messages : undefined,
        summary: parsed.summary || `${validPatches.length}개 오브젝트 스크립트 동시 수정`,
      };
    }

    const topLevelScript = resolveScriptOrCode(parsed.targetScript || parsed.script, parsed.code, translationCtx);

    if (
      (parsed.action === 'add_object' || Array.isArray(resolvedNewObjects)) &&
      Array.isArray(resolvedNewObjects) &&
      resolvedNewObjects.length > 0 &&
      !topLevelScript &&
      validPatches.length === 0
    ) {
      return {
        type: 'add_object',
        newObjects: resolvedNewObjects,
        deletedObjectIds: Array.isArray(parsed.deletedObjectIds) ? parsed.deletedObjectIds : undefined,
        newScenes: Array.isArray(parsed.newScenes) ? parsed.newScenes : undefined,
        deletedSceneIds: Array.isArray(parsed.deletedSceneIds) ? parsed.deletedSceneIds : undefined,
        variables: Array.isArray(parsed.variables) ? parsed.variables : undefined,
        lists: Array.isArray(parsed.lists) ? parsed.lists : undefined,
        messages: Array.isArray(parsed.messages) ? parsed.messages : undefined,
        summary: parsed.summary || '새 오브젝트 추가',
      };
    }

    if (validPatches.length === 1) {
      return {
        type: 'partial_patch',
        objectId: validPatches[0].objectId,
        code: validPatches[0].code,
        targetScript: validPatches[0].targetScript,
        patches: validPatches,
        newObjects: resolvedNewObjects,
        deletedObjectIds: Array.isArray(parsed.deletedObjectIds) ? parsed.deletedObjectIds : undefined,
        newScenes: Array.isArray(parsed.newScenes) ? parsed.newScenes : undefined,
        deletedSceneIds: Array.isArray(parsed.deletedSceneIds) ? parsed.deletedSceneIds : undefined,
        variables: Array.isArray(parsed.variables) ? parsed.variables : undefined,
        lists: Array.isArray(parsed.lists) ? parsed.lists : undefined,
        messages: Array.isArray(parsed.messages) ? parsed.messages : undefined,
        summary: parsed.summary || 'AI 블록 스크립트 수정',
      };
    }

    if (parsed.action === 'partial_patch' || topLevelScript || parsed.newScenes || parsed.deletedSceneIds || parsed.deletedObjectIds) {
      const objId = parsed.objectId || targetId;
      return {
        type: 'partial_patch',
        objectId: objId,
        code: parsed.code,
        targetScript: topLevelScript,
        patches: topLevelScript ? [{ objectId: objId, code: parsed.code, targetScript: topLevelScript }] : undefined,
        newObjects: resolvedNewObjects,
        deletedObjectIds: Array.isArray(parsed.deletedObjectIds) ? parsed.deletedObjectIds : undefined,
        newScenes: Array.isArray(parsed.newScenes) ? parsed.newScenes : undefined,
        deletedSceneIds: Array.isArray(parsed.deletedSceneIds) ? parsed.deletedSceneIds : undefined,
        variables: Array.isArray(parsed.variables) ? parsed.variables : undefined,
        lists: Array.isArray(parsed.lists) ? parsed.lists : undefined,
        messages: Array.isArray(parsed.messages) ? parsed.messages : undefined,
        summary: parsed.summary || 'AI 블록 스크립트 수정',
      };
    }

    if (parsed.action === 'full_project' && parsed.project) {
      return {
        type: 'full_project',
        fullProject: parsed.project,
        summary: parsed.summary || 'AI 전체 프로젝트 갱신',
      };
    }

    if (parsed.action === 'create_variable' && parsed.name) {
      return {
        type: 'create_variable',
        variable: { id: parsed.id, name: parsed.name, value: parsed.value || 0 },
        summary: `변수 '${parsed.name}' 생성`,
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
          template: act.template,
          officialSpriteName: act.officialSpriteName,
          officialSpriteId: act.officialSpriteId,
          x: act.x,
          y: act.y,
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
          const res = syncEngineInstance.applyPartialScriptPatch(objId, val.threads, act.summary, { sceneId: act.sceneId });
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

/**
 * Call LLM API (Gemini with Context Caching + Browser Cache Storage, OpenAI, Anthropic, Ollama, or Mock fallback)
 */
export async function sendChatMessageToLLM(
  prompt: string,
  settings: LLMSettings,
  context: {
    project: EntryProject | null;
    selectedObjectId: string | null;
    recentErrors: ConsoleErrorItem[];
  },
  onChunk?: (chunk: string) => void
): Promise<{
  content: string;
  patch?: AIPatchAction;
  cacheInfo?: AICacheInfo;
  thinking?: string;
  thinkingSteps?: AgentThinkingStep[];
  actions?: AgentAction[];
}> {
  const targetId =
    context.selectedObjectId ||
    context.project?.objects?.[0]?.id ||
    '7y0y';

  // 1. If provider is mock or no API key, use the built-in smart preset generator
  if (settings.provider === 'mock' || (!settings.apiKey.trim() && settings.provider !== 'ollama')) {
    const allObjs = context.project?.objects?.map((o) => ({ id: o.id, name: o.name })) || [];
    const result = generateSmartPresetResponse(prompt, targetId, allObjs);
    if (onChunk) {
      const words = result.content.split(' ');
      let accumulated = '';
      const chunkSize = 8;
      for (let i = 0; i < words.length; i += chunkSize) {
        const chunk = words.slice(i, i + chunkSize).join(' ');
        accumulated += (accumulated ? ' ' : '') + chunk;
        onChunk(accumulated);
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    const cleanDisplayContent = stripJsonCodeBlocks(result.content, result.patch?.summary);
    return {
      content: cleanDisplayContent,
      patch: result.patch,
      thinking: result.thinking,
      thinkingSteps: result.thinkingSteps,
      actions: result.actions,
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

  // 2. Build rich context payload for real LLM
  const projectSummary = context.project
    ? {
        name: context.project.name,
        scenes: context.project.scenes,
        objects: context.project.objects.map((o) => {
          let parsedScript: any = o.script;
          if (typeof o.script === 'string') {
            try {
              parsedScript = JSON.parse(o.script);
            } catch {
              parsedScript = o.script;
            }
          }
          return {
            id: o.id,
            name: o.name,
            scene: o.scene,
            objectType: o.objectType,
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
            pictures: o.sprite?.pictures?.map((pic) => ({ id: pic.id, name: pic.name })) || [],
            sounds: o.sprite?.sounds?.map((snd) => ({ id: snd.id, name: snd.name })) || [],
            currentScript: parsedScript,
          };
        }),
        variables: (context.project.variables || []).map((v) => ({
          id: v.id,
          name: v.name,
          value: v.value,
          variableType: v.variableType,
        })),
        messages: (context.project.messages || []).map((m) => ({
          id: m.id,
          name: m.name,
        })),
      }
    : 'No active project';

  const userContent = `[현재 엔트리 프로젝트 상세 상태]
- 현재 선택된 타겟 오브젝트 ID: "${targetId}"
- 프로젝트 전체 구조 (오브젝트의 모양/소리 ID, 변수 ID, 신호 ID, 현재 블록 스크립트 포함):
${JSON.stringify(projectSummary, null, 2)}

[최근 콘솔/실행 에러]
${
  context.recentErrors.length > 0
    ? context.recentErrors.map((e) => `- ${e.message}`).join('\n')
    : '에러 없음'
}

[사용자 요청]
${prompt}`;

  const useCache = settings.cacheMode !== 'implicit';
  const responseCacheKey = `resp:${settings.provider}:${settings.model}:${hashString(userContent)}`;

  // 3. Check Browser Cache Storage (`window.caches`) for an identical request on the same project state
  if (useCache) {
    const cachedResp = await getCacheStorageItem<{
      content: string;
      patch?: AIPatchAction;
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
    let fullResponse = '';
    let cacheInfo: AICacheInfo = {
      mode: 'none',
      cachedTokens: 0,
      promptTokens: 0,
      outputTokens: 0,
    };

    if (settings.provider === 'gemini') {
      const modelName = (settings.model || 'gemini-2.5-flash').replace(/^models\//, '');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${settings.apiKey.trim()}`;

      // Thinking level parameter for Gemini
      const thinkingConfig = (() => {
        const lvl = settings.thinkingLevel || 'auto';
        if (lvl === 'off') return { thinkingBudget: 0 };
        if (lvl === 'low') return { thinkingBudget: 1024 };
        if (lvl === 'medium') return { thinkingBudget: 8192 };
        if (lvl === 'high') return { thinkingBudget: 24576 };
        return undefined; // 'auto' -> use model default
      })();

      let requestBody: Record<string, any> = {
        systemInstruction: {
          parts: [{ text: ENTRY_SYSTEM_PROMPT }],
        },
        contents: [{ role: 'user', parts: [{ text: userContent }] }],
        generationConfig: {
          temperature: settings.temperature,
          ...(thinkingConfig ? { thinkingConfig } : {}),
        },
      };

      let cacheResolutionMode: 'explicit' | 'implicit' | 'none' = 'none';
      let usedExplicitCacheName: string | undefined;
      let cacheNote: string | undefined;

      const cacheMode = settings.cacheMode || 'auto';
      if (cacheMode !== 'implicit') {
        const resolution = await getOrPrepareGeminiCache({
          apiKey: settings.apiKey,
          model: modelName,
          systemPrompt: ENTRY_SYSTEM_PROMPT,
          referenceFiles: settings.referenceFiles,
          ttlMinutes: settings.cacheTtlMinutes || 60,
          autoExtend: settings.autoExtendCache !== false,
        });

        cacheResolutionMode = resolution.mode;
        cacheNote = resolution.note;

        if (resolution.mode === 'explicit' && resolution.cachedContentName) {
          usedExplicitCacheName = resolution.cachedContentName;
          requestBody = {
            cachedContent: resolution.cachedContentName,
            contents: [{ role: 'user', parts: [{ text: userContent }] }],
            generationConfig: {
              temperature: settings.temperature,
              ...(thinkingConfig ? { thinkingConfig } : {}),
            },
          };
        }
      } else {
        cacheResolutionMode = 'implicit';
        cacheNote = '암시적 접두사 캐싱(Implicit Caching)을 적용합니다.';
      }

      let res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      // If failed with 400 and thinkingConfig was passed, retry once without thinkingConfig
      if (!res.ok && res.status === 400 && thinkingConfig) {
        console.warn('Gemini thinkingConfig not supported by model, retrying without thinkingConfig...');
        if (requestBody.generationConfig?.thinkingConfig) {
          delete requestBody.generationConfig.thinkingConfig;
        }
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });
      }

      // If explicit cachedContent expired on server, retry once with standard inline systemInstruction
      if (!res.ok && usedExplicitCacheName) {
        usedExplicitCacheName = undefined;
        cacheResolutionMode = 'implicit';
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: ENTRY_SYSTEM_PROMPT }],
            },
            contents: [{ role: 'user', parts: [{ text: userContent }] }],
            generationConfig: {
              temperature: settings.temperature,
            },
          }),
        });
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => null);
        throw new Error(errorData?.error?.message || `Gemini API 에러: ${res.statusText}`);
      }

      const data = await res.json();
      fullResponse = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';

      // Inspect Gemini usageMetadata for Context Cache token hits (both Explicit & Implicit Context Caching)
      cacheInfo = recordGeminiUsage(
        usedExplicitCacheName ? 'explicit' : (cacheResolutionMode === 'implicit' ? 'implicit' : 'none'),
        data?.usageMetadata,
        usedExplicitCacheName,
        cacheNote
      );
    } else if (settings.provider === 'anthropic') {
      const endpoint = 'https://api.anthropic.com/v1/messages';
      const lvl = settings.thinkingLevel || 'auto';
      const anthropicThinking = (() => {
        if (lvl === 'low') return { type: 'enabled', budget_tokens: 1024 };
        if (lvl === 'medium') return { type: 'enabled', budget_tokens: 4096 };
        if (lvl === 'high') return { type: 'enabled', budget_tokens: 16000 };
        return undefined;
      })();

      const maxTokens = anthropicThinking ? anthropicThinking.budget_tokens + 4000 : 4096;

      let res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': settings.apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: settings.model || 'claude-sonnet-4-5',
          max_tokens: maxTokens,
          ...(anthropicThinking ? { thinking: anthropicThinking } : {}),
          system: [
            {
              type: 'text',
              text: ENTRY_SYSTEM_PROMPT,
              ...(useCache ? { cache_control: { type: 'ephemeral' } } : {}),
            },
          ],
          messages: [{ role: 'user', content: userContent }],
          ...(anthropicThinking ? {} : { temperature: settings.temperature }),
        }),
      });

      // If failed with 400 and thinking was passed, retry once without thinking
      if (!res.ok && res.status === 400 && anthropicThinking) {
        console.warn('Anthropic thinking not supported, retrying without thinking...');
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': settings.apiKey.trim(),
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: settings.model || 'claude-sonnet-4-5',
            max_tokens: 4096,
            system: [
              {
                type: 'text',
                text: ENTRY_SYSTEM_PROMPT,
                ...(useCache ? { cache_control: { type: 'ephemeral' } } : {}),
              },
            ],
            messages: [{ role: 'user', content: userContent }],
            temperature: settings.temperature,
          }),
        });
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error?.message || `Anthropic API 오류: ${res.statusText}`);
      }

      const data = await res.json();
      fullResponse = data?.content?.[0]?.text || '';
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
        return undefined; // 'auto' or 'off'
      })();

      const openAIBody: Record<string, any> = {
        model: settings.model || 'gpt-5-mini',
        messages: [
          { role: 'system', content: ENTRY_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
        temperature: settings.temperature,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      };

      let res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey.trim()}` } : {}),
        },
        body: JSON.stringify(openAIBody),
      });

      // If failed with 400 and reasoning_effort was passed, retry once without reasoning_effort
      if (!res.ok && res.status === 400 && reasoningEffort) {
        console.warn('OpenAI reasoning_effort not supported, retrying without reasoning_effort...');
        delete openAIBody.reasoning_effort;
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey.trim()}` } : {}),
          },
          body: JSON.stringify(openAIBody),
        });
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error?.message || `API 요청 실패: ${res.statusText}`);
      }

      const data = await res.json();
      fullResponse = data.choices?.[0]?.message?.content || '';
    }

    // Parse JSON block from full response BEFORE stripping it from display text
    const patch = parseAIPatchFromResponse(fullResponse, targetId, context.project);

    // Parse thinking stream tags
    const thinkingParsed = parseThinkingStream(fullResponse);

    // Strip JSON code block so the user only sees clean, concise explanation + formatted thinking
    const cleanDisplayContent = stripJsonCodeBlocks(fullResponse, patch?.summary);

    if (onChunk) {
      onChunk(cleanDisplayContent);
    }

    // Store in Browser Cache Storage (`window.caches`) for 15 minutes
    if (useCache && cleanDisplayContent && patch) {
      await setCacheStorageItem(
        responseCacheKey,
        {
          content: cleanDisplayContent,
          patch,
          thinking: thinkingParsed.thinking,
          thinkingSteps: thinkingParsed.thinkingSteps,
          actions: patch.actions,
        },
        15 * 60 * 1000
      );
    }

    return {
      content: cleanDisplayContent,
      patch,
      cacheInfo,
      thinking: thinkingParsed.thinking,
      thinkingSteps: thinkingParsed.thinkingSteps,
      actions: patch?.actions,
    };
  } catch (err: any) {
    console.warn('LLM API failed, falling back to smart rule generator:', err);
    const allObjs = context.project?.objects?.map((o) => ({ id: o.id, name: o.name })) || [];
    const mock = generateSmartPresetResponse(prompt, targetId, allObjs);
    const cleanMock = stripJsonCodeBlocks(mock.content, mock.patch?.summary);
    return {
      content: `⚠️ API 호출 실패 (${err.message}). 내장 스마트 생성기로 전환하여 블록을 생성했습니다:\n\n${cleanMock}`,
      patch: mock.patch,
      thinking: mock.thinking,
      thinkingSteps: mock.thinkingSteps,
      actions: mock.actions,
    };
  }
}
