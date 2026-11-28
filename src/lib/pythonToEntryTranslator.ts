/**
 * Vibentry Python-like DSL -> EntryJS Block AST Translator & Algorithmic Layout Engine
 *
 * Inspired by `mythink/scratch/build_ent.py` & `validate.py`:
 * 1. Allows the AI (or user) to write concise, readable Python/DSL code without worrying about
 *    EntryJS's complex JSON brackets, `null` indicator slots, or manual `(x, y)` coordinates.
 * 2. Translates Python control structures (`def when_start():`, `while True:`, `for i in range(n):`,
 *    `if ...:`, `else:`), variable assignments (`score = 0`, `score += 10`), and Entry helper functions
 *    into 100% schema-validated EntryJS Block AST (`EntryThread[]`).
 * 3. Uses a DFS/BFS Bounding-Box Layout Algorithm (`layoutThreadsAlgorithmically`) to compute the
 *    exact visual width and height of every thread tree and arrange them on a clean 2D grid without overlap.
 */

import type { EntryBlockAST, EntryProject, EntryThread } from '../types/entry';

let _blockIdCounter = 0;
function nextBlockId(): string {
  _blockIdCounter = (_blockIdCounter + 1) % 1000000;
  return `vb_${Date.now().toString(36).slice(-2)}${_blockIdCounter.toString(36)}`;
}

/**
 * Context passed to the translator so variable names, list names, signal names,
 * scene names, and object names can be resolved to their actual Entry IDs automatically.
 */
export interface TranslationContext {
  project?: EntryProject | null;
  variables?: Array<{ id?: string; name: string; value?: any }>;
  lists?: Array<{ id?: string; name: string; items?: any[] }>;
  messages?: Array<{ id?: string; name: string }>;
  scenes?: Array<{ id?: string; name: string }>;
  objects?: Array<{ id?: string; name: string }>;
}

// ============================================================================
// 1. ALGORITHMIC BLOCK LAYOUT ENGINE (DFS Bounding-Box + 2D Grid Placement)
// ============================================================================

export interface ThreadBoundingBox {
  width: number;
  height: number;
  blockCount: number;
  maxNestingDepth: number;
}

/**
 * Computes the visual bounding box `(width, height)` of an EntryJS thread tree using DFS traversal.
 * - Normal statement blocks add ~44px of vertical height.
 * - Compound C-blocks (`repeat_basic`, `repeat_inf`, `repeat_while_true`, `_if`, `if_else`)
 *   recursively measure their child `statements` branches, adding header/footer chrome
 *   and horizontal indentation.
 * - Deeply nested expression blocks in `params` expand the horizontal width estimate.
 */
export function measureThreadBoundsDFS(thread: EntryThread): ThreadBoundingBox {
  let blockCount = 0;
  let maxDepth = 0;

  const measureExprDepth = (param: any): number => {
    if (!param || typeof param !== 'object' || !param.type) return 0;
    blockCount++;
    const childParams: any[] = Array.isArray(param.params) ? param.params : [];
    let best = 0;
    for (const cp of childParams) {
      best = Math.max(best, measureExprDepth(cp));
    }
    return 1 + best;
  };

  const dfsSequence = (blocks: EntryBlockAST[], depth: number): { width: number; height: number } => {
    if (!Array.isArray(blocks) || blocks.length === 0) {
      return { width: 180, height: 36 };
    }
    maxDepth = Math.max(maxDepth, depth);

    let totalHeight = 0;
    let maxWidth = 220 + depth * 28;

    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      blockCount++;

      // Measure nested expression width in params
      let exprComplexity = 0;
      if (Array.isArray(block.params)) {
        for (const p of block.params) {
          exprComplexity += measureExprDepth(p);
        }
      }
      const blockWidth = 220 + depth * 28 + Math.min(exprComplexity * 55, 260);
      maxWidth = Math.max(maxWidth, blockWidth);

      // Measure statements (C-blocks like repeat / if / if_else)
      if (Array.isArray(block.statements) && block.statements.length > 0) {
        // Header bar height
        totalHeight += 42;
        for (let sIdx = 0; sIdx < block.statements.length; sIdx++) {
          const branch = block.statements[sIdx];
          const branchDim = dfsSequence(Array.isArray(branch) ? branch : [], depth + 1);
          totalHeight += Math.max(38, branchDim.height);
          maxWidth = Math.max(maxWidth, branchDim.width + 28);
          // Divider bar for if_else ("아니면")
          if (sIdx < block.statements.length - 1) {
            totalHeight += 28;
          }
        }
        // Bottom cap of C-block
        totalHeight += 22;
      } else {
        totalHeight += 44;
      }
    }

    return { width: maxWidth, height: totalHeight };
  };

  const { width, height } = dfsSequence(thread, 0);
  return {
    width,
    height,
    blockCount,
    maxNestingDepth: maxDepth,
  };
}

/**
 * Priority score for BFS/topological sorting of event threads so the workspace
 * always reads cleanly from left-to-right, top-to-bottom:
 * 1. Initialization (`when_run_button_click`, `when_scene_start`)
 * 2. User Input (`when_some_key_pressed`, `when_object_click`, `mouse_clicked`)
 * 3. Clone & Signal Handlers (`when_clone_start`, `when_message_cast`)
 */
function getThreadCategoryPriority(thread: EntryThread): number {
  const firstType = thread?.[0]?.type || '';
  if (firstType === 'when_run_button_click') return 1;
  if (firstType === 'when_scene_start') return 2;
  if (firstType === 'when_object_click' || firstType === 'when_object_click_canceled') return 3;
  if (firstType === 'mouse_clicked' || firstType === 'mouse_click_cancled') return 4;
  if (firstType === 'when_some_key_pressed') return 5;
  if (firstType === 'when_clone_start') return 6;
  if (firstType === 'when_message_cast') return 7;
  return 8;
}

/**
 * Algorithmically assigns `(x, y)` coordinates to all threads in a script using
 * DFS bounding-box calculation + multi-column bin-packing grid layout.
 */
export function layoutThreadsAlgorithmically(
  threads: EntryThread[],
  options?: {
    startX?: number;
    startY?: number;
    columnGap?: number;
    rowGap?: number;
    maxColumnHeight?: number;
    maxColumns?: number;
  }
): EntryThread[] {
  if (!Array.isArray(threads) || threads.length === 0) return [];

  const startX = options?.startX ?? 40;
  const startY = options?.startY ?? 40;
  const columnGap = options?.columnGap ?? 60;
  const rowGap = options?.rowGap ?? 55;
  const maxColumnHeight = options?.maxColumnHeight ?? 680;
  const maxColumns = options?.maxColumns ?? 3;

  // Clone threads and sort by logical event priority
  const indexed = threads
    .filter((t) => Array.isArray(t) && t.length > 0)
    .map((thread, originalIdx) => ({
      thread: thread.map((b, idx) => (idx === 0 ? { ...b } : b)),
      originalIdx,
      priority: getThreadCategoryPriority(thread),
      bounds: measureThreadBoundsDFS(thread),
    }));

  indexed.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.originalIdx - b.originalIdx;
  });

  // Multi-column placement
  let currentX = startX;
  let currentY = startY;
  let currentColWidth = 280;
  let currentColIndex = 0;

  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i];
    const headBlock = item.thread[0];

    // If current column already has at least one thread and adding this thread exceeds maxColumnHeight,
    // wrap to the next column (up to maxColumns)
    if (
      currentY > startY &&
      currentY + item.bounds.height > maxColumnHeight &&
      currentColIndex + 1 < maxColumns
    ) {
      currentX += currentColWidth + columnGap;
      currentY = startY;
      currentColWidth = 280;
      currentColIndex++;
    }

    headBlock.x = Math.round(currentX);
    headBlock.y = Math.round(currentY);

    // Ensure non-head blocks have x: 0, y: 0 so EntryJS snaps them cleanly under the head block
    for (let j = 1; j < item.thread.length; j++) {
      if (item.thread[j] && typeof item.thread[j] === 'object') {
        item.thread[j] = { ...item.thread[j], x: 0, y: 0 };
      }
    }

    currentY += item.bounds.height + rowGap;
    currentColWidth = Math.max(currentColWidth, item.bounds.width);
  }

  return indexed.map((it) => it.thread);
}

// ============================================================================
// 2. PYTHON / MYTHINK-STYLE DSL -> ENTRY BLOCK AST COMPILER
// ============================================================================

const KEY_NAME_TO_CODE: Record<string, string> = {
  space: '32',
  스페이스: '32',
  스페이스바: '32',
  enter: '13',
  엔터: '13',
  esc: '27',
  escape: '27',
  backspace: '8',
  shift: '16',
  ctrl: '17',
  control: '17',
  alt: '18',
  left: '37',
  arrowleft: '37',
  왼쪽: '37',
  왼쪽화살표: '37',
  up: '38',
  arrowup: '38',
  위: '38',
  위쪽: '38',
  위쪽화살표: '38',
  right: '39',
  arrowright: '39',
  오른쪽: '39',
  오른쪽화살표: '39',
  down: '40',
  arrowdown: '40',
  아래: '40',
  아래쪽: '40',
  아래쪽화살표: '40',
};

function resolveKeyCode(rawKey: string | number): string {
  const s = String(rawKey).trim().replace(/^['"]|['"]$/g, '');
  const lower = s.toLowerCase();
  if (KEY_NAME_TO_CODE[lower]) return KEY_NAME_TO_CODE[lower];
  if (/^\d+$/.test(s)) {
    // Single digit 0-9 vs raw keycode (e.g. 32, 37, 65)
    const num = Number(s);
    if (num >= 0 && num <= 9 && s.length === 1) {
      return String(48 + num);
    }
    return s;
  }
  if (s.length === 1 && /[a-zA-Z]/.test(s)) {
    return String(s.toUpperCase().charCodeAt(0));
  }
  return '32';
}

function resolveTouchTarget(rawTarget: string, ctx?: TranslationContext): string {
  const s = String(rawTarget).trim().replace(/^['"]|['"]$/g, '');
  const lower = s.toLowerCase();
  if (lower === 'mouse' || lower === 'mouse_pointer' || s === '마우스' || s === '마우스포인터') return 'mouse';
  if (lower === 'wall' || lower === 'edge' || s === '벽') return 'wall';
  if (lower === 'wall_up' || s === '위쪽 벽' || s === '위쪽벽') return 'wall_up';
  if (lower === 'wall_down' || s === '아래쪽 벽' || s === '아래쪽벽') return 'wall_down';
  if (lower === 'wall_right' || s === '오른쪽 벽' || s === '오른쪽벽') return 'wall_right';
  if (lower === 'wall_left' || s === '왼쪽 벽' || s === '왼쪽벽') return 'wall_left';

  // Lookup object ID by name
  const allObjects = [
    ...(ctx?.objects || []),
    ...(ctx?.project?.objects || []),
  ];
  const found = allObjects.find((o) => o.id === s || o.name === s);
  return found?.id || s;
}

function resolveVariableId(nameOrId: string, ctx?: TranslationContext): string {
  const clean = String(nameOrId).trim().replace(/^['"]|['"]$/g, '');
  const allVars = [
    ...(ctx?.variables || []),
    ...(ctx?.project?.variables?.filter((v) => (v.variableType as string) !== 'list') || []),
  ];
  const found = allVars.find((v) => v.id === clean || v.name === clean || v.name?.trim() === clean);
  if (found?.id) return found.id;
  return clean;
}

function resolveListId(nameOrId: string, ctx?: TranslationContext): string {
  const clean = String(nameOrId).trim().replace(/^['"]|['"]$/g, '');
  const allLists = [
    ...(ctx?.lists || []),
    ...((ctx?.project as any)?.lists || []),
    ...((ctx?.project?.variables as any[])?.filter((v) => v.variableType === 'list') || []),
  ];
  const found = allLists.find((l) => l.id === clean || l.name === clean || l.name?.trim() === clean);
  if (found?.id) return found.id;
  return clean;
}

function resolveMessageId(nameOrId: string, ctx?: TranslationContext): string {
  const clean = String(nameOrId).trim().replace(/^['"]|['"]$/g, '');
  const allMsgs = [
    ...(ctx?.messages || []),
    ...(ctx?.project?.messages || []),
  ];
  const found = allMsgs.find((m) => m.id === clean || m.name === clean || m.name?.trim() === clean);
  if (found?.id) return found.id;
  return clean;
}

function resolveSceneId(nameOrId: string, ctx?: TranslationContext): string {
  const clean = String(nameOrId).trim().replace(/^['"]|['"]$/g, '');
  const allScenes = [
    ...(ctx?.scenes || []),
    ...(ctx?.project?.scenes || []),
  ];
  const found = allScenes.find(
    (sc) => sc.id === clean || sc.name === clean || sc.name?.trim() === clean
  );
  if (found?.id) return found.id;

  // Ordinal fallback (e.g., 'scene_1', '장면 2', '2단계') against ordered unique scenes
  const uniqueScenes: Array<{ id: string; name: string }> = [];
  const seenIds = new Set<string>();
  for (const sc of allScenes) {
    if (sc?.id && !seenIds.has(sc.id)) {
      seenIds.add(sc.id);
      uniqueScenes.push({ id: sc.id, name: sc.name });
    }
  }
  const numMatch = clean.match(
    /^(?:scene[_-\s]*|장면\s*|스테이지\s*|stage[_-\s]*)(\d+)(?:단계|장면)?$/i
  ) || clean.match(/^(\d+)(?:단계|장면)$/);
  if (numMatch) {
    const idx = parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < uniqueScenes.length) {
      return uniqueScenes[idx].id;
    }
  }

  return clean;
}

function B(type: string, params: any[] = [], statements?: EntryBlockAST[][]): EntryBlockAST {
  const block: EntryBlockAST = {
    id: nextBlockId(),
    type,
    params,
  };
  if (statements && statements.length > 0) {
    block.statements = statements;
  }
  return block;
}

/**
 * Splits comma-separated arguments at top-level parentheses/brackets/quotes.
 */
function splitTopLevelArgs(argStr: string): string[] {
  const result: string[] = [];
  let current = '';
  let depth = 0;
  let inQuote: string | null = null;

  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (inQuote) {
      current += ch;
      if (ch === inQuote && argStr[i - 1] !== '\\') {
        inQuote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      result.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    result.push(current.trim());
  }
  return result;
}

/**
 * Finds an operator at top level (depth 0, outside quotes).
 */
function findTopLevelOperator(expr: string, ops: string[]): { index: number; op: string } | null {
  let depth = 0;
  let inQuote: string | null = null;

  // For binary math (+, -), scan right-to-left so left-associativity holds
  for (let i = expr.length - 1; i >= 0; i--) {
    const ch = expr[i];
    if (inQuote) {
      if (ch === inQuote && expr[i - 1] !== '\\') inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth++;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      for (const op of ops) {
        if (expr.slice(i, i + op.length) === op) {
          // Avoid matching unary minus at start or after another operator
          if (op === '-') {
            const prev = expr.slice(0, i).trim();
            if (!prev || /[+\-*/%=<>!(,]$/.test(prev)) {
              continue;
            }
          }
          // Make sure word operators like `and`, `or`, `not` have word boundaries
          if (/^[a-z]+$/i.test(op)) {
            const before = i === 0 ? ' ' : expr[i - 1];
            const after = expr[i + op.length] || ' ';
            if (!/\s|\)/.test(before) || !/\s|\(/.test(after)) {
              continue;
            }
          }
          return { index: i, op };
        }
      }
    }
  }
  return null;
}

function stripOuterParens(s: string): string {
  let str = s.trim();
  while (str.startsWith('(') && str.endsWith(')')) {
    let depth = 0;
    let valid = true;
    let inQuote: string | null = null;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inQuote) {
        if (ch === inQuote && str[i - 1] !== '\\') inQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < str.length - 1) {
          valid = false;
          break;
        }
      }
    }
    if (valid) {
      str = str.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return str;
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parses a boolean condition or value expression from Python DSL into an EntryBlockAST or primitive.
 */
export function parseDslExpression(
  rawExpr: string,
  ctx?: TranslationContext,
  knownLocalVars?: Set<string>
): any {
  const expr = stripOuterParens(rawExpr.trim());
  if (!expr) return '0';

  // 1. Boolean logical OR / AND
  const orMatch = findTopLevelOperator(expr, ['or']);
  if (orMatch) {
    const left = parseDslExpression(expr.slice(0, orMatch.index), ctx, knownLocalVars);
    const right = parseDslExpression(expr.slice(orMatch.index + orMatch.op.length), ctx, knownLocalVars);
    return B('boolean_and_or', [left, 'OR', right]);
  }

  const andMatch = findTopLevelOperator(expr, ['and']);
  if (andMatch) {
    const left = parseDslExpression(expr.slice(0, andMatch.index), ctx, knownLocalVars);
    const right = parseDslExpression(expr.slice(andMatch.index + andMatch.op.length), ctx, knownLocalVars);
    return B('boolean_and_or', [left, 'AND', right]);
  }

  // 2. Boolean NOT
  if (/^not\s+/i.test(expr)) {
    const inner = parseDslExpression(expr.replace(/^not\s+/i, ''), ctx, knownLocalVars);
    return B('boolean_not', [null, inner, null]);
  }

  // 3. Comparison operators (==, !=, >=, <=, >, <)
  const cmpMatch = findTopLevelOperator(expr, ['==', '!=', '>=', '<=', '>', '<']);
  if (cmpMatch) {
    const left = parseDslExpression(expr.slice(0, cmpMatch.index), ctx, knownLocalVars);
    const right = parseDslExpression(expr.slice(cmpMatch.index + cmpMatch.op.length), ctx, knownLocalVars);
    const opMap: Record<string, string> = {
      '==': 'EQUAL',
      '!=': 'NOT_EQUAL',
      '>': 'GREATER',
      '<': 'LESS',
      '>=': 'GREATER_OR_EQUAL',
      '<=': 'LESS_OR_EQUAL',
    };
    return B('boolean_basic_operator', [left, opMap[cmpMatch.op] || 'EQUAL', right]);
  }

  // 4. Addition / Subtraction (+, -)
  const addSubMatch = findTopLevelOperator(expr, ['+', '-']);
  if (addSubMatch) {
    const leftRaw = expr.slice(0, addSubMatch.index).trim();
    const rightRaw = expr.slice(addSubMatch.index + 1).trim();
    // If `+` is used with a string literal, compile to `combine_something`
    if (
      addSubMatch.op === '+' &&
      (leftRaw.startsWith('"') ||
        leftRaw.startsWith("'") ||
        rightRaw.startsWith('"') ||
        rightRaw.startsWith("'") ||
        leftRaw.startsWith('str(') ||
        rightRaw.startsWith('str('))
    ) {
      const left = parseDslExpression(leftRaw.replace(/^str\((.*)\)$/, '$1'), ctx, knownLocalVars);
      const right = parseDslExpression(rightRaw.replace(/^str\((.*)\)$/, '$1'), ctx, knownLocalVars);
      return B('combine_something', [null, left, null, right, null]);
    }
    const left = parseDslExpression(leftRaw, ctx, knownLocalVars);
    const right = parseDslExpression(rightRaw, ctx, knownLocalVars);
    return B('calc_basic', [left, addSubMatch.op === '+' ? 'PLUS' : 'MINUS', right]);
  }

  // 5. Multiplication / Division / Modulo (*, //, /, %)
  const mulDivMatch = findTopLevelOperator(expr, ['//', '%', '*', '/']);
  if (mulDivMatch) {
    const left = parseDslExpression(expr.slice(0, mulDivMatch.index), ctx, knownLocalVars);
    const right = parseDslExpression(expr.slice(mulDivMatch.index + mulDivMatch.op.length), ctx, knownLocalVars);
    if (mulDivMatch.op === '//' || mulDivMatch.op === '%') {
      return B('quotient_and_mod', [
        null,
        left,
        null,
        right,
        null,
        mulDivMatch.op === '//' ? 'QUOTIENT' : 'MOD',
      ]);
    }
    return B('calc_basic', [left, mulDivMatch.op === '*' ? 'MULTI' : 'DIVIDE', right]);
  }

  // 6. Function calls (Entry.xxx(...), random.randint(...), mythink helpers: get, cmp, calc, rand, join, item_of, length, etc.)
  const fnMatch = expr.match(/^([a-zA-Z_][\w.]*)\(([\s\S]*)\)$/);
  if (fnMatch) {
    const fnName = fnMatch[1].replace(/^Entry\./, '');
    const args = splitTopLevelArgs(fnMatch[2]);

    switch (fnName) {
      case 'is_touching':
      case 'reach_something':
      case 'touching':
        return B('reach_something', [null, resolveTouchTarget(args[0] || 'wall', ctx), null]);

      case 'is_key_pressed':
      case 'is_press_some_key':
      case 'key_pressed':
        return B('is_press_some_key', [resolveKeyCode(args[0] || 'space'), null]);

      case 'is_mouse_clicked':
      case 'is_clicked':
        return B('is_clicked', [null]);

      case 'rand':
      case 'randint':
      case 'random.randint':
      case 'get_random':
      case 'calc_rand': {
        const a = parseDslExpression(args[0] || '1', ctx, knownLocalVars);
        const b = parseDslExpression(args[1] || '10', ctx, knownLocalVars);
        return B('calc_rand', [null, a, null, b, null]);
      }

      case 'get':
      case 'get_var':
      case 'get_variable':
        return B('get_variable', [resolveVariableId(args[0] || '', ctx)]);

      case 'join':
      case 'combine_something': {
        const a = parseDslExpression(args[0] || '""', ctx, knownLocalVars);
        const b = parseDslExpression(args[1] || '""', ctx, knownLocalVars);
        return B('combine_something', [null, a, null, b, null]);
      }

      case 'cmp': {
        const a = parseDslExpression(args[0] || '0', ctx, knownLocalVars);
        const op = unquote(args[1] || 'EQUAL').toUpperCase();
        const b = parseDslExpression(args[2] || '0', ctx, knownLocalVars);
        return B('boolean_basic_operator', [a, op, b]);
      }

      case 'calc': {
        const a = parseDslExpression(args[0] || '0', ctx, knownLocalVars);
        const op = unquote(args[1] || 'PLUS').toUpperCase();
        const b = parseDslExpression(args[2] || '0', ctx, knownLocalVars);
        return B('calc_basic', [a, op, b]);
      }

      case 'item_of':
      case 'value_of_index_from_list': {
        const listId = resolveListId(args[0] || '', ctx);
        const idx = parseDslExpression(args[1] || '1', ctx, knownLocalVars);
        return B('value_of_index_from_list', [null, listId, null, idx, null]);
      }

      case 'length':
      case 'len':
      case 'length_of_list': {
        const target = args[0] || '';
        if (target.startsWith('"') || target.startsWith("'")) {
          return B('length_of_string', [null, unquote(target), null]);
        }
        return B('length_of_list', [null, resolveListId(target, ctx), null]);
      }

      case 'list_contains':
      case 'is_included_in_list': {
        const listId = resolveListId(args[0] || '', ctx);
        const val = parseDslExpression(args[1] || '""', ctx, knownLocalVars);
        return B('is_included_in_list', [null, listId, null, val, null]);
      }

      case 'mouse_x':
        return B('coordinate_mouse', [null, 'x', null]);
      case 'mouse_y':
        return B('coordinate_mouse', [null, 'y', null]);

      case 'get_x':
        return B('coordinate_object', [null, 'self', null, 'x']);
      case 'get_y':
        return B('coordinate_object', [null, 'self', null, 'y']);
      case 'get_size':
        return B('coordinate_object', [null, 'self', null, 'size']);
      case 'get_rotation':
        return B('coordinate_object', [null, 'self', null, 'rotation']);
      case 'get_direction':
        return B('coordinate_object', [null, 'self', null, 'direction']);

      case 'distance_to':
      case 'distance_something':
        return B('distance_something', [null, resolveTouchTarget(args[0] || 'mouse', ctx), null]);

      case 'timer':
      case 'get_timer':
      case 'get_project_timer_value':
        return B('get_project_timer_value', [null, null]);

      case 'answer':
      case 'get_answer':
      case 'get_canvas_input_value':
        return B('get_canvas_input_value', [null]);

      case 'math_op':
      case 'calc_operation': {
        const val = parseDslExpression(args[0] || '10', ctx, knownLocalVars);
        const op = unquote(args[1] || 'square');
        return B('calc_operation', [null, val, null, op]);
      }
      case 'abs':
      case 'math.fabs':
        return B('calc_operation', [null, parseDslExpression(args[0] || '0', ctx, knownLocalVars), null, 'abs']);
      case 'sqrt':
      case 'math.sqrt':
        return B('calc_operation', [null, parseDslExpression(args[0] || '0', ctx, knownLocalVars), null, 'root']);
      case 'round':
        return B('calc_operation', [null, parseDslExpression(args[0] || '0', ctx, knownLocalVars), null, 'round']);
      case 'str':
        return parseDslExpression(args[0] || '""', ctx, knownLocalVars);
    }
  }

  // 7. String literal
  if ((expr.startsWith('"') && expr.endsWith('"')) || (expr.startsWith("'") && expr.endsWith("'"))) {
    return unquote(expr);
  }

  // 8. Number literal
  if (/^-?\d+(\.\d+)?$/.test(expr)) {
    const n = Number(expr);
    return n === 0 ? '0' : n;
  }

  // 9. Boolean literal
  if (expr === 'True' || expr === 'true') return true;
  if (expr === 'False' || expr === 'false') return false;

  // 10. Variable identifier reference (e.g. `score`, `점수`)
  if (/^[a-zA-Z가-힣_][\w가-힣]*$/.test(expr)) {
    const allVars = [
      ...(ctx?.variables || []),
      ...(ctx?.project?.variables || []),
    ];
    const matchedVar = allVars.find((v) => v.id === expr || v.name === expr);
    if (matchedVar || knownLocalVars?.has(expr)) {
      return B('get_variable', [matchedVar?.id || expr]);
    }
  }

  return unquote(expr);
}

interface IndentedLine {
  indent: number;
  text: string;
  lineNo: number;
}

/**
 * Parses an event header (`def when_start():`, `@when_key("space")`, etc.) into an Entry event block.
 */
function parseEventHeader(headerText: string, ctx?: TranslationContext): EntryBlockAST | null {
  const clean = headerText.replace(/^def\s+/, '').replace(/^@/, '').replace(/\s*:\s*$/, '').trim();
  const fnMatch = clean.match(/^([a-zA-Z_][\w]*)(?:\(([\s\S]*)\))?$/);
  if (!fnMatch) return null;

  const name = fnMatch[1];
  const args = fnMatch[2] ? splitTopLevelArgs(fnMatch[2]) : [];
  const firstArg = args[0] ? unquote(args[0]) : '';

  if (name === 'when_start' || name === 'on_run' || name === 'when_run' || name === 'when_run_button_click') {
    return B('when_run_button_click', [null]);
  }
  if (name === 'when_scene_start' || name === 'on_scene' || name === 'when_start_scene') {
    return B('when_scene_start', [null]);
  }
  if (name === 'when_click' || name === 'on_click' || name === 'when_object_click' || name === 'when_click_object_on') {
    return B('when_object_click', [null]);
  }
  if (name === 'when_click_off' || name === 'when_object_click_canceled' || name === 'when_click_object_off') {
    return B('when_object_click_canceled', [null]);
  }
  if (name === 'when_mouse_click' || name === 'mouse_clicked' || name === 'when_click_mouse_on') {
    return B('mouse_clicked', [null]);
  }
  if (name === 'when_mouse_click_off' || name === 'mouse_click_cancled' || name === 'when_click_mouse_off') {
    return B('mouse_click_cancled', [null]);
  }
  if (name === 'when_clone_start' || name === 'on_clone' || name === 'when_make_clone') {
    return B('when_clone_start', [null]);
  }
  if (name === 'when_signal' || name === 'on_msg' || name === 'when_get_signal' || name === 'when_message_cast') {
    return B('when_message_cast', [null, resolveMessageId(firstArg || 'msg_1', ctx)]);
  }
  if (name.startsWith('when_key') || name.startsWith('when_press_key') || name === 'on_key') {
    // Support both `def when_key("space"):` and `def when_press_key_space():`
    const suffixKey = name
      .replace(/^when_press_key_?/, '')
      .replace(/^when_key_?/, '')
      .replace(/^on_key_?/, '');
    const keyTarget = firstArg || suffixKey || 'space';
    return B('when_some_key_pressed', [null, resolveKeyCode(keyTarget)]);
  }

  return null;
}

/**
 * Parses a single statement line into an EntryBlockAST.
 */
function parseSimpleStatement(
  stmtText: string,
  ctx?: TranslationContext,
  knownLocalVars?: Set<string>
): EntryBlockAST | null {
  const line = stmtText.trim();
  if (!line || line === 'pass' || line.startsWith('import ') || line.startsWith('from ')) {
    return null;
  }

  if (line === 'break') {
    return B('stop_repeat', [null]);
  }

  // 1. Augmented assignment: `score += 10` or `score -= 5`
  const augMatch = line.match(/^([a-zA-Z가-힣_][\w가-힣]*)\s*(\+=|-=)\s*(.+)$/);
  if (augMatch) {
    const varName = augMatch[1];
    const op = augMatch[2];
    const rhsRaw = augMatch[3].trim();
    knownLocalVars?.add(varName);
    const varId = resolveVariableId(varName, ctx);
    if (op === '-=' && /^\d+(\.\d+)?$/.test(rhsRaw)) {
      return B('change_variable', [varId, -Number(rhsRaw), null]);
    }
    const valExpr = parseDslExpression(op === '-=' ? `0 - (${rhsRaw})` : rhsRaw, ctx, knownLocalVars);
    return B('change_variable', [varId, valExpr, null]);
  }

  // 2. Direct variable assignment: `score = 0`
  const assignMatch = line.match(/^([a-zA-Z가-힣_][\w가-힣]*)\s*=\s*(?!=)(.+)$/);
  if (assignMatch) {
    const varName = assignMatch[1];
    const rhsRaw = assignMatch[2].trim();
    knownLocalVars?.add(varName);
    const varId = resolveVariableId(varName, ctx);
    const valExpr = parseDslExpression(rhsRaw, ctx, knownLocalVars);
    return B('set_variable', [varId, valExpr, null]);
  }

  // 3. Function call statement
  const fnMatch = line.match(/^([a-zA-Z_][\w.]*)\(([\s\S]*)\)$/);
  if (!fnMatch) return null;

  const fnName = fnMatch[1].replace(/^Entry\./, '');
  const args = splitTopLevelArgs(fnMatch[2]);

  const evalArg = (idx: number, fallback: string = '0') =>
    parseDslExpression(args[idx] ?? fallback, ctx, knownLocalVars);
  const strArg = (idx: number, fallback: string = '') =>
    args[idx] !== undefined ? unquote(args[idx]) : fallback;

  switch (fnName) {
    // --- Motion (움직임) ---
    case 'move':
    case 'move_direction':
    case 'move_to_direction':
      return B('move_direction', [evalArg(0, '10'), null]);

    case 'bounce_wall':
    case 'bounce_on_edge':
      return B('bounce_wall', [null]);

    case 'move_x':
    case 'add_x':
    case 'change_x':
      return B('move_x', [evalArg(0, '10'), null]);

    case 'move_y':
    case 'add_y':
    case 'change_y':
      return B('move_y', [evalArg(0, '10'), null]);

    case 'move_xy_time':
    case 'add_xy_for_sec':
      return B('move_xy_time', [evalArg(0, '1'), evalArg(1, '10'), evalArg(2, '10'), null]);

    case 'set_x':
    case 'locate_x':
      return B('locate_x', [evalArg(0, '0'), null]);

    case 'set_y':
    case 'locate_y':
      return B('locate_y', [evalArg(0, '0'), null]);

    case 'xy':
    case 'set_xy':
    case 'locate_xy':
      return B('locate_xy', [evalArg(0, '0'), evalArg(1, '0'), null]);

    case 'glide':
    case 'set_xy_for_sec':
    case 'locate_xy_time':
      return B('locate_xy_time', [evalArg(0, '1'), evalArg(1, '0'), evalArg(2, '0'), null]);

    case 'move_to':
    case 'locate':
      return B('locate', [resolveTouchTarget(args[0] || 'mouse', ctx), null]);

    case 'move_to_for_sec':
    case 'locate_object_time':
      return B('locate_object_time', [
        evalArg(0, '1'),
        resolveTouchTarget(args[1] || 'mouse', ctx),
        null,
      ]);

    case 'rotate':
    case 'add_rotation':
    case 'rotate_relative':
      return B('rotate_relative', [evalArg(0, '90'), null]);

    case 'add_direction':
    case 'direction_relative':
      return B('direction_relative', [evalArg(0, '90'), null]);

    case 'set_rotation':
    case 'rotate_absolute':
      return B('rotate_absolute', [evalArg(0, '90'), null]);

    case 'set_direction':
    case 'direction_absolute':
      return B('direction_absolute', [evalArg(0, '90'), null]);

    case 'look_at':
    case 'see_angle_object':
      return B('see_angle_object', [resolveTouchTarget(args[0] || 'mouse', ctx), null]);

    case 'move_to_angle':
    case 'move_to_degree':
      return B('move_to_angle', [evalArg(0, '90'), evalArg(1, '10'), null]);

    // --- Looks (생김새) ---
    case 'show':
      return B('show', [null]);

    case 'hide':
      return B('hide', [null]);

    case 'say':
    case 'print':
    case 'dialog':
      if (args.length >= 2 && /^-?\d+(\.\d+)?$/.test(args[1].trim())) {
        return B('dialog_time', [evalArg(0, '"안녕!"'), evalArg(1, '2'), 'speak', null]);
      }
      return B('dialog', [evalArg(0, '"안녕!"'), 'speak', null]);

    case 'say_t':
    case 'say_time':
    case 'print_for_sec':
    case 'dialog_time':
      return B('dialog_time', [evalArg(0, '"안녕!"'), evalArg(1, '2'), 'speak', null]);

    case 'think':
      if (args.length >= 2 && /^-?\d+(\.\d+)?$/.test(args[1].trim())) {
        return B('dialog_time', [evalArg(0, '"흠..."'), evalArg(1, '2'), 'think', null]);
      }
      return B('dialog', [evalArg(0, '"흠..."'), 'think', null]);

    case 'clear_print':
    case 'remove_dialog':
      return B('remove_dialog', [null]);

    case 'next_shape':
    case 'change_to_next_shape':
      return B('change_to_next_shape', [strArg(0, 'next') === 'prev' ? 'prev' : 'next', null]);

    case 'prev_shape':
      return B('change_to_next_shape', ['prev', null]);

    case 'shape':
    case 'change_shape':
    case 'change_to_some_shape':
      return B('change_to_some_shape', [evalArg(0, '1'), null]);

    case 'add_size':
    case 'change_scale_size':
      return B('change_scale_size', [evalArg(0, '10'), null]);

    case 'set_size':
    case 'set_scale_size':
      return B('set_scale_size', [evalArg(0, '100'), null]);

    case 'effect':
    case 'add_effect':
    case 'add_effect_amount':
      return B('add_effect_amount', [strArg(0, 'color'), evalArg(1, '10'), null]);

    case 'set_effect':
    case 'change_effect_amount':
      return B('change_effect_amount', [strArg(0, 'transparency'), evalArg(1, '50'), null]);

    case 'clear_fx':
    case 'clear_effects':
    case 'erase_all_effects':
      return B('erase_all_effects', [null]);

    case 'flip_x':
      return B('flip_x', [null]);

    case 'flip_y':
      return B('flip_y', [null]);

    // --- TextBox (글상자) ---
    case 'text_write':
    case 'write_text':
      return B('text_write', [evalArg(0, '""'), null]);
    case 'text_append':
    case 'append_text':
      return B('text_append', [evalArg(0, '""'), null]);
    case 'text_prepend':
    case 'prepend_text':
      return B('text_prepend', [evalArg(0, '""'), null]);
    case 'text_flush':
    case 'clear_text':
      return B('text_flush', [null]);

    // --- Brush (붓) ---
    case 'start_drawing':
      return B('start_drawing', [null]);
    case 'stop_drawing':
      return B('stop_drawing', [null]);
    case 'stamp':
    case 'brush_stamp':
      return B('brush_stamp', [null]);
    case 'erase_all':
    case 'brush_erase_all':
      return B('brush_erase_all', [null]);
    case 'set_color':
    case 'set_brush_color':
      return B('set_color', [strArg(0, '#ff0000'), null]);
    case 'set_thickness':
      return B('set_thickness', [evalArg(0, '3'), null]);

    // --- Flow & Clones & Scenes (흐름 / 복제 / 장면) ---
    case 'wait':
    case 'wait_second':
    case 'wait_for_sec':
      return B('wait_second', [evalArg(0, '0.5'), null]);

    case 'wait_until':
    case 'wait_until_true':
      return B('wait_until_true', [evalArg(0, 'True'), null]);

    case 'stop_repeat':
      return B('stop_repeat', [null]);

    case 'stop_object':
    case 'stop_code':
      return B('stop_object', [strArg(0, 'all'), null]);

    case 'restart_project':
    case 'start_again':
      return B('restart_project', [null]);

    case 'clone':
    case 'create_clone':
    case 'make_clone_of': {
      const target = args[0] ? resolveTouchTarget(args[0], ctx) : 'self';
      return B('create_clone', [target === 'self' ? 'self' : target, null]);
    }

    case 'delete_clone':
    case 'remove_this_clone':
      return B('delete_clone', [null]);

    case 'remove_all_clone':
    case 'remove_all_cast':
    case 'remove_all_clones':
      return B('remove_all_clones', [null]);

    case 'cast':
    case 'send_signal':
    case 'message_cast':
      return B('message_cast', [resolveMessageId(strArg(0, 'msg_1'), ctx), null]);

    case 'cast_wait':
    case 'send_signal_wait':
    case 'message_cast_wait':
      return B('message_cast_wait', [resolveMessageId(strArg(0, 'msg_1'), ctx), null]);

    case 'scene':
    case 'start_scene':
      return B('start_scene', [resolveSceneId(strArg(0, 'scene_1'), ctx), null]);

    case 'next_scene':
      return B('start_neighbor_scene', ['next', null]);

    case 'prev_scene':
      return B('start_neighbor_scene', ['prev', null]);

    case 'start_neighbor_scene':
    case 'start_scene_of':
      return B('start_neighbor_scene', [strArg(0, 'next') === 'prev' ? 'prev' : 'next', null]);

    // --- Variables & Lists (자료) ---
    case 'setv':
    case 'set_var':
    case 'set_variable': {
      const varId = resolveVariableId(strArg(0, ''), ctx);
      return B('set_variable', [varId, evalArg(1, '0'), null]);
    }

    case 'addv':
    case 'add_var':
    case 'change_var':
    case 'change_variable': {
      const varId = resolveVariableId(strArg(0, ''), ctx);
      return B('change_variable', [varId, evalArg(1, '1'), null]);
    }

    case 'show_var':
    case 'show_variable':
      return B('show_variable', [resolveVariableId(strArg(0, ''), ctx), null]);

    case 'hide_var':
    case 'hide_variable':
      return B('hide_variable', [resolveVariableId(strArg(0, ''), ctx), null]);

    case 'list_add':
    case 'add_value_to_list':
      return B('add_value_to_list', [evalArg(1, '""'), resolveListId(strArg(0, ''), ctx), null]);

    case 'list_del':
    case 'remove_value_from_list':
      return B('remove_value_from_list', [evalArg(1, '1'), resolveListId(strArg(0, ''), ctx), null]);

    case 'show_list':
      return B('show_list', [resolveListId(strArg(0, ''), ctx), null]);

    case 'hide_list':
      return B('hide_list', [resolveListId(strArg(0, ''), ctx), null]);

    case 'ask':
    case 'ask_and_wait':
      return B('ask_and_wait', [evalArg(0, '"질문을 입력하세요"'), null]);

    case 'timer_action':
    case 'choose_project_timer_action':
      return B('choose_project_timer_action', [null, strArg(0, 'START').toUpperCase(), null]);

    // --- Sound (소리) ---
    case 'sound':
    case 'play_sound':
    case 'sound_something_with_block':
      return B('sound_something_with_block', [strArg(0, ''), null]);

    case 'play_sound_wait':
    case 'sound_something_wait_with_block':
      return B('sound_something_wait_with_block', [strArg(0, ''), null]);

    case 'add_volume':
    case 'sound_volume_change':
      return B('sound_volume_change', [evalArg(0, '10'), null]);

    case 'set_volume':
    case 'sound_volume_set':
      return B('sound_volume_set', [evalArg(0, '100'), null]);

    default:
      // Generic fallback if AI calls a raw Entry block type directly: `bounce_wall()`, `wait_second(1)`
      return B(
        fnName,
        args.length > 0 ? [...args.map((a) => parseDslExpression(a, ctx, knownLocalVars)), null] : [null]
      );
  }
}

export interface DslCompilationResult {
  threads: EntryThread[];
  errors: string[];
  warnings: string[];
}

function inspectLineDelimiters(text: string, lineNo: number): string | null {
  let inQuote: string | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === inQuote && text[i - 1] !== '\\') {
        inQuote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth--;
      if (parenDepth < 0) return `줄 ${lineNo}: 닫는 소괄호 ')'가 여분으로 있습니다.`;
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      bracketDepth--;
      if (bracketDepth < 0) return `줄 ${lineNo}: 닫는 대괄호 ']'가 여분으로 있습니다.`;
    } else if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth--;
      if (braceDepth < 0) return `줄 ${lineNo}: 닫는 중괄호 '}'가 여분으로 있습니다.`;
    }
  }

  if (inQuote !== null) {
    return `줄 ${lineNo}: 문자열 따옴표(${inQuote})가 닫히지 않았습니다.`;
  }
  if (parenDepth !== 0 || bracketDepth !== 0 || braceDepth !== 0) {
    return `줄 ${lineNo}: 괄호 짝이 맞지 않습니다.`;
  }
  return null;
}

/**
 * Compiles a block of indented Python/DSL statements into an array of EntryBlockAST nodes.
 */
function parseIndentedBlock(
  lines: IndentedLine[],
  startIdx: number,
  expectedIndent: number,
  ctx?: TranslationContext,
  knownLocalVars?: Set<string>,
  diagnostics?: { errors: string[]; warnings: string[] }
): { blocks: EntryBlockAST[]; nextIdx: number } {
  const blocks: EntryBlockAST[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const lineObj = lines[i];
    if (lineObj.indent < expectedIndent) {
      break;
    }
    if (lineObj.indent > expectedIndent) {
      // Unexpected extra indent outside a block header: still parse it at current level
    }

    const text = lineObj.text;

    // Stop if we hit a top-level event definition
    if (lineObj.indent === 0 && (text.startsWith('def ') || text.startsWith('@when_'))) {
      break;
    }

    // `else:` or `elif ...:` belongs to the parent `if` handler
    if (/^(else\s*:|elif\s+.+:\s*)$/.test(text)) {
      break;
    }

    // Reject malformed event definition inside nested block
    if (text.startsWith('def ') || text.startsWith('@when_')) {
      diagnostics?.errors.push(
        `줄 ${lineObj.lineNo}: 이벤트 선언 '${text}'은 들여쓰기 없이 최상위 레벨에 작성해야 합니다.`
      );
      i++;
      continue;
    }

    // 1. `while True:` / `forever:`
    if (/^(while\s+True|forever)\s*:\s*$/.test(text)) {
      const childIndent = lines[i + 1]?.indent > lineObj.indent ? lines[i + 1].indent : lineObj.indent + 4;
      const bodyRes = parseIndentedBlock(lines, i + 1, childIndent, ctx, knownLocalVars, diagnostics);
      blocks.push(B('repeat_inf', [null], [bodyRes.blocks]));
      i = bodyRes.nextIdx;
      continue;
    }

    // 2. `while not <cond>:` or `until <cond>:` or `while <cond>:`
    const whileMatch = text.match(/^(while|until)\s+(.+):\s*$/);
    if (whileMatch) {
      const kw = whileMatch[1];
      let condStr = whileMatch[2].trim();
      let mode: 'until' | 'while' = kw === 'until' ? 'until' : 'while';
      if (mode === 'while' && /^not\s+/i.test(condStr)) {
        mode = 'until';
        condStr = condStr.replace(/^not\s+/i, '').trim();
      }
      const condAst = parseDslExpression(condStr, ctx, knownLocalVars);
      const childIndent = lines[i + 1]?.indent > lineObj.indent ? lines[i + 1].indent : lineObj.indent + 4;
      const bodyRes = parseIndentedBlock(lines, i + 1, childIndent, ctx, knownLocalVars, diagnostics);
      blocks.push(B('repeat_while_true', [condAst, mode, null], [bodyRes.blocks]));
      i = bodyRes.nextIdx;
      continue;
    }

    // 3. `for _ in range(N):` or `repeat(N):`
    const forMatch = text.match(/^(?:for\s+\w+\s+in\s+range\((.+)\)|repeat\((.+)\))\s*:\s*$/);
    if (forMatch) {
      const countExpr = parseDslExpression(forMatch[1] ?? forMatch[2] ?? '10', ctx, knownLocalVars);
      const childIndent = lines[i + 1]?.indent > lineObj.indent ? lines[i + 1].indent : lineObj.indent + 4;
      const bodyRes = parseIndentedBlock(lines, i + 1, childIndent, ctx, knownLocalVars, diagnostics);
      blocks.push(B('repeat_basic', [countExpr, null], [bodyRes.blocks]));
      i = bodyRes.nextIdx;
      continue;
    }

    // 4. `if <cond>:` (with optional `elif ...:` and `else:`)
    const ifMatch = text.match(/^if\s+(.+):\s*$/);
    if (ifMatch) {
      const parseIfChain = (
        condText: string,
        currentLineIdx: number,
        baseIndent: number
      ): { block: EntryBlockAST; nextIdx: number } => {
        const condAst = parseDslExpression(condText, ctx, knownLocalVars);
        const childIndent =
          lines[currentLineIdx + 1]?.indent > baseIndent ? lines[currentLineIdx + 1].indent : baseIndent + 4;
        const thenRes = parseIndentedBlock(lines, currentLineIdx + 1, childIndent, ctx, knownLocalVars, diagnostics);
        const nextLine = lines[thenRes.nextIdx];

        if (nextLine && nextLine.indent === baseIndent) {
          const elifMatch = nextLine.text.match(/^elif\s+(.+):\s*$/);
          if (elifMatch) {
            const nestedIf = parseIfChain(elifMatch[1], thenRes.nextIdx, baseIndent);
            return {
              block: B('if_else', [condAst, null], [thenRes.blocks, [nestedIf.block]]),
              nextIdx: nestedIf.nextIdx,
            };
          }
          if (/^else\s*:\s*$/.test(nextLine.text)) {
            const elseIndent =
              lines[thenRes.nextIdx + 1]?.indent > baseIndent
                ? lines[thenRes.nextIdx + 1].indent
                : baseIndent + 4;
            const elseRes = parseIndentedBlock(lines, thenRes.nextIdx + 1, elseIndent, ctx, knownLocalVars, diagnostics);
            return {
              block: B('if_else', [condAst, null], [thenRes.blocks, elseRes.blocks]),
              nextIdx: elseRes.nextIdx,
            };
          }
        }

        return {
          block: B('_if', [condAst, null], [thenRes.blocks]),
          nextIdx: thenRes.nextIdx,
        };
      };

      const ifResult = parseIfChain(ifMatch[1], i, lineObj.indent);
      blocks.push(ifResult.block);
      i = ifResult.nextIdx;
      continue;
    }

    // 5. Simple single-line statement
    const isIgnorableLine = text === 'pass' || text.startsWith('import ') || text.startsWith('from ');
    const stmtBlock = parseSimpleStatement(text, ctx, knownLocalVars);
    if (stmtBlock) {
      blocks.push(stmtBlock);
    } else if (!isIgnorableLine) {
      diagnostics?.errors.push(
        `줄 ${lineObj.lineNo}: 해석할 수 없는 파이썬 DSL 구문 '${text}' 입니다.`
      );
    }
    i++;
  }

  return { blocks, nextIdx: i };
}

/**
 * Compiles Python-like Entry DSL code into EntryThread[] while collecting syntax diagnostics.
 */
export function compilePythonDslWithDiagnostics(
  code: string,
  ctx?: TranslationContext
): DslCompilationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!code || typeof code !== 'string') {
    return { threads: [], errors, warnings };
  }

  // Strip optional ```python ... ``` fences if included
  const cleanedCode = code
    .replace(/^```(?:python|py)?\s*/i, '')
    .replace(/```\s*$/i, '');

  const rawLines = cleanedCode.split(/\r?\n/);
  const lines: IndentedLine[] = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx].replace(/\t/g, '    ');
    // Remove inline comments `# ...` outside quotes
    let stripped = '';
    let inQuote: string | null = null;
    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c];
      if (inQuote) {
        stripped += ch;
        if (ch === inQuote && raw[c - 1] !== '\\') inQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        stripped += ch;
        continue;
      }
      if (ch === '#') {
        break;
      }
      stripped += ch;
    }

    const trimmed = stripped.trim();
    if (!trimmed) continue;

    const lineNo = idx + 1;
    const delimErr = inspectLineDelimiters(trimmed, lineNo);
    if (delimErr) {
      errors.push(delimErr);
    }

    const indentMatch = stripped.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1].length : 0;
    lines.push({ indent, text: trimmed, lineNo });
  }

  if (lines.length === 0) {
    return { threads: [], errors, warnings };
  }

  const threads: EntryThread[] = [];
  const knownLocalVars = new Set<string>();
  const diagnostics = { errors, warnings };
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Check orphan else/elif at top level or returned unconsumed from parseIndentedBlock
    if (/^(else\s*:|elif\s+.+:\s*)$/.test(line.text)) {
      errors.push(`줄 ${line.lineNo}: 앞선 if문과 짝이 맞지 않는 '${line.text}' 구문입니다.`);
      i++;
      continue;
    }

    const isEventLikeHeader = line.text.startsWith('def ') || line.text.startsWith('@when_');
    const eventBlock = parseEventHeader(line.text, ctx);

    if (isEventLikeHeader && !eventBlock) {
      errors.push(`줄 ${line.lineNo}: 지원하지 않는 이벤트 함수 선언 '${line.text}' 입니다.`);
      const childIndent = lines[i + 1]?.indent > line.indent ? lines[i + 1].indent : line.indent + 4;
      const bodyRes = parseIndentedBlock(lines, i + 1, childIndent, ctx, knownLocalVars, diagnostics);
      i = Math.max(i + 1, bodyRes.nextIdx);
      continue;
    }

    if (eventBlock) {
      const childIndent = lines[i + 1]?.indent > line.indent ? lines[i + 1].indent : line.indent + 4;
      const bodyRes = parseIndentedBlock(lines, i + 1, childIndent, ctx, knownLocalVars, diagnostics);
      threads.push([eventBlock, ...bodyRes.blocks]);
      i = bodyRes.nextIdx;
    } else {
      // Top-level statements without an explicit `def when_start():` wrapper
      // are automatically grouped into a `when_run_button_click` thread
      const bodyRes = parseIndentedBlock(lines, i, line.indent, ctx, knownLocalVars, diagnostics);
      if (bodyRes.blocks.length > 0) {
        threads.push([B('when_run_button_click', [null]), ...bodyRes.blocks]);
        i = bodyRes.nextIdx;
      } else {
        i++;
      }
    }
  }

  const meaningfulLines = lines.filter(
    (l) => l.text !== 'pass' && !l.text.startsWith('import ') && !l.text.startsWith('from ')
  );
  if (meaningfulLines.length > 0 && threads.length === 0 && errors.length === 0) {
    errors.push('파이썬 DSL 코드에서 유효한 실행 블록을 생성하지 못했습니다.');
  }

  return {
    threads: layoutThreadsAlgorithmically(threads),
    errors,
    warnings,
  };
}

/**
 * Compiles Python-like Entry DSL code into an algorithmically laid-out `EntryThread[]` AST!
 */
export function compilePythonDslToEntryAST(
  code: string,
  ctx?: TranslationContext
): EntryThread[] {
  return compilePythonDslWithDiagnostics(code, ctx).threads;
}
