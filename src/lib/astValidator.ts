/**
 * EntryJS Block AST Validator & Auto-Correction Engine
 *
 * Validates generated block threads against window.Entry.block registry (if loaded)
 * or the comprehensive Entry block schema dictionary (418 official blocks).
 *
 * Automatically corrects common LLM block hallucinations:
 * - change_x -> move_x
 * - change_y -> move_y
 * - set_x -> locate_x
 * - set_y -> locate_y
 * - forever -> repeat_inf
 * - repeat -> repeat_basic
 * - if -> _if
 * - if_else -> if_else
 *
 * Enforces 2D nested statement arrays (statements: [ [...] ]) for control blocks
 * and formats human / AI actionable feedback reports.
 */

import type {
  AIPatchAction,
  DryRunIssue,
  DryRunValidationResult,
  EntryBlockAST,
  EntryProject,
  EntryThread,
} from '../types/entry';
import rawBlockSchema from './entryBlockSchema.json';
import { compilePythonDslWithDiagnostics, type TranslationContext } from './pythonToEntryTranslator';

export interface BlockSchemaDef {
  category: string;
  skeleton: string;
  statementSlots: number;
}

export interface ValidationCorrection {
  original: string;
  corrected: string;
  path: string;
  reason: string;
}

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  blockType?: string;
  path?: string;
}

export interface ASTValidationResult {
  isValid: boolean;
  hasErrors: boolean;
  hasCorrections: boolean;
  threads: EntryThread[];
  corrections: ValidationCorrection[];
  errors: string[];
  warnings: string[];
  issues: ValidationIssue[];
  feedbackReport: string;
}

/**
 * Built-in schema dictionary loaded from 418 official EntryJS block definitions
 */
export const ENTRY_BLOCK_SCHEMA: Record<string, BlockSchemaDef> = (() => {
  const map: Record<string, BlockSchemaDef> = {};
  const raw = rawBlockSchema as Record<string, { cat: string; sk: string; slots: number }>;
  for (const [key, val] of Object.entries(raw)) {
    map[key] = {
      category: val.cat,
      skeleton: val.sk,
      statementSlots: val.slots,
    };
  }
  return map;
})();

/**
 * Common LLM Block Hallucinations Map
 */
export const COMMON_HALLUCINATIONS: Record<string, string> = {
  // Motion
  change_x: 'move_x',
  add_x: 'move_x',
  change_y: 'move_y',
  add_y: 'move_y',
  set_x: 'locate_x',
  set_y: 'locate_y',
  set_xy: 'locate_xy',
  goto_xy: 'locate_xy',
  go_to_xy: 'locate_xy',
  xy: 'locate_xy',
  glide: 'locate_xy_time',
  move_xy: 'move_xy_time',
  bounce: 'bounce_wall',
  bounce_edge: 'bounce_wall',
  bounce_on_edge: 'bounce_wall',
  point_direction: 'direction_absolute',
  set_direction: 'direction_absolute',
  rotate_by_angle: 'rotate_relative',
  rotate_by: 'rotate_relative',
  rotate: 'rotate_relative',

  // Flow / Control
  forever: 'repeat_inf',
  infinite_loop: 'repeat_inf',
  while_true: 'repeat_inf',
  repeat: 'repeat_basic',
  loop: 'repeat_basic',
  if: '_if',
  if_else: 'if_else',
  wait: 'wait_second',
  wait_sec: 'wait_second',
  wait_seconds: 'wait_second',
  stop_all: 'stop_object',
  stop: 'stop_object',
  stop_code: 'stop_object',
  create_clone: 'create_clone',
  clone: 'create_clone',
  delete_clone: 'delete_clone',
  remove_clone: 'delete_clone',
  remove_all_cast: 'remove_all_clones',
  remove_all_clone: 'remove_all_clones',

  // Events / Start
  when_start: 'when_run_button_click',
  when_run: 'when_run_button_click',
  when_run_button: 'when_run_button_click',
  when_key: 'when_some_key_pressed',
  when_press_key: 'when_some_key_pressed',
  when_key_pressed: 'when_some_key_pressed',
  when_click: 'when_object_click',
  when_object_clicked: 'when_object_click',
  when_click_canceled: 'when_object_click_canceled',
  when_click_cancle: 'when_object_click_canceled',
  when_message: 'when_message_cast',
  when_receive_message: 'when_message_cast',
  when_signal: 'when_message_cast',
  when_scene_starts: 'when_scene_start',
  when_clone: 'when_clone_start',
  when_cloned: 'when_clone_start',

  // Looks
  say: 'dialog',
  print: 'dialog',
  say_time: 'dialog_time',
  say_for: 'dialog_time',
  say_seconds: 'dialog_time',
  print_for_sec: 'dialog_time',
  think: 'dialog',
  think_time: 'dialog_time',
  remove_dialog: 'remove_dialog',
  clear_dialog: 'remove_dialog',
  next_costume: 'change_to_next_shape',
  next_shape: 'change_to_next_shape',
  set_costume: 'change_to_some_shape',
  set_shape: 'change_to_some_shape',
  change_size: 'change_scale_size',
  add_size: 'change_scale_size',
  set_size: 'set_scale_size',
  show: 'show',
  hide: 'hide',

  // Variable & List
  set_variable: 'set_variable',
  change_variable: 'change_variable',
  add_variable: 'change_variable',
  show_variable: 'show_variable',
  hide_variable: 'hide_variable',
  show_var: 'show_variable',
  hide_var: 'hide_variable',
  list_add: 'add_value_to_list',
  list_del: 'remove_value_from_list',

  // Judgement / Sensing
  is_touching: 'reach_something',
  touching: 'reach_something',
  touching_object: 'reach_something',
  is_key_pressed: 'is_press_some_key',
  key_pressed: 'is_press_some_key',
  is_mouse_clicked: 'is_clicked',
  mouse_down: 'is_clicked',

  // Calc / Math
  rand: 'calc_rand',
  randint: 'calc_rand',
  random: 'calc_rand',
  join: 'combine_something',

  // Sound
  play_sound: 'sound_something_with_block',
  play_sound_wait: 'sound_something_wait_with_block',

  // Signals / Scenes
  send_signal: 'message_cast',
  cast: 'message_cast',
  broadcast: 'message_cast',
  send_signal_wait: 'message_cast_wait',
  cast_wait: 'message_cast_wait',
  start_scene_of: 'start_scene',
};

/**
 * Checks if a block type is officially known by EntryJS (via runtime window.Entry.block or schema dictionary)
 */
export function isKnownEntryBlock(type: string): boolean {
  if (!type || typeof type !== 'string') return false;

  // 1. Check live window.Entry.block registry
  if (typeof window !== 'undefined' && (window as any).Entry?.block) {
    if (type in (window as any).Entry.block) {
      return true;
    }
  }

  // 2. Check built-in 418 block schema dictionary
  if (type in ENTRY_BLOCK_SCHEMA) {
    return true;
  }

  // 3. Special dynamic block types (functions, variables, expansions)
  if (
    type.startsWith('func_') ||
    type.startsWith('ai_') ||
    type.startsWith('expansion_') ||
    type === 'number' ||
    type === 'text' ||
    type === 'color' ||
    type === 'angle' ||
    type === 'True' ||
    type === 'False'
  ) {
    return true;
  }

  return false;
}

/**
 * Auto-corrects common LLM block hallucinations
 */
export function autoCorrectBlockType(type: string): { corrected: string; wasCorrected: boolean } {
  if (!type) return { corrected: type, wasCorrected: false };

  const clean = type.trim();
  const lower = clean.toLowerCase();

  // 1. Exact match in hallucination map
  if (COMMON_HALLUCINATIONS[lower]) {
    return { corrected: COMMON_HALLUCINATIONS[lower], wasCorrected: true };
  }

  // 2. Direct match with entry block schema
  if (isKnownEntryBlock(clean)) {
    return { corrected: clean, wasCorrected: false };
  }

  // 3. Fallback heuristic corrections
  if (lower.startsWith('change_x') || lower === 'add_x') return { corrected: 'move_x', wasCorrected: true };
  if (lower.startsWith('change_y') || lower === 'add_y') return { corrected: 'move_y', wasCorrected: true };
  if (lower.startsWith('set_x')) return { corrected: 'locate_x', wasCorrected: true };
  if (lower.startsWith('set_y')) return { corrected: 'locate_y', wasCorrected: true };
  if (lower.includes('forever')) return { corrected: 'repeat_inf', wasCorrected: true };
  if (lower === 'repeat') return { corrected: 'repeat_basic', wasCorrected: true };
  if (lower === 'if') return { corrected: '_if', wasCorrected: true };
  if (lower === 'if_else' || lower === 'ifelse') return { corrected: 'if_else', wasCorrected: true };

  return { corrected: clean, wasCorrected: false };
}

/**
 * Validates and normalizes 2D nested statement arrays for control blocks.
 * Control blocks in Entry require `statements: [ [...] ]` (2D array of EntryBlockAST).
 */
export function normalizeStatementArray(
  block: EntryBlockAST,
  schema: BlockSchemaDef | undefined,
  corrections: ValidationCorrection[],
  _issues: ValidationIssue[],
  path: string
): EntryBlockAST[][] | undefined {
  const isLoop =
    block.type === 'repeat_basic' ||
    block.type === 'repeat_inf' ||
    block.type === 'repeat_while_true' ||
    block.type === '_if' ||
    block.type === 'if_else' ||
    block.type === 'check_block_execution' ||
    (schema && schema.statementSlots > 0) ||
    (schema && schema.skeleton.includes('loop'));

  if (!isLoop) {
    if (block.statements && Array.isArray(block.statements) && block.statements.length > 0) {
      return block.statements;
    }
    return undefined;
  }

  const requiredSlots = block.type === 'if_else' ? 2 : (schema?.statementSlots || 1);

  // If statements is completely missing on a control block
  if (!block.statements || !Array.isArray(block.statements)) {
    corrections.push({
      original: `${block.type} missing statements`,
      corrected: `Initialized ${requiredSlots}D statement array`,
      path,
      reason: `Control block '${block.type}' requires a 2D statement array.`,
    });
    return Array.from({ length: requiredSlots }, () => []);
  }

  let stmts = block.statements;

  // Case 1: LLM provided 1D array instead of 2D array: e.g. [ { type: 'move_x' } ]
  if (stmts.length > 0 && !Array.isArray(stmts[0])) {
    corrections.push({
      original: '1D statement array [ { block } ]',
      corrected: '2D statement array [ [ { block } ] ]',
      path,
      reason: `Control block '${block.type}' must have 2D statement slots (statements: [ [blocks...] ]).`,
    });
    stmts = [stmts as unknown as EntryBlockAST[]];
  }

  // Case 2: if_else requires at least 2 statement slots [thenBranch, elseBranch]
  if (requiredSlots === 2 && stmts.length < 2) {
    corrections.push({
      original: `if_else with ${stmts.length} statement slot`,
      corrected: 'if_else with 2 statement slots [thenBranch, elseBranch]',
      path,
      reason: `'if_else' block requires exactly 2 statement slots in EntryJS.`,
    });
    while (stmts.length < 2) {
      stmts.push([]);
    }
  }

  return stmts;
}

/**
 * Validates and normalizes an individual Entry Block and its nested statements/params
 */
export function validateBlockNode(
  block: EntryBlockAST,
  path: string,
  corrections: ValidationCorrection[],
  issues: ValidationIssue[]
): EntryBlockAST {
  if (!block || typeof block !== 'object') {
    issues.push({
      severity: 'error',
      code: 'INVALID_BLOCK_OBJECT',
      message: `Block at ${path} is not an object.`,
      path,
    });
    return { type: 'when_run_button_click' };
  }

  let blockType = block.type || '';

  // 1. Check for hallucination & auto-correct block type
  const correction = autoCorrectBlockType(blockType);
  if (correction.wasCorrected) {
    corrections.push({
      original: blockType,
      corrected: correction.corrected,
      path,
      reason: `Auto-corrected common LLM block name '${blockType}' -> '${correction.corrected}'`,
    });
    blockType = correction.corrected;
  }

  // 2. Check if block type is recognized
  const isKnown = isKnownEntryBlock(blockType);
  if (!isKnown) {
    issues.push({
      severity: 'warning',
      code: 'UNKNOWN_BLOCK_TYPE',
      message: `Block type '${blockType}' is not found in official EntryJS block registry.`,
      blockType,
      path,
    });
  }

  const schema = ENTRY_BLOCK_SCHEMA[blockType];

  // 3. Validate & normalize 2D nested statements
  const normalizedStatements = normalizeStatementArray(
    { ...block, type: blockType },
    schema,
    corrections,
    issues,
    path
  );

  // Recursively validate nested blocks inside statements
  let validatedStatements: EntryBlockAST[][] | undefined = undefined;
  if (normalizedStatements) {
    validatedStatements = normalizedStatements.map((slot, slotIdx) => {
      if (!Array.isArray(slot)) return [];
      return slot.map((childBlock, childIdx) =>
        validateBlockNode(childBlock, `${path}.statements[${slotIdx}][${childIdx}]`, corrections, issues)
      );
    });
  }

  // 4. Validate nested blocks inside params (e.g. calculation / condition blocks)
  let validatedParams: any[] | undefined = undefined;
  if (Array.isArray(block.params)) {
    validatedParams = block.params.map((param, paramIdx) => {
      if (param && typeof param === 'object' && param.type) {
        return validateBlockNode(param, `${path}.params[${paramIdx}]`, corrections, issues);
      }
      return param;
    });
  }

  return {
    ...block,
    type: blockType,
    ...(validatedParams ? { params: validatedParams } : {}),
    ...(validatedStatements ? { statements: validatedStatements } : {}),
  };
}

/**
 * Pre-validates and auto-corrects an entire script thread list (EntryThread[])
 */
export function validateAndNormalizeAST(threads: EntryThread[]): ASTValidationResult {
  const corrections: ValidationCorrection[] = [];
  const issues: ValidationIssue[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Array.isArray(threads)) {
    return {
      isValid: false,
      hasErrors: true,
      hasCorrections: false,
      threads: [],
      corrections: [],
      errors: ['Invalid AST: threads must be an array of Entry threads.'],
      warnings: [],
      issues: [{ severity: 'error', code: 'INVALID_THREADS', message: 'Threads is not an array.' }],
      feedbackReport: '❌ 유효하지 않은 AST: 스크립트 스레드 배열이 아닙니다.',
    };
  }

  const normalizedThreads: EntryThread[] = threads.map((thread, threadIdx) => {
    if (!Array.isArray(thread)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_THREAD',
        message: `Thread ${threadIdx} is not an array of blocks.`,
        path: `threads[${threadIdx}]`,
      });
      return [];
    }

    return thread.map((block, blockIdx) =>
      validateBlockNode(block, `threads[${threadIdx}][${blockIdx}]`, corrections, issues)
    );
  });

  for (const issue of issues) {
    if (issue.severity === 'error') {
      errors.push(`${issue.path ? `[${issue.path}] ` : ''}${issue.message}`);
    } else if (issue.severity === 'warning') {
      warnings.push(`${issue.path ? `[${issue.path}] ` : ''}${issue.message}`);
    }
  }

  const hasErrors = errors.length > 0;
  const hasCorrections = corrections.length > 0;
  const isValid = !hasErrors;

  const result: ASTValidationResult = {
    isValid,
    hasErrors,
    hasCorrections,
    threads: normalizedThreads,
    corrections,
    errors,
    warnings,
    issues,
    feedbackReport: '',
  };

  result.feedbackReport = formatValidationFeedback(result);
  return result;
}

/**
 * Formats validation error reports into human/AI actionable feedback.
 */
export function formatValidationFeedback(result: ASTValidationResult): string {
  if (result.isValid && !result.hasCorrections && result.warnings.length === 0) {
    return '✅ **Entry AST 검증 완료**: 모든 블록 규격과 문법이 정상입니다.';
  }

  const lines: string[] = [];

  if (result.hasCorrections) {
    lines.push(`🔄 **블록 문법 자동 보정 (${result.corrections.length}건)**:`);
    for (const c of result.corrections) {
      lines.push(`- \`${c.original}\` → \`${c.corrected}\` (${c.reason})`);
    }
  }

  if (result.warnings.length > 0) {
    lines.push(`\n⚠️ **엔트리 블록 경고 (${result.warnings.length}건)**:`);
    for (const w of result.warnings) {
      lines.push(`- ${w}`);
    }
  }

  if (result.hasErrors) {
    lines.push(`\n❌ **치명적 AST 오류 (${result.errors.length}건)**:`);
    for (const e of result.errors) {
      lines.push(`- ${e}`);
    }
    lines.push('\n[AI 재시도 지침] 올바른 EntryJS 블록명(move_x, move_y, repeat_basic, _if 등)을 사용하여 2D statements 배열 규격을 준수하세요.');
  }

  return lines.join('\n');
}

const SAFE_ZONE_X_MIN = -200;
const SAFE_ZONE_X_MAX = 200;
const SAFE_ZONE_Y_MIN = -105;
const SAFE_ZONE_Y_MAX = 105;
const STAGE_BOUND_X_MIN = -240;
const STAGE_BOUND_X_MAX = 240;
const STAGE_BOUND_Y_MIN = -135;
const STAGE_BOUND_Y_MAX = 135;

function extractNumericLiteral(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && /^-?\d+(?:\.\d+)?$/.test(val.trim())) {
    const num = Number(val.trim());
    return Number.isFinite(num) ? num : null;
  }
  if (val && typeof val === 'object' && 'type' in val) {
    const blk = val as EntryBlockAST;
    if ((blk.type === 'number' || blk.type === 'angle') && Array.isArray(blk.params)) {
      return extractNumericLiteral(blk.params[0]);
    }
  }
  return null;
}

function buildDryRunTranslationContext(
  project?: EntryProject | null,
  patch?: AIPatchAction
): TranslationContext {
  const variables = [
    ...(project?.variables || [])
      .filter((v) => (v.variableType as string) !== 'list')
      .map((v) => ({ id: v.id, name: v.name })),
    ...(patch?.variable?.name
      ? [{ id: patch.variable.id || `var_${patch.variable.name}`, name: patch.variable.name }]
      : []),
    ...(Array.isArray(patch?.variables) ? patch.variables : [])
      .filter((v) => v && v.name)
      .map((v) => ({ id: v.id || `var_${v.name}`, name: v.name })),
    ...(Array.isArray(patch?.actions) ? patch.actions : [])
      .filter((a) => a && a.action === 'create_variable' && a.name)
      .map((a) => ({ id: a.id || `var_${a.name}`, name: a.name! })),
  ];

  const lists = [
    ...((project as (EntryProject & { lists?: Array<{ id?: string; name: string }> }) | null)?.lists || []).map(
      (l) => ({ id: l.id, name: l.name })
    ),
    ...(project?.variables || [])
      .filter((v) => (v.variableType as string) === 'list')
      .map((v) => ({ id: v.id, name: v.name })),
    ...(Array.isArray(patch?.lists) ? patch.lists : [])
      .filter((l) => l && l.name)
      .map((l) => ({ id: l.id || `list_${l.name}`, name: l.name })),
  ];

  const messages = [
    ...(project?.messages || []).map((m) => ({ id: m.id, name: m.name })),
    ...(Array.isArray(patch?.messages) ? patch.messages : [])
      .filter((m) => m && m.name)
      .map((m) => ({ id: m.id || `msg_${m.name}`, name: m.name })),
  ];

  const scenes = [
    ...(project?.scenes || []).map((s) => ({ id: s.id, name: s.name })),
    ...(Array.isArray(patch?.newScenes) ? patch.newScenes : [])
      .filter((s) => s && s.name)
      .map((s) => ({ id: s.id || `scene_${s.name}`, name: s.name })),
  ];

  const objects = [
    ...(project?.objects || []).map((o) => ({ id: o.id, name: o.name })),
    ...(Array.isArray(patch?.newObjects) ? patch.newObjects : [])
      .filter((o) => o && o.name)
      .map((o) => ({ id: o.id || `obj_${o.name}`, name: o.name })),
  ];

  return { variables, lists, messages, scenes, objects };
}

function buildKnownReferenceSets(
  project?: EntryProject | null,
  patch?: AIPatchAction
): {
  knownVars: Set<string>;
  knownLists: Set<string>;
  knownMessages: Set<string>;
  knownScenes: Set<string>;
} {
  const knownVars = new Set<string>();
  const knownLists = new Set<string>();
  const knownMessages = new Set<string>();
  const knownScenes = new Set<string>();

  const addRef = (set: Set<string>, id?: string, name?: string) => {
    if (id && id.trim()) set.add(id.trim());
    if (name && name.trim()) set.add(name.trim());
  };

  for (const v of project?.variables || []) {
    if ((v.variableType as string) === 'list') {
      addRef(knownLists, v.id, v.name);
    } else {
      addRef(knownVars, v.id, v.name);
    }
  }
  const projectLists = (project as (EntryProject & { lists?: Array<{ id?: string; name?: string }> }) | null)?.lists;
  if (Array.isArray(projectLists)) {
    for (const l of projectLists) {
      addRef(knownLists, l.id, l.name);
    }
  }
  for (const m of project?.messages || []) {
    addRef(knownMessages, m.id, m.name);
  }

  const baseScenes = project?.scenes || [];
  for (const s of baseScenes) {
    addRef(knownScenes, s.id, s.name);
  }
  if (patch?.variable) {
    addRef(knownVars, patch.variable.id, patch.variable.name);
  }
  for (const v of patch?.variables || []) {
    addRef(knownVars, v?.id, v?.name);
  }
  for (const a of patch?.actions || []) {
    if (a?.action === 'create_variable') {
      addRef(knownVars, a.id, a.name);
    }
  }
  for (const l of patch?.lists || []) {
    addRef(knownLists, l?.id, l?.name);
  }
  for (const m of patch?.messages || []) {
    addRef(knownMessages, m?.id, m?.name);
  }
  for (const s of patch?.newScenes || []) {
    addRef(knownScenes, s?.id, s?.name);
  }

  // Always allow default scene 1 and valid 1-based ordinal aliases up to total declared scenes
  knownScenes.add('7dwq');
  knownScenes.add('default');
  const uniqueSceneNames = new Set<string>();
  for (const s of baseScenes) {
    if (s.name?.trim()) uniqueSceneNames.add(s.name.trim());
  }
  for (const s of patch?.newScenes || []) {
    if (s?.name?.trim()) uniqueSceneNames.add(s.name.trim());
  }
  const totalScenes = Math.max(1, baseScenes.length + (patch?.newScenes?.length || 0), uniqueSceneNames.size);
  for (let i = 1; i <= totalScenes; i++) {
    knownScenes.add(`scene_${i}`);
    knownScenes.add(`scene${i}`);
    knownScenes.add(`장면 ${i}`);
    knownScenes.add(`${i}단계`);
    knownScenes.add(`${i}장면`);
  }

  return { knownVars, knownLists, knownMessages, knownScenes };
}

function formatDryRunRepairFeedback(issues: DryRunIssue[]): string {
  if (issues.length === 0) return '';
  const lines: string[] = [
    '[드라이런 사전 검증 오류 보고 - 아래 치명적 오류를 모두 수정한 뒤 다시 JSON 패치를 출력하세요]',
  ];

  issues.forEach((issue, idx) => {
    lines.push(
      `${idx + 1}. [${issue.category}]${issue.target ? ` (${issue.target})` : ''} ${issue.message}` +
        (issue.suggestion ? ` → 수정 방법: ${issue.suggestion}` : '')
    );
  });

  lines.push(
    '',
    '필수 준수 사항:',
    '- JSON 코드 블록(```json ... ```)과 Python-DSL 문법(괄호, 따옴표, 들여쓰기, 콜론)을 정확히 닫으세요.',
    '- 존재하는 EntryJS 공식 블록명만 사용하고, 제어 블록(repeat_basic, repeat_inf, _if, if_else)은 2D statements 규격을 지키세요.',
    '- 사용하는 모든 변수/리스트/신호/장면 ID 또는 이름은 반드시 variables, lists, messages, newScenes에 먼저 선언하세요.',
    '- 배경(isBackground: true)을 제외한 모든 오브젝트의 초기 좌표는 안전 영역(x: -200~200, y: -105~105) 안에 배치하세요.'
  );

  return lines.join('\n');
}

/**
 * Dry-run pre-validation pipeline before injecting any AI patch into EntryJS:
 * 1) JSON / Python-DSL parsing errors
 * 2) astValidator schema mismatches / unsupported block types
 * 3) Undeclared variable, list, signal (message), or scene references
 * 4) 480x270 stage safe-zone violations (x: -200~200, y: -105~105)
 */
export function validatePatchDryRun(params: {
  rawResponse?: string;
  patch?: AIPatchAction;
  project?: EntryProject | null;
}): DryRunValidationResult {
  const { rawResponse, patch, project } = params;
  const fatalErrors: DryRunIssue[] = [];
  const warnings: DryRunIssue[] = [];
  const seenKeys = new Set<string>();

  const pushIssue = (issue: DryRunIssue) => {
    const key = `${issue.severity}|${issue.category}|${issue.target || ''}|${issue.message}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    if (issue.severity === 'fatal') {
      fatalErrors.push(issue);
    } else {
      warnings.push(issue);
    }
  };

  // 1. Check rawResponse JSON/Python fence errors when no patch could be parsed
  if (rawResponse && !patch) {
    const strippedThinking = rawResponse.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
    const jsonFenceMatch = strippedThinking.match(/```json\b([\s\S]*?)(?:```|$)/i);
    if (jsonFenceMatch) {
      const candidate = jsonFenceMatch[1].trim();
      let parsedSuccessfully = false;
      try {
        const parsedObj = JSON.parse(candidate);
        if (parsedObj && typeof parsedObj === 'object') {
          parsedSuccessfully = true;
          // Pure educational learningGuide-only JSON without patch keys is valid
          if (!('learningGuide' in parsedObj)) {
            pushIssue({
              severity: 'fatal',
              category: 'json_parse',
              message: 'JSON 블록에 실행 가능한 패치 필드(actions, patches, newObjects, code 등)가 누락되었습니다.',
              suggestion: '올바른 Vibentry JSON 패치 형식으로 작성하세요.',
            });
          }
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        pushIssue({
          severity: 'fatal',
          category: 'json_parse',
          message: `JSON 구문 파싱 오류: ${errMsg}`,
          suggestion: '따옴표 이스케이프(\\" / \\n)와 중괄호 짝이 맞는 완전한 ```json ... ``` 블록을 출력하세요.',
        });
      }
      if (!parsedSuccessfully && !candidate) {
        pushIssue({
          severity: 'fatal',
          category: 'json_parse',
          message: '빈 ```json``` 코드 블록이 출력되었습니다.',
          suggestion: '유효한 JSON 패치 내용을 작성하세요.',
        });
      }
    } else {
      const pyFenceMatch = strippedThinking.match(/```(?:python|py)\b([\s\S]*?)(?:```|$)/i);
      if (pyFenceMatch && pyFenceMatch[1]?.trim()) {
        const ctx = buildDryRunTranslationContext(project, undefined);
        const dslRes = compilePythonDslWithDiagnostics(pyFenceMatch[1], ctx);
        for (const err of dslRes.errors) {
          pushIssue({
            severity: 'fatal',
            category: 'dsl_parse',
            message: err,
            suggestion: '지원되는 Python-DSL 함수와 들여쓰기 문법을 확인하세요.',
          });
        }
      }
    }
  }

  if (!patch) {
    return {
      isValid: fatalErrors.length === 0,
      fatalErrors,
      warnings,
      repairFeedback: formatDryRunRepairFeedback(fatalErrors),
    };
  }

  const translationCtx = buildDryRunTranslationContext(project, patch);
  const { knownVars, knownLists, knownMessages, knownScenes } = buildKnownReferenceSets(project, patch);

  // Collect DSL code items & AST script items to validate
  const codeTargets: Array<{ label: string; code: string }> = [];
  const scriptTargets: Array<{ label: string; threads: EntryThread[]; isBackground?: boolean }> = [];

  if (typeof patch.code === 'string' && patch.code.trim()) {
    codeTargets.push({ label: patch.objectId || '대상 오브젝트', code: patch.code });
  }
  if (Array.isArray(patch.targetScript) && patch.targetScript.length > 0) {
    scriptTargets.push({ label: patch.objectId || '대상 오브젝트', threads: patch.targetScript });
  }

  if (Array.isArray(patch.patches)) {
    patch.patches.forEach((p, idx) => {
      const label = p.objectId || `patches[${idx}]`;
      if (typeof p.code === 'string' && p.code.trim()) {
        codeTargets.push({ label, code: p.code });
      }
      if (Array.isArray(p.targetScript) && p.targetScript.length > 0) {
        scriptTargets.push({ label, threads: p.targetScript });
      }
    });
  }

  if (Array.isArray(patch.newObjects)) {
    patch.newObjects.forEach((obj, idx) => {
      const label = obj.name || obj.id || `newObjects[${idx}]`;
      if (typeof obj.code === 'string' && obj.code.trim()) {
        codeTargets.push({ label, code: obj.code });
      }
      if (Array.isArray(obj.script) && obj.script.length > 0) {
        scriptTargets.push({
          label,
          threads: obj.script,
          isBackground: Boolean(obj.isBackground),
        });
      }
    });
  }

  if (Array.isArray(patch.actions)) {
    patch.actions.forEach((act, idx) => {
      const label = act.name || act.objectId || `actions[${idx}]`;
      if (typeof act.code === 'string' && act.code.trim()) {
        codeTargets.push({ label, code: act.code });
      }
      const actThreads = act.targetScript || act.script;
      if (Array.isArray(actThreads) && actThreads.length > 0) {
        scriptTargets.push({
          label,
          threads: actThreads,
          isBackground: Boolean(act.isBackground),
        });
      }
    });
  }

  // 1b. Compile & verify all Python-DSL code snippets
  for (const item of codeTargets) {
    const dslRes = compilePythonDslWithDiagnostics(item.code, translationCtx);
    for (const err of dslRes.errors) {
      pushIssue({
        severity: 'fatal',
        category: 'dsl_parse',
        target: item.label,
        message: `Python-DSL 문법 오류: ${err}`,
        suggestion: 'def when_start(): 등의 지원 이벤트와 올바른 Python 들여쓰기·괄호·따옴표를 사용하세요.',
      });
    }
    if (dslRes.threads.length > 0) {
      scriptTargets.push({ label: item.label, threads: dslRes.threads });
    }
  }

  // 2. AST schema validation (structural errors + unknown/unsupported blocks)
  for (const item of scriptTargets) {
    const astRes = validateAndNormalizeAST(item.threads);
    for (const issue of astRes.issues) {
      if (issue.severity === 'error' || issue.code === 'UNKNOWN_BLOCK_TYPE') {
        pushIssue({
          severity: 'fatal',
          category: 'ast_schema',
          target: item.label,
          message:
            issue.code === 'UNKNOWN_BLOCK_TYPE'
              ? `지원하지 않는 블록 타입 '${issue.blockType}'이(가) 사용되었습니다.`
              : issue.message,
          suggestion:
            issue.code === 'UNKNOWN_BLOCK_TYPE'
              ? 'EntryJS 공식 블록(move_x, move_y, repeat_basic, repeat_inf, _if 등)이나 표준 Python-DSL 함수를 사용하세요.'
              : '올바른 블록 객체와 2D statements 배열 규격을 준수하세요.',
        });
      }
    }
  }

  // 3. Undeclared variable / list / message / scene references
  const checkSceneRef = (sceneRef: string | undefined, targetLabel: string) => {
    if (!sceneRef || !sceneRef.trim()) return;
    const clean = sceneRef.trim();
    if (!knownScenes.has(clean)) {
      pushIssue({
        severity: 'fatal',
        category: 'undeclared_ref',
        target: targetLabel,
        message: `선언되지 않은 장면 '${clean}'을(를) 참조했습니다.`,
        suggestion: `newScenes 배열에 {"id": "${clean}", "name": "..."}를 추가하거나 기존 장면 ID/이름을 사용하세요.`,
      });
    }
  };

  checkSceneRef(patch.sceneId || patch.scene, patch.objectId || 'patch');
  for (const p of patch.patches || []) {
    checkSceneRef(p.sceneId || p.scene, p.objectId || 'patches');
  }
  for (const obj of patch.newObjects || []) {
    checkSceneRef(obj.sceneId || obj.scene, obj.name || obj.id || 'newObjects');
  }
  for (const act of patch.actions || []) {
    checkSceneRef(act.sceneId, act.name || act.objectId || 'actions');
  }

  const walkBlockForRefsAndCoords = (
    block: unknown,
    targetLabel: string,
    isInitTopLevel: boolean,
    isBackground?: boolean
  ) => {
    if (!block || typeof block !== 'object') return;
    const blk = block as EntryBlockAST;
    const type = blk.type || '';
    const params = Array.isArray(blk.params) ? blk.params : [];

    // 3a. Variable blocks
    if (
      type === 'get_variable' ||
      type === 'set_variable' ||
      type === 'change_variable' ||
      type === 'show_variable' ||
      type === 'hide_variable'
    ) {
      const ref = typeof params[0] === 'string' ? params[0].trim() : '';
      if (!ref || !knownVars.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 변수 '${ref || '(빈 값)'}'을(를) '${type}' 블록에서 참조했습니다.`,
          suggestion: `variables 배열에 {"id": "var_${ref || 'name'}", "name": "${ref || '변수명'}", "value": 0}를 먼저 선언하세요.`,
        });
      }
    }

    // 3b. List blocks
    if (
      type === 'add_value_to_list' ||
      type === 'remove_value_from_list' ||
      type === 'value_of_index_from_list' ||
      type === 'length_of_list' ||
      type === 'is_included_in_list'
    ) {
      const ref = typeof params[1] === 'string' ? params[1].trim() : '';
      if (!ref || !knownLists.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 리스트 '${ref || '(빈 값)'}'을(를) '${type}' 블록에서 참조했습니다.`,
          suggestion: `lists 배열에 {"id": "list_${ref || 'name'}", "name": "${ref || '리스트명'}", "items": []}를 먼저 선언하세요.`,
        });
      }
    }
    if (type === 'show_list' || type === 'hide_list') {
      const ref = typeof params[0] === 'string' ? params[0].trim() : '';
      if (!ref || !knownLists.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 리스트 '${ref || '(빈 값)'}'을(를) '${type}' 블록에서 참조했습니다.`,
          suggestion: `lists 배열에 해당 리스트를 먼저 선언하세요.`,
        });
      }
    }

    // 3c. Signal (Message) blocks
    if (type === 'when_message_cast') {
      const ref = typeof params[1] === 'string' ? params[1].trim() : '';
      if (!ref || !knownMessages.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 신호 '${ref || '(빈 값)'}'을(를) 'when_message_cast'에서 사용했습니다.`,
          suggestion: `messages 배열에 {"id": "msg_${ref || 'signal'}", "name": "${ref || '신호이름'}"}를 먼저 선언하세요.`,
        });
      }
    }
    if (type === 'message_cast' || type === 'message_cast_wait') {
      const ref = typeof params[0] === 'string' ? params[0].trim() : '';
      if (!ref || !knownMessages.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 신호 '${ref || '(빈 값)'}'을(를) '${type}'에서 보냈습니다.`,
          suggestion: `messages 배열에 {"id": "msg_${ref || 'signal'}", "name": "${ref || '신호이름'}"}를 먼저 선언하세요.`,
        });
      }
    }

    // 3d. Scene switch block
    if (type === 'start_scene') {
      const ref = typeof params[0] === 'string' ? params[0].trim() : '';
      if (!ref || !knownScenes.has(ref)) {
        pushIssue({
          severity: 'fatal',
          category: 'undeclared_ref',
          target: targetLabel,
          message: `선언되지 않은 장면 '${ref || '(빈 값)'}'을(를) 'start_scene'에서 참조했습니다.`,
          suggestion: `newScenes 배열에 해당 장면을 먼저 선언하세요.`,
        });
      }
    }

    // 4b. Safe-zone / stage bounds validation for literal coordinate blocks
    if (!isBackground && (type === 'locate_xy' || type === 'locate_x' || type === 'locate_y')) {
      const xMin = isInitTopLevel ? SAFE_ZONE_X_MIN : STAGE_BOUND_X_MIN;
      const xMax = isInitTopLevel ? SAFE_ZONE_X_MAX : STAGE_BOUND_X_MAX;
      const yMin = isInitTopLevel ? SAFE_ZONE_Y_MIN : STAGE_BOUND_Y_MIN;
      const yMax = isInitTopLevel ? SAFE_ZONE_Y_MAX : STAGE_BOUND_Y_MAX;
      const zoneLabel = isInitTopLevel
        ? '초기 안전 영역(x: -200~200, y: -105~105)'
        : '무대 영역(x: -240~240, y: -135~135)';

      if (type === 'locate_xy') {
        const nx = extractNumericLiteral(params[0]);
        const ny = extractNumericLiteral(params[1]);
        if (nx !== null && (nx < xMin || nx > xMax)) {
          pushIssue({
            severity: 'fatal',
            category: 'safe_zone',
            target: targetLabel,
            message: `${type}의 x좌표(${nx})가 ${zoneLabel}을 벗어났습니다.`,
            suggestion: `x좌표를 ${xMin}~${xMax} 범위로 수정하세요.`,
          });
        }
        if (ny !== null && (ny < yMin || ny > yMax)) {
          pushIssue({
            severity: 'fatal',
            category: 'safe_zone',
            target: targetLabel,
            message: `${type}의 y좌표(${ny})가 ${zoneLabel}을 벗어났습니다.`,
            suggestion: `y좌표를 ${yMin}~${yMax} 범위로 수정하세요.`,
          });
        }
      } else if (type === 'locate_x') {
        const nx = extractNumericLiteral(params[0]);
        if (nx !== null && (nx < xMin || nx > xMax)) {
          pushIssue({
            severity: 'fatal',
            category: 'safe_zone',
            target: targetLabel,
            message: `${type}의 x좌표(${nx})가 ${zoneLabel}을 벗어났습니다.`,
            suggestion: `x좌표를 ${xMin}~${xMax} 범위로 수정하세요.`,
          });
        }
      } else if (type === 'locate_y') {
        const ny = extractNumericLiteral(params[0]);
        if (ny !== null && (ny < yMin || ny > yMax)) {
          pushIssue({
            severity: 'fatal',
            category: 'safe_zone',
            target: targetLabel,
            message: `${type}의 y좌표(${ny})가 ${zoneLabel}을 벗어났습니다.`,
            suggestion: `y좌표를 ${yMin}~${yMax} 범위로 수정하세요.`,
          });
        }
      }
    }

    // Recurse into params (nested expressions)
    for (const p of params) {
      if (p && typeof p === 'object' && 'type' in p) {
        walkBlockForRefsAndCoords(p, targetLabel, false, isBackground);
      }
    }

    // Recurse into statements (loops / conditions are no longer top-level init)
    if (Array.isArray(blk.statements)) {
      for (const branch of blk.statements) {
        if (!Array.isArray(branch)) continue;
        for (const child of branch) {
          walkBlockForRefsAndCoords(child, targetLabel, false, isBackground);
        }
      }
    }
  };

  for (const item of scriptTargets) {
    for (const thread of item.threads) {
      if (!Array.isArray(thread)) continue;
      const headType = thread[0]?.type || '';
      const isStartEvent = headType === 'when_run_button_click' || headType === 'when_scene_start';
      let beforeControlOrWait = isStartEvent;

      for (let i = 0; i < thread.length; i++) {
        const blk = thread[i];
        if (!blk || typeof blk !== 'object') continue;
        if (
          i > 0 &&
          (blk.type === 'repeat_inf' ||
            blk.type === 'repeat_basic' ||
            blk.type === 'repeat_while_true' ||
            blk.type === 'wait_second' ||
            blk.type === 'wait_until_true')
        ) {
          beforeControlOrWait = false;
        }
        walkBlockForRefsAndCoords(blk, item.label, beforeControlOrWait, item.isBackground);
      }
    }
  }

  // 4a. Safe-zone validation on explicit object/patch coordinates (x: -200~200, y: -105~105)
  const validateExplicitCoords = (
    x: number | undefined,
    y: number | undefined,
    isBackground: boolean | undefined,
    label: string
  ) => {
    if (isBackground) return;
    if (x !== undefined && (!Number.isFinite(x) || x < SAFE_ZONE_X_MIN || x > SAFE_ZONE_X_MAX)) {
      pushIssue({
        severity: 'fatal',
        category: 'safe_zone',
        target: label,
        message: `배치 좌표 x=${x}가 480×270 무대 안전 영역(${SAFE_ZONE_X_MIN}~${SAFE_ZONE_X_MAX})을 벗어났습니다.`,
        suggestion: `x좌표를 ${SAFE_ZONE_X_MIN}~${SAFE_ZONE_X_MAX} 안으로 조정하세요.`,
      });
    }
    if (y !== undefined && (!Number.isFinite(y) || y < SAFE_ZONE_Y_MIN || y > SAFE_ZONE_Y_MAX)) {
      pushIssue({
        severity: 'fatal',
        category: 'safe_zone',
        target: label,
        message: `배치 좌표 y=${y}가 480×270 무대 안전 영역(${SAFE_ZONE_Y_MIN}~${SAFE_ZONE_Y_MAX})을 벗어났습니다.`,
        suggestion: `y좌표를 ${SAFE_ZONE_Y_MIN}~${SAFE_ZONE_Y_MAX} 안으로 조정하세요.`,
      });
    }
  };

  validateExplicitCoords(patch.x, patch.y, false, patch.objectId || 'patch');
  for (const p of patch.patches || []) {
    validateExplicitCoords(p.x, p.y, false, p.objectId || 'patches');
  }
  for (const obj of patch.newObjects || []) {
    validateExplicitCoords(obj.x, obj.y, obj.isBackground, obj.name || obj.id || 'newObjects');
  }
  for (const act of patch.actions || []) {
    if (act.action === 'add_object' || act.action === 'patch_script') {
      validateExplicitCoords(act.x, act.y, act.isBackground, act.name || act.objectId || 'actions');
    }
  }

  return {
    isValid: fatalErrors.length === 0,
    fatalErrors,
    warnings,
    repairFeedback: formatDryRunRepairFeedback(fatalErrors),
  };
}
