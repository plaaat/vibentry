/**
 * LLM Client & Prompt Engine for Entry Vibe-Coding
 */
import type { AIPatchAction, ConsoleErrorItem, EntryProject, EntryThread, LLMSettings } from '../types/entry';

export const ENTRY_SYSTEM_PROMPT = `당신은 대한민국 최고의 '엔트리(Entry) 블록 코딩 전문가 AI'입니다.
사용자의 자연어 요청에 따라 엔트리(EntryJS)의 블록 AST(추상 구문 트리) 구조를 생성하고 수정합니다.

### 엔트리 블록 AST 규칙:
1. script는 스레드(Thread)들의 2차원 배열입니다: \`EntryThread[]\` -> \`EntryBlockAST[][]\`
2. 각 스레드의 첫 블록은 대개 시작 블록(이벤트 트리거)입니다:
   - \`{"type": "when_run_button_click", "x": 40, "y": 50}\` (시작하기 버튼 클릭했을 때)
   - \`{"type": "when_some_key_pressed", "params": [32], "x": 40, "y": 200}\` (키 눌렀을 때, 32는 스페이스바, 37=좌, 38=상, 39=우, 40=하)
   - \`{"type": "when_object_click"}\` (오브젝트를 클릭했을 때)
   - \`{"type": "when_message_cast", "params": ["messageId"]}\` (신호를 받았을 때)
3. 동작 블록:
   - \`{"type": "move_direction", "params": [10]}\` (이동 방향으로 10만큼 움직이기)
   - \`{"type": "bounce_wall"}\` (화면 끝에 닿으면 튕기기)
   - \`{"type": "move_x", "params": [10]}\` (x좌표를 10만큼 바꾸기)
   - \`{"type": "move_y", "params": [10]}\` (y좌표를 10만큼 바꾸기)
   - \`{"type": "locate_xy", "params": [0, 0]}\` (x:0, y:0 위치로 이동하기)
   - \`{"type": "rotate_relative", "params": [90]}\` (방향을 90도 회전)
4. 제어 및 반복 블록 (statements 필드에 하위 블록 배열을 포함):
   - \`{"type": "repeat_basic", "params": [10], "statements": [[{"type": "move_direction", "params": [5]}]]}\` (10번 반복)
   - \`{"type": "repeat_inf", "statements": [[{"type": "move_direction", "params": [2]}, {"type": "bounce_wall"}]]}\` (무한 반복)
   - \`{"type": "wait_second", "params": [0.5]}\` (0.5초 기다리기)
   - \`{"type": "if_then", "params": [{"type": "is_press_some_key", "params": [32]}], "statements": [[...]]}\` (만약 참이라면)
5. 생김새 / 소리 / 말하기:
   - \`{"type": "dialog", "params": ["안녕!", "speak"]}\` (안녕! 말하기)
   - \`{"type": "change_shape"}\` (다음 모양으로 바꾸기)
   - \`{"type": "sound_something_with_block", "params": ["soundId"]}\` (소리 재생)

### 응답 포맷:
설명과 함께 반드시 아래와 같은 JSON 코드 블록(\`\`\`json ... \`\`\`)을 1개 포함하여 응답하세요:
{
  "action": "partial_patch",
  "objectId": "선택된_오브젝트_ID",
  "targetScript": [
    [
      {"type": "when_run_button_click", "x": 40, "y": 50},
      {"type": "repeat_inf", "statements": [[{"type": "move_direction", "params": [10]}, {"type": "bounce_wall"}]]}
    ]
  ],
  "summary": "수정/추가된 기능 요약"
}
`;

/**
 * Generate Smart Preset Patches (Mock AI Engine for offline/instant use)
 */
export function generateSmartMockPatch(
  userPrompt: string,
  targetObjectId: string
): { content: string; patch: AIPatchAction } {
  const p = userPrompt.toLowerCase();

  // Jump logic
  if (p.includes('점프') || p.includes('jump')) {
    const jumpScript: EntryThread[] = [
      [
        { type: 'when_run_button_click', x: 40, y: 50 },
        {
          type: 'repeat_inf',
          statements: [
            [
              { type: 'move_direction', params: [2] },
              { type: 'change_shape' },
              { type: 'wait_second', params: [0.1] },
              { type: 'bounce_wall' },
            ],
          ],
        },
      ],
      [
        { type: 'when_some_key_pressed', params: [32], x: 40, y: 220 }, // 32 = Space
        {
          type: 'repeat_basic',
          params: [10],
          statements: [[{ type: 'move_y', params: [12] }]],
        },
        {
          type: 'wait_second',
          params: [0.1],
        },
        {
          type: 'repeat_basic',
          params: [10],
          statements: [[{ type: 'move_y', params: [-12] }]],
        },
      ],
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: targetObjectId,
      targetScript: jumpScript,
      summary: '스페이스바(Space) 점프 및 기본 전진 걷기 로직 적용',
    };

    return {
      content: `스페이스바(Space) 키를 누르면 위로 솟구쳤다가 중력처럼 착지하는 **점프 기능**을 구현했습니다!\n\n- **스페이스바 누름 트리거** (\`when_some_key_pressed\` 32)\n- **상승 10회 반복** (\`move_y: 12\`)\n- **체공 대기** (\`wait_second: 0.1\`)\n- **하강 10회 반복** (\`move_y: -12\`)`,
      patch,
    };
  }

  // Arrow keys control
  if (p.includes('방향키') || p.includes('조작') || p.includes('이동') || p.includes('arrow') || p.includes('move')) {
    const arrowScript: EntryThread[] = [
      [
        { type: 'when_some_key_pressed', params: [39], x: 40, y: 50 }, // Right
        { type: 'move_x', params: [15] },
        { type: 'change_shape' },
      ],
      [
        { type: 'when_some_key_pressed', params: [37], x: 40, y: 150 }, // Left
        { type: 'move_x', params: [-15] },
        { type: 'change_shape' },
      ],
      [
        { type: 'when_some_key_pressed', params: [38], x: 260, y: 50 }, // Up
        { type: 'move_y', params: [15] },
      ],
      [
        { type: 'when_some_key_pressed', params: [40], x: 260, y: 150 }, // Down
        { type: 'move_y', params: [-15] },
      ],
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: targetObjectId,
      targetScript: arrowScript,
      summary: '상/하/좌/우 4방향 방향키 조작 스크립트 적용',
    };

    return {
      content: `상/하/좌/우(←, ↑, →, ↓) 방향키로 엔트리봇을 자유롭게 제어할 수 있는 **4방향 이동 스크립트**를 작성했습니다.\n\n- 오른쪽 화살표: x +15 및 발걸음 모양 변경\n- 왼쪽 화살표: x -15 및 발걸음 모양 변경\n- 위쪽 화살표: y +15\n- 아래쪽 화살표: y -15`,
      patch,
    };
  }

  // Score & Timer
  if (p.includes('점수') || p.includes('타이머') || p.includes('변수') || p.includes('score')) {
    const scoreScript: EntryThread[] = [
      [
        { type: 'when_run_button_click', x: 40, y: 50 },
        { type: 'dialog', params: ['달려라! 점수 획득 게임 시작!', 'speak'] },
        {
          type: 'repeat_inf',
          statements: [
            [
              { type: 'move_direction', params: [5] },
              { type: 'bounce_wall' },
              { type: 'wait_second', params: [0.5] },
              { type: 'change_shape' },
            ],
          ],
        },
      ],
      [
        { type: 'when_object_click', x: 40, y: 220 },
        { type: 'dialog', params: ['나를 잡았다! +10점!', 'speak'] },
      ],
    ];

    const patch: AIPatchAction = {
      type: 'partial_patch',
      objectId: targetObjectId,
      targetScript: scoreScript,
      summary: '점수 획득 및 클릭 상호작용 스크립트 추가',
    };

    return {
      content: `점수 획득 및 클릭 상호작용 로직을 구성했습니다!\n\n- 시작 시 대사 출력\n- 마우스로 캐릭터 클릭 시 상호작용 및 점수 안내 대사`,
      patch,
    };
  }

  // Default: Walking & Bouncing patrol
  const patrolScript: EntryThread[] = [
    [
      { type: 'when_run_button_click', x: 40, y: 50 },
      {
        type: 'repeat_inf',
        statements: [
          [
            { type: 'move_direction', params: [10] },
            { type: 'change_shape' },
            { type: 'wait_second', params: [0.1] },
            { type: 'bounce_wall' },
          ],
        ],
      },
    ],
  ];

  return {
    content: `요청하신 기능("${userPrompt}")에 맞춰 엔트리 블록 스크립트를 생성했습니다. 화면 끝에 닿으면 튕기며 모양을 바꾸며 전진하는 로직입니다.`,
    patch: {
      type: 'partial_patch',
      objectId: targetObjectId,
      targetScript: patrolScript,
      summary: `${userPrompt} 기능 블록 적용`,
    },
  };
}

/**
 * Call LLM API (Gemini, OpenAI, Anthropic, Ollama, or Mock fallback)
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
): Promise<{ content: string; patch?: AIPatchAction }> {
  const targetId =
    context.selectedObjectId ||
    context.project?.objects?.[0]?.id ||
    '7y0y';

  // 1. If provider is mock or no API key, use the built-in smart preset generator
  if (settings.provider === 'mock' || !settings.apiKey.trim()) {
    // Simulate streaming delay for natural feel
    const result = generateSmartMockPatch(prompt, targetId);
    if (onChunk) {
      const words = result.content.split(' ');
      let accumulated = '';
      for (const w of words) {
        accumulated += (accumulated ? ' ' : '') + w;
        onChunk(accumulated);
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    return result;
  }

  // 2. Build full context payload for real LLM
  const projectSummary = context.project
    ? {
        name: context.project.name,
        objects: context.project.objects.map((o) => ({
          id: o.id,
          name: o.name,
          objectType: o.objectType,
          currentScript: o.script,
        })),
        variables: context.project.variables.map((v) => ({
          name: v.name,
          value: v.value,
        })),
      }
    : 'No active project';

  const userContent = `[현재 프로젝트 상태]
선택된 오브젝트 ID: ${targetId}
프로젝트 개요:
${JSON.stringify(projectSummary, null, 2)}

[최근 콘솔/실행 에러]
${
  context.recentErrors.length > 0
    ? context.recentErrors.map((e) => `- ${e.message}`).join('\n')
    : '에러 없음'
}

[사용자 요청]
${prompt}`;

  try {
    let fullResponse = '';

    if (settings.provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${
        settings.model || 'gemini-2.5-flash'
      }:generateContent?key=${settings.apiKey}`;

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${ENTRY_SYSTEM_PROMPT}\n\n${userContent}` }] }],
          generationConfig: {
            temperature: settings.temperature,
          },
        }),
      });

      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData?.error?.message || `Gemini API 에러: ${res.statusText}`);
      }

      const data = await res.json();
      fullResponse = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else if (settings.provider === 'openai' || settings.provider === 'ollama') {
      const base = settings.baseUrl || 'https://api.openai.com/v1';
      const endpoint = `${base.replace(/\/$/, '')}/chat/completions`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.apiKey}`,
        },
        body: JSON.stringify({
          model: settings.model || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: ENTRY_SYSTEM_PROMPT },
            { role: 'user', content: userContent },
          ],
          temperature: settings.temperature,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson?.error?.message || `API 요청 실패: ${res.statusText}`);
      }

      const data = await res.json();
      fullResponse = data.choices?.[0]?.message?.content || '';
    }

    if (onChunk) {
      onChunk(fullResponse);
    }

    // Parse JSON block from response
    const jsonMatch = fullResponse.match(/```(?:json)?\s*([\s\S]*?)```/);
    let patch: AIPatchAction | undefined;

    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[1]);
        if (parsed.action === 'partial_patch' && parsed.targetScript) {
          patch = {
            type: 'partial_patch',
            objectId: parsed.objectId || targetId,
            targetScript: parsed.targetScript,
            summary: parsed.summary || 'AI 블록 스크립트 수정',
          };
        } else if (parsed.action === 'full_project' && parsed.project) {
          patch = {
            type: 'full_project',
            fullProject: parsed.project,
            summary: parsed.summary || 'AI 전체 프로젝트 갱신',
          };
        } else if (parsed.action === 'create_variable' && parsed.name) {
          patch = {
            type: 'create_variable',
            variable: { name: parsed.name, value: parsed.value || 0 },
            summary: `변수 '${parsed.name}' 생성`,
          };
        }
      } catch (e) {
        console.warn('Failed to parse AI patch JSON:', e);
      }
    }

    return { content: fullResponse, patch };
  } catch (err: any) {
    // If API error, fallback to Smart Mock with notification
    console.warn('LLM API failed, falling back to smart rule generator:', err);
    const mock = generateSmartMockPatch(prompt, targetId);
    return {
      content: `⚠️ API 호출 실패 (${err.message}). 내장 스마트 생성기로 전환하여 블록을 생성했습니다:\n\n${mock.content}`,
      patch: mock.patch,
    };
  }
}
