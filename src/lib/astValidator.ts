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

import type { EntryBlockAST, EntryThread } from '../types/entry';
import rawBlockSchema from './entryBlockSchema.json';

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
  point_direction: 'set_direction',
  rotate_by: 'rotate_by_angle',
  rotate: 'rotate_by_angle',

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
  stop_all: 'stop_code',
  stop: 'stop_code',
  create_clone: 'create_clone',
  clone: 'create_clone',
  delete_clone: 'delete_clone',
  remove_clone: 'delete_clone',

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
  set_costume: 'set_shape',
  set_shape: 'set_shape',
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
  start_scene: 'start_scene_of',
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
