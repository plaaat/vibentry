/**
 * Bidirectional Sync Engine between EntryJS GUI and AI Agent
 */
import { useEntryStore } from '../store/useEntryStore';
import type {
  AIPatchAction,
  EntryFunction,
  EntryMessage,
  EntryPicture,
  EntryProject,
  EntryScene,
  EntryThread,
  EntryVariable,
  NewObjectSpec,
} from '../types/entry';
import {
  findOfficialSpriteByName,
  findOfficialSpriteById,
  loadOfficialSpriteCatalog,
  convertOfficialSpriteToPictures,
} from './entryOfficialCatalog';
import {
  compilePythonDslToEntryAST,
  layoutThreadsAlgorithmically,
  type TranslationContext,
} from './pythonToEntryTranslator';
import { validateAndNormalizeAST } from './astValidator';

export interface EntityPlacement {
  x?: number;
  y?: number;
  size?: number;
  scale?: number;
  direction?: number;
  rotation?: number;
  visible?: boolean;
  isBackground?: boolean;
}

export interface DecompileContext {
  variables?: Array<{ id?: string; name?: string }>;
  lists?: Array<{ id?: string; name?: string }>;
  messages?: Array<{ id?: string; name?: string }>;
  scenes?: Array<{ id?: string; name?: string }>;
  objects?: Array<{ id?: string; name?: string }>;
}

export interface DecompileOptions {
  maxThreads?: number;
  maxLines?: number;
  maxDepth?: number;
}

const KEY_CODE_TO_NAME: Record<string, string> = {
  '32': 'space',
  '13': 'enter',
  '27': 'esc',
  '8': 'backspace',
  '16': 'shift',
  '17': 'ctrl',
  '18': 'alt',
  '37': 'left',
  '38': 'up',
  '39': 'right',
  '40': 'down',
};

const TOUCH_TARGET_LABELS: Record<string, string> = {
  mouse: 'mouse',
  wall: 'wall',
  wall_up: 'wall_up',
  wall_down: 'wall_down',
  wall_right: 'wall_right',
  wall_left: 'wall_left',
};

function formatKeyNameForDsl(rawKey: unknown): string {
  const s = String(rawKey ?? '32').trim();
  if (KEY_CODE_TO_NAME[s]) return KEY_CODE_TO_NAME[s];
  if (/^\d+$/.test(s)) {
    const code = Number(s);
    if (code >= 65 && code <= 90) return String.fromCharCode(code).toLowerCase();
    if (code >= 48 && code <= 57) return String.fromCharCode(code);
  }
  return s || 'space';
}

function formatDslString(val: unknown): string {
  return JSON.stringify(String(val ?? ''));
}

/**
 * Reverse-compiles an EntryJS `EntryThread[]` (or JSON stringified script) into concise,
 * human/LLM-readable Python-DSL pseudocode, resolving variable/list/signal/scene/object IDs to names.
 */
export function decompileEntryScriptToDsl(
  script: unknown,
  context?: DecompileContext,
  options?: DecompileOptions
): string {
  const maxThreads = options?.maxThreads ?? 12;
  const maxLines = options?.maxLines ?? 100;
  const maxDepth = options?.maxDepth ?? 8;

  let parsed: unknown = script;
  if (typeof parsed === 'string') {
    const rawStr = parsed;
    if (!rawStr.trim()) return '';
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      return rawStr.slice(0, 300);
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return '';

  const varNameMap = new Map<string, string>();
  for (const v of context?.variables || []) {
    if (v?.id && v?.name) varNameMap.set(String(v.id), String(v.name));
  }
  const listNameMap = new Map<string, string>();
  for (const l of context?.lists || []) {
    if (l?.id && l?.name) listNameMap.set(String(l.id), String(l.name));
  }
  const msgNameMap = new Map<string, string>();
  for (const m of context?.messages || []) {
    if (m?.id && m?.name) msgNameMap.set(String(m.id), String(m.name));
  }
  const sceneNameMap = new Map<string, string>();
  for (const sc of context?.scenes || []) {
    if (sc?.id && sc?.name) sceneNameMap.set(String(sc.id), String(sc.name));
  }
  const objNameMap = new Map<string, string>();
  for (const o of context?.objects || []) {
    if (o?.id && o?.name) objNameMap.set(String(o.id), String(o.name));
  }

  const resolveName = (map: Map<string, string>, raw: unknown, fallback = ''): string => {
    const s = String(raw ?? fallback).trim();
    return map.get(s) || s;
  };

  const resolveTouch = (raw: unknown): string => {
    const s = String(raw ?? 'wall').trim();
    if (TOUCH_TARGET_LABELS[s]) return TOUCH_TARGET_LABELS[s];
    return objNameMap.get(s) || s;
  };

  const isSimpleIdent = (name: string): boolean => /^[a-zA-Z가-힣_][\w가-힣]*$/.test(name);

  const decompileExpr = (val: unknown, depth = 0): string => {
    if (val === null || val === undefined) return '""';
    if (typeof val === 'number') return String(val);
    if (typeof val === 'boolean') return val ? 'True' : 'False';
    if (typeof val === 'string') {
      if (/^-?\d+(\.\d+)?$/.test(val.trim())) return val.trim();
      return formatDslString(val);
    }
    if (typeof val !== 'object' || !('type' in val)) {
      return formatDslString(String(val));
    }
    if (depth > 8) return '...';

    const blk = val as { type: string; params?: unknown[] };
    const params = Array.isArray(blk.params) ? blk.params : [];

    switch (blk.type) {
      case 'number':
      case 'angle': {
        const raw = params[0];
        if (typeof raw === 'number') return String(raw);
        const s = String(raw ?? '0').trim();
        return /^-?\d+(\.\d+)?$/.test(s) ? s : formatDslString(s);
      }
      case 'text':
      case 'color':
        return formatDslString(params[0] ?? '');
      case 'True':
        return 'True';
      case 'False':
        return 'False';
      case 'get_variable': {
        const name = resolveName(varNameMap, params[0], 'var');
        return isSimpleIdent(name) ? name : `get(${formatDslString(name)})`;
      }
      case 'boolean_basic_operator': {
        const opMap: Record<string, string> = {
          EQUAL: '==',
          NOT_EQUAL: '!=',
          GREATER: '>',
          LESS: '<',
          GREATER_OR_EQUAL: '>=',
          LESS_OR_EQUAL: '<=',
        };
        const left = decompileExpr(params[0], depth + 1);
        const op = opMap[String(params[1] || 'EQUAL')] || '==';
        const right = decompileExpr(params[2], depth + 1);
        return `${left} ${op} ${right}`;
      }
      case 'boolean_and_or': {
        const left = decompileExpr(params[0], depth + 1);
        const op = String(params[1] || 'AND').toUpperCase() === 'OR' ? 'or' : 'and';
        const right = decompileExpr(params[2], depth + 1);
        return `(${left} ${op} ${right})`;
      }
      case 'boolean_not':
        return `not (${decompileExpr(params[1], depth + 1)})`;
      case 'calc_basic': {
        const opMap: Record<string, string> = {
          PLUS: '+',
          MINUS: '-',
          MULTI: '*',
          DIVIDE: '/',
        };
        const left = decompileExpr(params[0], depth + 1);
        const op = opMap[String(params[1] || 'PLUS')] || '+';
        const right = decompileExpr(params[2], depth + 1);
        return `(${left} ${op} ${right})`;
      }
      case 'quotient_and_mod': {
        const left = decompileExpr(params[1], depth + 1);
        const right = decompileExpr(params[3], depth + 1);
        const op = String(params[5] || 'MOD') === 'QUOTIENT' ? '//' : '%';
        return `(${left} ${op} ${right})`;
      }
      case 'calc_rand':
        return `rand(${decompileExpr(params[1], depth + 1)}, ${decompileExpr(params[3], depth + 1)})`;
      case 'combine_something':
        return `join(${decompileExpr(params[1], depth + 1)}, ${decompileExpr(params[3], depth + 1)})`;
      case 'reach_something':
        return `is_touching(${formatDslString(resolveTouch(params[1]))})`;
      case 'is_press_some_key':
        return `is_key_pressed(${formatDslString(formatKeyNameForDsl(params[0]))})`;
      case 'is_clicked':
        return 'is_mouse_clicked()';
      case 'get_canvas_input_value':
        return 'answer()';
      case 'get_project_timer_value':
        return 'timer()';
      case 'coordinate_mouse':
        return String(params[1] || 'x') === 'y' ? 'mouse_y()' : 'mouse_x()';
      case 'coordinate_object': {
        const prop = String(params[3] || 'x');
        return `get_${prop}()`;
      }
      case 'distance_something':
        return `distance_to(${formatDslString(resolveTouch(params[1]))})`;
      case 'value_of_index_from_list':
        return `item_of(${formatDslString(resolveName(listNameMap, params[1], 'list'))}, ${decompileExpr(params[3], depth + 1)})`;
      case 'length_of_list':
        return `length(${formatDslString(resolveName(listNameMap, params[1], 'list'))})`;
      case 'is_included_in_list':
        return `list_contains(${formatDslString(resolveName(listNameMap, params[1], 'list'))}, ${decompileExpr(params[3], depth + 1)})`;
      default: {
        const nonNull = params
          .filter((p) => p !== null && p !== undefined)
          .map((p) => decompileExpr(p, depth + 1));
        return `${blk.type}(${nonNull.join(', ')})`;
      }
    }
  };

  const formatEventHeader = (blk: { type?: string; params?: unknown[] }): string | null => {
    const params = Array.isArray(blk.params) ? blk.params : [];
    switch (blk.type) {
      case 'when_run_button_click':
        return 'def when_start():';
      case 'when_scene_start':
        return 'def when_scene_start():';
      case 'when_object_click':
        return 'def when_click():';
      case 'when_object_click_canceled':
        return 'def when_click_off():';
      case 'mouse_clicked':
        return 'def when_mouse_click():';
      case 'mouse_click_cancled':
        return 'def when_mouse_click_off():';
      case 'when_some_key_pressed':
        return `def when_key(${formatDslString(formatKeyNameForDsl(params[1] ?? params[0]))}):`;
      case 'when_clone_start':
        return 'def when_clone_start():';
      case 'when_message_cast':
        return `def when_signal(${formatDslString(resolveName(msgNameMap, params[1] ?? params[0], 'signal'))}):`;
      default:
        return null;
    }
  };

  const lines: string[] = [];
  const pushLine = (line: string) => {
    lines.push(line);
  };

  const decompileStatements = (blocks: unknown[], indentLevel: number, depth: number) => {
    if (!Array.isArray(blocks) || blocks.length === 0) {
      pushLine(`${'    '.repeat(indentLevel)}pass`);
      return;
    }
    if (depth >= maxDepth) {
      pushLine(`${'    '.repeat(indentLevel)}# ... (중첩 블록 생략)`);
      return;
    }
    const pad = '    '.repeat(indentLevel);

    for (const rawBlk of blocks) {
      if (lines.length >= maxLines) return;
      if (!rawBlk || typeof rawBlk !== 'object') continue;
      const blk = rawBlk as { type?: string; params?: unknown[]; statements?: unknown[][] };
      const type = blk.type || 'unknown';
      const params = Array.isArray(blk.params) ? blk.params : [];
      const stmts = Array.isArray(blk.statements) ? blk.statements : [];

      if (type === 'repeat_inf') {
        pushLine(`${pad}while True:`);
        decompileStatements(stmts[0] || [], indentLevel + 1, depth + 1);
      } else if (type === 'repeat_basic') {
        pushLine(`${pad}for i in range(${decompileExpr(params[0])}):`);
        decompileStatements(stmts[0] || [], indentLevel + 1, depth + 1);
      } else if (type === 'repeat_while_true') {
        const mode = String(params[1] || 'while') === 'until' ? 'until' : 'while';
        pushLine(`${pad}${mode} ${decompileExpr(params[0])}:`);
        decompileStatements(stmts[0] || [], indentLevel + 1, depth + 1);
      } else if (type === '_if') {
        pushLine(`${pad}if ${decompileExpr(params[0])}:`);
        decompileStatements(stmts[0] || [], indentLevel + 1, depth + 1);
      } else if (type === 'if_else') {
        pushLine(`${pad}if ${decompileExpr(params[0])}:`);
        decompileStatements(stmts[0] || [], indentLevel + 1, depth + 1);
        pushLine(`${pad}else:`);
        decompileStatements(stmts[1] || [], indentLevel + 1, depth + 1);
      } else {
        switch (type) {
          case 'move_direction':
            pushLine(`${pad}move(${decompileExpr(params[0])})`);
            break;
          case 'bounce_wall':
            pushLine(`${pad}bounce_wall()`);
            break;
          case 'move_x':
            pushLine(`${pad}move_x(${decompileExpr(params[0])})`);
            break;
          case 'move_y':
            pushLine(`${pad}move_y(${decompileExpr(params[0])})`);
            break;
          case 'locate_xy':
            pushLine(`${pad}xy(${decompileExpr(params[0])}, ${decompileExpr(params[1])})`);
            break;
          case 'locate_x':
            pushLine(`${pad}set_x(${decompileExpr(params[0])})`);
            break;
          case 'locate_y':
            pushLine(`${pad}set_y(${decompileExpr(params[0])})`);
            break;
          case 'locate_xy_time':
            pushLine(`${pad}glide(${decompileExpr(params[0])}, ${decompileExpr(params[1])}, ${decompileExpr(params[2])})`);
            break;
          case 'rotate_relative':
            pushLine(`${pad}rotate(${decompileExpr(params[0])})`);
            break;
          case 'direction_relative':
            pushLine(`${pad}add_direction(${decompileExpr(params[0])})`);
            break;
          case 'rotate_absolute':
            pushLine(`${pad}set_rotation(${decompileExpr(params[0])})`);
            break;
          case 'direction_absolute':
            pushLine(`${pad}set_direction(${decompileExpr(params[0])})`);
            break;
          case 'see_angle_object':
            pushLine(`${pad}look_at(${formatDslString(resolveTouch(params[0]))})`);
            break;
          case 'show':
          case 'hide':
          case 'remove_dialog':
          case 'erase_all_effects':
          case 'flip_x':
          case 'flip_y':
          case 'start_drawing':
          case 'stop_drawing':
          case 'delete_clone':
            pushLine(`${pad}${type}()`);
            break;
          case 'brush_stamp':
            pushLine(`${pad}stamp()`);
            break;
          case 'brush_erase_all':
            pushLine(`${pad}erase_all()`);
            break;
          case 'set_color':
            pushLine(`${pad}set_color(${decompileExpr(params[0])})`);
            break;
          case 'set_thickness':
            pushLine(`${pad}set_thickness(${decompileExpr(params[0])})`);
            break;
          case 'dialog': {
            const fn = String(params[1] || 'speak') === 'think' ? 'think' : 'say';
            pushLine(`${pad}${fn}(${decompileExpr(params[0])})`);
            break;
          }
          case 'dialog_time':
            pushLine(`${pad}say_t(${decompileExpr(params[0])}, ${decompileExpr(params[1])})`);
            break;
          case 'change_to_next_shape':
            pushLine(`${pad}${String(params[0] || 'next') === 'prev' ? 'prev_shape()' : 'next_shape()'}`);
            break;
          case 'change_to_some_shape':
            pushLine(`${pad}shape(${decompileExpr(params[0])})`);
            break;
          case 'set_scale_size':
            pushLine(`${pad}set_size(${decompileExpr(params[0])})`);
            break;
          case 'change_scale_size':
            pushLine(`${pad}add_size(${decompileExpr(params[0])})`);
            break;
          case 'text_write':
          case 'text_append':
          case 'text_prepend':
            pushLine(`${pad}${type}(${decompileExpr(params[0])})`);
            break;
          case 'text_flush':
            pushLine(`${pad}text_flush()`);
            break;
          case 'wait_second':
            pushLine(`${pad}wait(${decompileExpr(params[0])})`);
            break;
          case 'wait_until_true':
            pushLine(`${pad}wait_until(${decompileExpr(params[0])})`);
            break;
          case 'stop_repeat':
            pushLine(`${pad}break`);
            break;
          case 'stop_object':
            pushLine(`${pad}stop_object(${formatDslString(params[0] ?? 'all')})`);
            break;
          case 'create_clone':
            pushLine(`${pad}clone(${formatDslString(resolveTouch(params[0] ?? 'self'))})`);
            break;
          case 'message_cast':
            pushLine(`${pad}cast(${formatDslString(resolveName(msgNameMap, params[0]))})`);
            break;
          case 'message_cast_wait':
            pushLine(`${pad}cast_wait(${formatDslString(resolveName(msgNameMap, params[0]))})`);
            break;
          case 'start_scene':
            pushLine(`${pad}start_scene(${formatDslString(resolveName(sceneNameMap, params[0]))})`);
            break;
          case 'start_neighbor_scene':
            pushLine(`${pad}${String(params[0] || 'next') === 'prev' ? 'prev_scene()' : 'next_scene()'}`);
            break;
          case 'set_variable': {
            const vName = resolveName(varNameMap, params[0], 'var');
            const valStr = decompileExpr(params[1]);
            pushLine(isSimpleIdent(vName) ? `${pad}${vName} = ${valStr}` : `${pad}setv(${formatDslString(vName)}, ${valStr})`);
            break;
          }
          case 'change_variable': {
            const vName = resolveName(varNameMap, params[0], 'var');
            const valStr = decompileExpr(params[1]);
            pushLine(isSimpleIdent(vName) ? `${pad}${vName} += ${valStr}` : `${pad}addv(${formatDslString(vName)}, ${valStr})`);
            break;
          }
          case 'show_variable':
            pushLine(`${pad}show_var(${formatDslString(resolveName(varNameMap, params[0]))})`);
            break;
          case 'hide_variable':
            pushLine(`${pad}hide_var(${formatDslString(resolveName(varNameMap, params[0]))})`);
            break;
          case 'add_value_to_list':
            pushLine(`${pad}list_add(${formatDslString(resolveName(listNameMap, params[1]))}, ${decompileExpr(params[0])})`);
            break;
          case 'remove_value_from_list':
            pushLine(`${pad}list_del(${formatDslString(resolveName(listNameMap, params[1]))}, ${decompileExpr(params[0])})`);
            break;
          case 'show_list':
            pushLine(`${pad}show_list(${formatDslString(resolveName(listNameMap, params[0]))})`);
            break;
          case 'hide_list':
            pushLine(`${pad}hide_list(${formatDslString(resolveName(listNameMap, params[0]))})`);
            break;
          case 'ask_and_wait':
            pushLine(`${pad}ask(${decompileExpr(params[0])})`);
            break;
          default: {
            const args = params
              .filter((p) => p !== null && p !== undefined)
              .map((p) => decompileExpr(p));
            pushLine(`${pad}${type}(${args.join(', ')})`);
          }
        }
      }
    }
  };

  const validThreads = parsed.filter((t) => Array.isArray(t) && t.length > 0);
  const threadsToProcess = validThreads.slice(0, maxThreads);

  for (let tIdx = 0; tIdx < threadsToProcess.length; tIdx++) {
    if (lines.length >= maxLines) break;
    const thread = threadsToProcess[tIdx] as Array<{ type?: string; params?: unknown[]; statements?: unknown[][] }>;
    if (tIdx > 0) pushLine('');

    const header = formatEventHeader(thread[0]);
    if (header) {
      pushLine(header);
      decompileStatements(thread.slice(1), 1, 0);
    } else {
      pushLine('# [이벤트 블록 없음 - 실행되지 않음]');
      decompileStatements(thread, 0, 0);
    }
  }

  if (lines.length >= maxLines) {
    lines.length = Math.max(1, maxLines - 1);
    lines.push('# ... (이하 생략)');
  } else if (validThreads.length > maxThreads) {
    lines.push(`# ... (총 ${validThreads.length}개 스레드 중 ${maxThreads}개만 표시)`);
  }

  return lines.join('\n');
}

class SyncEngine {
  private static instance: SyncEngine;
  private isHooked = false;
  private syncDebounceTimer: any = null;
  private isInternalUpdating = false;
  private internalUpdateDepth = 0;
  private sceneAliasMap = new Map<string, string>();
  private isProjectInitializedClean = false;
  private hookedCodeMirrors = new WeakSet<object>();

  public markInitializationComplete(): void {
    this.isProjectInitializedClean = true;
  }

  private markDirtyIfInitialized(): void {
    if (this.isProjectInitializedClean) {
      useEntryStore.getState().markProjectDirty();
    }
  }

  private attachPythonEditorDirtyListener(entry: any): void {
    const cm = entry?.playground?.vimBoard?.codeMirror;
    if (!cm || typeof cm.on !== 'function' || this.hookedCodeMirrors.has(cm)) {
      return;
    }
    this.hookedCodeMirrors.add(cm);
    cm.on('change', (_instance: any, change: { origin?: string }) => {
      if (
        !this.isInternalUpdating &&
        this.isProjectInitializedClean &&
        entry.isTextMode &&
        change?.origin !== 'setValue'
      ) {
        useEntryStore.getState().markProjectDirty();
      }
    });
  }

  private beginInternalUpdate(): void {
    this.internalUpdateDepth++;
    this.isInternalUpdating = this.internalUpdateDepth > 0;
  }

  private endInternalUpdate(): void {
    this.internalUpdateDepth = Math.max(0, this.internalUpdateDepth - 1);
    this.isInternalUpdating = this.internalUpdateDepth > 0;
  }

  public static getInstance(): SyncEngine {
    if (!SyncEngine.instance) {
      SyncEngine.instance = new SyncEngine();
    }
    return SyncEngine.instance;
  }

  /**
   * Hook EntryJS events and error listeners
   */
  public initListeners(): void {
    if (this.isHooked || typeof window === 'undefined') return;
    this.isHooked = true;
    (window as any).__vibentrySyncEngine = this;
    (window as any).__viventrySyncEngine = this;
    (window as any).__vibentryStore = useEntryStore;

    // Pre-warm official sprites catalog in background
    loadOfficialSpriteCatalog().catch(() => {});

    // 1. Error interceptor
    window.addEventListener('error', (event) => {
      const msg = event.message || 'Unknown window error';
      // Only capture Entry-related or script errors
      if (
        msg.includes('Entry') ||
        msg.includes('block') ||
        event.filename?.includes('entry') ||
        event.filename?.includes('vibentry') ||
        event.filename?.includes('viventry')
      ) {
        useEntryStore.getState().addConsoleError({
          message: msg,
          source: `${event.filename}:${event.lineno}`,
        });
      }
    });

    window.addEventListener('unhandledrejection', (event) => {
      useEntryStore.getState().addConsoleError({
        message: `Unhandled Promise: ${event.reason?.message || event.reason}`,
      });
    });

    // 2. Poll for window.Entry ready to hook Entry-specific events
    this.attachEntryEvents();
  }

  public attachEntryEvents(): void {
    const checkEntry = setInterval(() => {
      const entry = (window as any).Entry;
      if (entry && entry.container && entry.stage) {
        clearInterval(checkEntry);
        this.bindEvents(entry);
      }
    }, 100);
  }

  private bindEvents(entry: any): void {
    // Workspace code changed
    if (entry.codeChangedEvent) {
      entry.codeChangedEvent.attach(this, () => {
        if (!this.isInternalUpdating) {
          this.scheduleSyncFromGUI();
        }
      });
    }

    // Workspace save/change
    entry.addEventListener('saveWorkspace', () => {
      if (!this.isInternalUpdating) {
        this.scheduleSyncFromGUI();
      }
    });

    entry.addEventListener('workspaceChange', () => {
      if (!this.isInternalUpdating) {
        this.scheduleSyncFromGUI();
      }
    });

    entry.addEventListener('workspaceChangeMode', () => {
      this.attachPythonEditorDirtyListener(entry);
    });
    this.attachPythonEditorDirtyListener(entry);

    // Track real manual edits done through Entry.do(...) commands without selection/playback noise
    if (entry.commander?.doEvent?.attach) {
      const cmdTypes = entry.STATIC?.COMMAND_TYPES || {};
      const nonMutatingCommandIds = new Set<number>(
        [
          cmdTypes.selectObject,
          cmdTypes.sceneSelect,
          cmdTypes.scrollBoard,
          cmdTypes.selectBlockMenu,
          cmdTypes.objectEditButtonClick,
          cmdTypes.toggleRun,
          cmdTypes.toggleStop,
          cmdTypes.containerSelectObject,
          cmdTypes.playgroundChangeViewMode,
          cmdTypes.dismissModal,
          cmdTypes.variableContainerSelectFilter,
          cmdTypes.setVariableEditable,
          cmdTypes.setListEditable,
          cmdTypes.setMessageEditable,
          cmdTypes.playgroundClickAddPicture,
          cmdTypes.playgroundClickAddSound,
          cmdTypes.playgroundClickAddPictureCancel,
          cmdTypes.playgroundClickAddSoundCancel,
          cmdTypes.playgroundClickAddExpansionBlock,
          cmdTypes.playgroundClickAddAIUtilizeBlock,
          cmdTypes.containerClickAddObject,
          cmdTypes.sceneAddButtonClick,
        ].filter((id): id is number => typeof id === 'number')
      );

      entry.commander.doEvent.attach(this, (commandType?: number) => {
        if (this.isInternalUpdating || !this.isProjectInitializedClean) {
          return;
        }
        if (typeof commandType === 'number' && nonMutatingCommandIds.has(commandType)) {
          return;
        }
        this.markDirtyIfInitialized();
      });
    }

    // Object selection
    entry.addEventListener('selectObject', (object: any) => {
      if (object && object.id) {
        useEntryStore.getState().setSelectedObjectId(object.id);
      }
    });

    // Scene selection
    if (entry.addEventListener) {
      entry.addEventListener('selectScene', (scene: any) => {
        if (scene && scene.id) {
          useEntryStore.getState().setSelectedSceneId(scene.id);
        }
      });
    }

    // Run / Stop state tracking
    entry.addEventListener('run', () => {
      useEntryStore.getState().setIsRunning(true);
    });

    entry.addEventListener('stop', () => {
      useEntryStore.getState().setIsRunning(false);
    });

    // Object addition / sprite manager hooks
    entry.addEventListener('openSpriteManager', () => {
      useEntryStore.getState().setObjectLibraryOpen(true);
    });
    entry.addEventListener('openPictureManager', () => {
      useEntryStore.getState().setObjectLibraryOpen(true);
    });

    // Hook Entry.toast if available to capture runtime warnings
    if (entry.toast && entry.toast.alert) {
      const originalToastAlert = entry.toast.alert.bind(entry.toast);
      entry.toast.alert = (title: string, message: string) => {
        useEntryStore.getState().addConsoleError({
          message: `[Entry Alert] ${title}: ${message}`,
        });
        return originalToastAlert(title, message);
      };
    }
  }

  /**
   * Schedule debounced extraction from GUI to Zustand store
   */
  public scheduleSyncFromGUI(delayMs = 250): void {
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
    }
    this.syncDebounceTimer = setTimeout(() => {
      this.syncFromEntry();
    }, delayMs);
  }

  /**
   * Safely extract serialized variables, lists, messages, and functions from Entry.variableContainer
   */
  private extractVariableContainerData(entry: any): {
    variables: EntryVariable[];
    lists: any[];
    messages: EntryMessage[];
    functions: EntryFunction[];
  } {
    const vc = entry?.variableContainer;
    if (!vc) {
      return { variables: [], lists: [], messages: [], functions: [] };
    }

    const serializeVarLike = (v: any, defaultType: 'variable' | 'list' = 'variable') => {
      if (v && typeof v.toJSON === 'function') {
        try {
          return v.toJSON();
        } catch {
          // fallback below
        }
      }
      return {
        id: String(v?.id ?? v?.id_ ?? v?.getId?.() ?? ''),
        name: String(v?.name ?? v?.name_ ?? v?.getName?.() ?? ''),
        value: v?.value ?? v?.value_ ?? v?.getValue?.() ?? 0,
        variableType: v?.variableType ?? v?.type ?? v?.getType?.() ?? defaultType,
        visible: v?.visible ?? v?.visible_ ?? v?.isVisible?.() ?? true,
        x: v?.x ?? v?.x_ ?? v?.getX?.() ?? 100,
        y: v?.y ?? v?.y_ ?? v?.getY?.() ?? -100,
        ...(defaultType === 'list' || v?.array || v?.array_
          ? { array: v?.array ?? v?.array_ ?? v?.getArray?.() ?? [] }
          : {}),
      };
    };

    let variables: EntryVariable[] = [];
    if (typeof vc.getVariableJSON === 'function') {
      try {
        const exportedVars = vc.getVariableJSON();
        if (Array.isArray(exportedVars)) {
          variables = exportedVars;
        }
      } catch {
        variables = Array.isArray(vc.variables_)
          ? vc.variables_.map((v: any) => serializeVarLike(v, 'variable'))
          : [];
      }
    } else if (Array.isArray(vc.variables_)) {
      variables = vc.variables_.map((v: any) => serializeVarLike(v, 'variable'));
    }

    const lists: any[] = Array.isArray(vc.lists_)
      ? vc.lists_.map((l: any) => serializeVarLike(l, 'list'))
      : [];

    let messages: EntryMessage[] = [];
    if (typeof vc.getMessageJSON === 'function') {
      try {
        const exportedMsgs = vc.getMessageJSON();
        if (Array.isArray(exportedMsgs)) {
          messages = exportedMsgs;
        }
      } catch {
        messages = Array.isArray(vc.messages_)
          ? vc.messages_.map((m: any) => ({
              id: String(m?.id ?? ''),
              name: String(m?.name ?? ''),
            }))
          : [];
      }
    } else if (Array.isArray(vc.messages_)) {
      messages = vc.messages_.map((m: any) => ({
        id: String(m?.id ?? ''),
        name: String(m?.name ?? ''),
      }));
    }

    let functions: EntryFunction[] = [];
    if (typeof vc.getFunctionJSON === 'function') {
      try {
        const exportedFns = vc.getFunctionJSON();
        if (Array.isArray(exportedFns)) {
          functions = exportedFns;
        }
      } catch {
        functions = [];
      }
    }

    return { variables, lists, messages, functions };
  }

  /**
   * GUI -> AI: Extract latest AST, scenes, and objects from EntryJS
   */
  public syncFromEntry(): EntryProject | null {
    const entry = (window as any).Entry;
    if (!entry) return null;

    try {
      const store = useEntryStore.getState();

      // EntryJS's exportProject() returns `false` when container.objects_ is empty.
      // Synthesize a valid empty EntryProject and clear stale objects/selection in Zustand.
      if (
        entry.container &&
        Array.isArray(entry.container.objects_) &&
        entry.container.objects_.length === 0
      ) {
        const scenes = this.getScenes();
        const currentSceneId = this.getCurrentSceneId();
        const prevProject = store.currentProject;
        const { variables, lists, messages, functions } = this.extractVariableContainerData(entry);
        const projectId =
          (prevProject as any)?.id || prevProject?._id || 'empty_project';

        const emptyProject: EntryProject = {
          _id: prevProject?._id || projectId,
          name: prevProject?.name || '새 프로젝트',
          scenes,
          objects: [],
          variables,
          messages,
          functions,
          speed: typeof entry.FPS === 'number' && entry.FPS > 0 ? entry.FPS : 60,
        };
        (emptyProject as any).id = projectId;
        (emptyProject as any).lists = lists;

        store.setCurrentProject(emptyProject);
        store.setScenes(scenes);
        store.setSelectedSceneId(currentSceneId);
        store.setObjects([]);
        if (store.selectedObjectId !== null) {
          store.setSelectedObjectId(null);
        }

        return emptyProject;
      }

      if (!entry.exportProject) return null;
      const projectData = entry.exportProject();
      if (projectData && projectData.objects) {
        store.setCurrentProject(projectData as EntryProject);

        // Sync scenes and selectedSceneId
        const scenes = this.getScenes();
        store.setScenes(scenes);
        const currentSceneId = this.getCurrentSceneId();
        store.setSelectedSceneId(currentSceneId);

        // Sync objects
        if (Array.isArray(projectData.objects)) {
          store.setObjects(projectData.objects);
          if (
            store.selectedObjectId &&
            !projectData.objects.some((o: any) => o.id === store.selectedObjectId)
          ) {
            store.setSelectedObjectId(
              entry.playground?.object?.id || projectData.objects[0]?.id || null
            );
          }
        }

        return projectData as EntryProject;
      }
    } catch (err: any) {
      console.warn('Failed to export Entry project:', err);
    }
    return null;
  }

  /**
   * Backward compatibility alias for syncFromEntry
   */
  public syncFromGUI(): EntryProject | null {
    return this.syncFromEntry();
  }

  /**
   * Get current scenes list from Entry.scene or project
   */
  public getScenes(): EntryScene[] {
    const entry = (window as any).Entry;
    if (entry?.scene?.scenes_ && Array.isArray(entry.scene.scenes_)) {
      return entry.scene.scenes_.map((s: any) => ({
        id: String(s.id),
        name: String(s.name || `장면 ${s.id}`),
      }));
    }
    const currentProj = useEntryStore.getState().currentProject;
    if (currentProj?.scenes && Array.isArray(currentProj.scenes)) {
      return currentProj.scenes;
    }
    return useEntryStore.getState().scenes || [];
  }

  /**
   * Get currently active scene ID
   */
  public getCurrentSceneId(): string | null {
    const entry = (window as any).Entry;
    if (entry?.scene?.selectedScene?.id) {
      return String(entry.scene.selectedScene.id);
    }
    return useEntryStore.getState().selectedSceneId;
  }

  /**
   * Resolve a scene reference (ID, Name, Alias, or 1-based ordinal like 'scene_2' / '장면 2' / '2단계')
   * to the live EntryJS scene object in `Entry.scene.scenes_`.
   */
  public resolveSceneObject(sceneIdOrName?: string | null): any | null {
    const entry = (window as any).Entry;
    const scenes: any[] = entry?.scene?.scenes_;
    if (!Array.isArray(scenes) || scenes.length === 0) return null;
    if (!sceneIdOrName || !String(sceneIdOrName).trim()) return null;

    const query = String(sceneIdOrName).trim();
    const mappedId = this.sceneAliasMap.get(query);

    // 1. Direct ID, Alias ID, or exact Name match
    const direct = scenes.find(
      (s: any) =>
        s.id === query ||
        (mappedId && s.id === mappedId) ||
        s.name === query ||
        String(s.name).trim() === query
    );
    if (direct) return direct;

    // 2. Ordinal pattern match (e.g. "scene_1", "scene1", "장면 2", "2단계", "스테이지 3")
    const numMatch = query.match(/(?:^scene[_-\s]*|^장면\s*|^스테이지\s*|^stage[_-\s]*|^)(\d+)(?:단계|장면)?$/i);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      if (idx >= 0 && idx < scenes.length) {
        return scenes[idx];
      }
    }

    return null;
  }

  /**
   * Add a new Scene (장면) to EntryJS (idempotent & preserves existing Scene 1 when AI lists all scenes)
   */
  public addScene(
    name?: string,
    id?: string,
    options?: { isFirstInBatch?: boolean; batchSize?: number; preserveSelection?: boolean }
  ): EntryScene | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene) {
      console.warn('[SyncEngine] Entry.scene is not available.');
      return null;
    }

    this.beginInternalUpdate();
    try {
      const currentScenes: any[] = entry.scene.scenes_ || [];
      const previousSelectedScene = entry.scene.selectedScene;
      const trimmedName = name?.trim();

      // 1. Check if scene with same ID or Name already exists
      const existing = currentScenes.find(
        (s: any) => (id && s.id === id) || (trimmedName && s.name === trimmedName)
      );
      if (existing) {
        const prevName = existing.name;
        if (trimmedName && existing.name !== trimmedName) {
          existing.name = trimmedName;
          if (existing.view?.nameField) {
            existing.view.nameField.value = trimmedName;
          }
          if (typeof entry.scene.updateView === 'function') {
            entry.scene.updateView();
          }
        }
        if (id) this.sceneAliasMap.set(id, existing.id);
        if (trimmedName) this.sceneAliasMap.set(trimmedName, existing.id);
        if (prevName) this.sceneAliasMap.set(String(prevName), existing.id);
        if (existing === currentScenes[0] || options?.isFirstInBatch) {
          this.sceneAliasMap.set('scene_1', existing.id);
          this.sceneAliasMap.set('장면 1', existing.id);
        }
        if (this.internalUpdateDepth <= 1) {
          this.syncFromEntry();
        }
        if (trimmedName && prevName !== trimmedName) {
          this.markDirtyIfInitialized();
        }
        return { id: existing.id, name: existing.name };
      }

      // 2. If AI includes Scene 1 in a multi-scene batch (e.g. [{id:'scene_1', name:'시작'}, {id:'scene_2', name:'게임'}, {id:'scene_3', name:'결과'}])
      // and the project currently has only 1 scene (default '장면 1', empty project, or scene_1/7dwq), reuse the initial scene as Scene 1 so indices don't shift!
      const isScene1Alias =
        options?.isFirstInBatch &&
        (options?.batchSize ?? 0) >= 2 &&
        currentScenes.length === 1 &&
        (currentScenes[0].name === '장면 1' ||
          (entry.container?.objects_?.length ?? 0) === 0 ||
          id === 'scene_1' ||
          id === '7dwq');

      if (isScene1Alias) {
        const firstScene = currentScenes[0];
        const prevName = firstScene.name;
        if (trimmedName) {
          firstScene.name = trimmedName;
          if (firstScene.view?.nameField) {
            firstScene.view.nameField.value = trimmedName;
          }
        }
        if (id) this.sceneAliasMap.set(id, firstScene.id);
        if (trimmedName) this.sceneAliasMap.set(trimmedName, firstScene.id);
        if (prevName) this.sceneAliasMap.set(String(prevName), firstScene.id);
        this.sceneAliasMap.set('scene_1', firstScene.id);
        this.sceneAliasMap.set('장면 1', firstScene.id);
        if (typeof entry.scene.updateView === 'function') {
          entry.scene.updateView();
        }
        if (this.internalUpdateDepth <= 1) {
          this.syncFromEntry();
        }
        if (trimmedName && prevName !== trimmedName) {
          this.markDirtyIfInitialized();
        }
        return { id: firstScene.id, name: firstScene.name };
      }

      const sceneId =
        id ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const sceneName = trimmedName || `장면 ${currentScenes.length + 1}`;

      const sceneData = {
        id: sceneId,
        name: sceneName,
      };

      let newScene: any = null;
      if (typeof entry.scene.addScene === 'function') {
        newScene = entry.scene.addScene(sceneData);
      } else if (typeof entry.do === 'function') {
        entry.do('sceneAdd', sceneId);
        newScene = (entry.scene.scenes_ || []).find((s: any) => s.id === sceneId);
      }

      if (newScene && trimmedName) {
        newScene.name = sceneName;
        if (newScene.view?.nameField) {
          newScene.view.nameField.value = sceneName;
        }
      }

      const resolvedSceneId = newScene?.id || sceneId;
      if (id && resolvedSceneId) {
        this.sceneAliasMap.set(id, resolvedSceneId);
      }
      if (sceneName && resolvedSceneId) {
        this.sceneAliasMap.set(sceneName, resolvedSceneId);
      }

      // If preserveSelection is requested, restore the previously selected scene instead of leaving focus on the newly added scene
      if (
        options?.preserveSelection &&
        previousSelectedScene &&
        typeof entry.scene.selectScene === 'function'
      ) {
        entry.scene.selectScene(previousSelectedScene);
      }

      if (typeof entry.scene.updateView === 'function') {
        entry.scene.updateView();
      }

      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return { id: resolvedSceneId, name: sceneName };
    } catch (err) {
      console.error('[SyncEngine] Failed to add scene:', err);
      return null;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Select a scene by its ID or Name
   */
  public selectScene(sceneIdOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene || !Array.isArray(entry.scene.scenes_)) {
      return false;
    }

    this.beginInternalUpdate();
    try {
      const scene = this.resolveSceneObject(sceneIdOrName);
      if (!scene) {
        console.warn(`[SyncEngine] Scene '${sceneIdOrName}' not found.`);
        return false;
      }

      if (typeof entry.scene.selectScene === 'function') {
        entry.scene.selectScene(scene);
      }

      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to select scene:', err);
      return false;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Remove a scene by its ID or Name (requires at least 2 scenes)
   */
  public removeScene(sceneIdOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene || !Array.isArray(entry.scene.scenes_)) {
      return false;
    }

    this.beginInternalUpdate();
    try {
      if (entry.scene.scenes_.length <= 1) {
        console.warn('[SyncEngine] Cannot remove the only remaining scene.');
        return false;
      }

      const mappedId = this.sceneAliasMap.get(sceneIdOrName);
      const scene = entry.scene.scenes_.find(
        (s: any) =>
          s.id === sceneIdOrName ||
          (mappedId && s.id === mappedId) ||
          s.name === sceneIdOrName
      );
      if (!scene) {
        console.warn(`[SyncEngine] Scene '${sceneIdOrName}' not found to remove.`);
        return false;
      }

      if (typeof entry.scene.removeScene === 'function') {
        entry.scene.removeScene(scene);
      }

      for (const [aliasKey, targetId] of this.sceneAliasMap.entries()) {
        if (targetId === scene.id) {
          this.sceneAliasMap.delete(aliasKey);
        }
      }

      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to remove scene:', err);
      return false;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Remove an object/sprite from EntryJS workspace
   */
  public removeObject(idOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) return false;

    this.beginInternalUpdate();
    try {
      const allObjects = entry.container.objects_ || entry.container.getAllObjects?.() || [];
      const target = allObjects.find((o: any) => o.id === idOrName || o.name === idOrName);

      if (!target) {
        console.warn(`[SyncEngine] Object '${idOrName}' not found to remove.`);
        return false;
      }

      const targetId = target.id;

      if (entry.Utils && typeof entry.Utils.forceStopSounds === 'function') {
        entry.Utils.forceStopSounds();
      }

      if (typeof entry.container.removeObject === 'function') {
        entry.container.removeObject(targetId);
      }

      const store = useEntryStore.getState();
      if (store.selectedObjectId === targetId) {
        const remaining = (entry.container.objects_ || []).map((o: any) => o.id);
        store.setSelectedObjectId(remaining[0] || null);
      }

      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to remove object:', err);
      return false;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Replace an existing object's costume pictures with official Entry sprite pictures
   */
  public async replaceObjectSprite(
    objectIdOrName: string,
    officialSpriteId: string
  ): Promise<boolean> {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) return false;

    this.beginInternalUpdate();
    try {
      const allObjects = entry.container.objects_ || entry.container.getAllObjects?.() || [];
      const object = allObjects.find(
        (o: any) => o.id === objectIdOrName || o.name === objectIdOrName
      );
      if (!object) {
        console.warn(`[SyncEngine] Object '${objectIdOrName}' not found for replaceObjectSprite.`);
        return false;
      }

      let official = findOfficialSpriteById(officialSpriteId);
      if (!official) {
        const sprites = await loadOfficialSpriteCatalog();
        official = sprites.find((s) => s.id === officialSpriteId) || null;
      }

      if (!official) {
        console.warn(`[SyncEngine] Official sprite '${officialSpriteId}' not found.`);
        return false;
      }

      const pictures = convertOfficialSpriteToPictures(official, object.id);
      if (!pictures || pictures.length === 0) {
        return false;
      }

      // Update object pictures
      if (typeof object.setPictures === 'function') {
        object.setPictures(pictures);
      } else {
        object.pictures = pictures;
        if (object.entity) {
          object.entity.pictures = pictures;
        }
      }

      if (object.sprite) {
        object.sprite.pictures = pictures;
      }
      object.selectedPictureId = pictures[0]?.id;

      if (typeof object.setPicture === 'function') {
        object.setPicture(pictures[0]?.id || 0);
      }

      // Pre-register picture resources with GEHelper if available
      try {
        const geHelper = (window as any)._GEHelper?.GEHelper;
        const currentSceneId = entry.scene?.selectedScene?.id || object.scene || '7dwq';
        if (geHelper?.resManager?.reqResource) {
          for (const pic of pictures) {
            (pic as any).objectId = object.id;
            geHelper.resManager.reqResource(null, currentSceneId, pic);
          }
        }
      } catch {
        // ignore
      }

      // Update stage & playground
      if (entry.stage && typeof entry.stage.update === 'function') {
        entry.stage.update();
      }
      if (entry.stage && typeof entry.stage.updateObject === 'function') {
        entry.stage.updateObject(object);
      }

      if (entry.playground && typeof entry.playground.updatePictures === 'function') {
        entry.playground.updatePictures();
      }

      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to replace object sprite:', err);
      return false;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Find an EntryObject by ID or Name, optionally scoped to a specific scene (ID, Name, or Alias)
   */
  public findEntryObject(idOrName: string, sceneHint?: string): any | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.container || !idOrName) return null;

    const all: any[] =
      entry.container.objects_ ||
      entry.container.getAllObjects?.() ||
      entry.container.getCurrentObjects?.() ||
      [];

    // 1. If sceneHint is specified, prioritize matching object within that target scene
    if (sceneHint) {
      const targetScene = this.resolveSceneObject(sceneHint);
      if (targetScene) {
        const scopedMatch = all.find(
          (o: any) =>
            o.scene?.id === targetScene.id && (o.id === idOrName || o.name === idOrName)
        );
        if (scopedMatch) return scopedMatch;
      }
    }

    // 2. Exact object ID match across all scenes
    const byId = entry.container.getObject?.(idOrName) || all.find((o: any) => o.id === idOrName);
    if (byId) return byId;

    // 3. Name match in currently active scene
    const currentSceneId = entry.scene?.selectedScene?.id;
    if (currentSceneId) {
      const inCurrentScene = all.find(
        (o: any) => o.scene?.id === currentSceneId && o.name === idOrName
      );
      if (inCurrentScene) return inCurrentScene;
    }

    // 4. Fallback to name match across all objects
    return all.find((o: any) => o.name === idOrName) || null;
  }

  /**
   * Extract initial stage placement/transform values from a Python-DSL snippet or compiled script AST
   * (only reads top-level initialization statements before loops/waits inside when_start/when_scene_start).
   */
  public extractInitialPlacementFromCodeOrScript(
    code?: string,
    script?: EntryThread[]
  ): EntityPlacement {
    const fromScript: EntityPlacement = {};

    if (Array.isArray(script) && script.length > 0) {
      const startThread = script.find(
        (t) =>
          Array.isArray(t) &&
          t.length > 1 &&
          (t[0]?.type === 'when_run_button_click' || t[0]?.type === 'when_scene_start')
      );
      if (startThread) {
        for (let i = 1; i < startThread.length; i++) {
          const blk = startThread[i];
          if (!blk || !blk.type) continue;
          if (
            blk.type === 'repeat_inf' ||
            blk.type === 'repeat_basic' ||
            blk.type === 'repeat_while_true' ||
            blk.type === 'wait_second' ||
            blk.type === 'wait_until_true'
          ) {
            break;
          }
          const params = Array.isArray(blk.params) ? blk.params : [];
          if (blk.type === 'locate_xy') {
            const nx = typeof params[0] === 'number' || typeof params[0] === 'string' ? Number(params[0]) : NaN;
            const ny = typeof params[1] === 'number' || typeof params[1] === 'string' ? Number(params[1]) : NaN;
            if (Number.isFinite(nx) && fromScript.x === undefined) fromScript.x = nx;
            if (Number.isFinite(ny) && fromScript.y === undefined) fromScript.y = ny;
          } else if (blk.type === 'locate_x') {
            const nx = typeof params[0] === 'number' || typeof params[0] === 'string' ? Number(params[0]) : NaN;
            if (Number.isFinite(nx) && fromScript.x === undefined) fromScript.x = nx;
          } else if (blk.type === 'locate_y') {
            const ny = typeof params[0] === 'number' || typeof params[0] === 'string' ? Number(params[0]) : NaN;
            if (Number.isFinite(ny) && fromScript.y === undefined) fromScript.y = ny;
          } else if (blk.type === 'set_scale_size') {
            const ns = typeof params[0] === 'number' || typeof params[0] === 'string' ? Number(params[0]) : NaN;
            if (Number.isFinite(ns) && ns > 0 && fromScript.size === undefined) fromScript.size = ns;
          } else if (blk.type === 'show' && fromScript.visible === undefined) {
            fromScript.visible = true;
          } else if (blk.type === 'hide' && fromScript.visible === undefined) {
            fromScript.visible = false;
          }
        }
      }
    }

    const fromCode: EntityPlacement = {};
    if (code && code.trim()) {
      const lines = code.split(/\r?\n/);
      let inStartFn = false;
      let baseIndent = -1;

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indentMatch = rawLine.match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1].length : 0;

        if (/^def\s+(when_start|when_scene_start)\s*\(/.test(trimmed)) {
          inStartFn = true;
          baseIndent = indent;
          continue;
        }

        if (inStartFn) {
          if (indent <= baseIndent || /^def\s+/.test(trimmed)) {
            break;
          }
          if (
            trimmed.startsWith('while ') ||
            trimmed.startsWith('for ') ||
            trimmed.startsWith('until ') ||
            trimmed.startsWith('wait(') ||
            trimmed.startsWith('wait_until(')
          ) {
            break;
          }

          const xyMatch = trimmed.match(/^xy\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/);
          if (xyMatch) {
            fromCode.x = Number(xyMatch[1]);
            fromCode.y = Number(xyMatch[2]);
            continue;
          }

          const setXMatch = trimmed.match(/^set_x\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
          if (setXMatch) {
            fromCode.x = Number(setXMatch[1]);
            continue;
          }

          const setYMatch = trimmed.match(/^set_y\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
          if (setYMatch) {
            fromCode.y = Number(setYMatch[1]);
            continue;
          }

          const setSizeMatch = trimmed.match(/^(?:set_size|set_scale_size)\(\s*(\d+(?:\.\d+)?)\s*\)/);
          if (setSizeMatch) {
            fromCode.size = Number(setSizeMatch[1]);
            continue;
          }

          const dirMatch = trimmed.match(/^set_direction\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
          if (dirMatch) {
            fromCode.direction = Number(dirMatch[1]);
            continue;
          }

          const rotMatch = trimmed.match(/^set_rotation\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
          if (rotMatch) {
            fromCode.rotation = Number(rotMatch[1]);
            continue;
          }

          if (/^show\(\s*\)/.test(trimmed)) {
            fromCode.visible = true;
            continue;
          }

          if (/^hide\(\s*\)/.test(trimmed)) {
            fromCode.visible = false;
            continue;
          }
        }
      }
    }

    return { ...fromScript, ...fromCode };
  }

  /**
   * Immediately apply initial stage transform (`x`, `y`, `size`/`scale`, `direction`, `rotation`, `visible`)
   * to an EntryObject's entity in editor mode so it renders in the intended layout before pressing Run.
   */
  public applyEntityPlacement(object: any, placement: EntityPlacement): void {
    const entry = (window as any).Entry;
    const entity = object?.entity;
    if (!object || !entity) return;

    const isBg =
      Boolean(placement.isBackground) ||
      object.lock === true ||
      object.sprite?.category?.main === 'background';

    if (!isBg) {
      if (typeof placement.x === 'number' && Number.isFinite(placement.x)) {
        entity.setX?.(Math.max(-230, Math.min(230, placement.x)));
      }
      if (typeof placement.y === 'number' && Number.isFinite(placement.y)) {
        entity.setY?.(Math.max(-125, Math.min(125, placement.y)));
      }

      if (typeof placement.size === 'number' && Number.isFinite(placement.size) && placement.size > 0) {
        const clampedSize = Math.max(10, Math.min(250, placement.size));
        if (object.objectType === 'textBox') {
          const ratio = Math.max(0.4, Math.min(2.5, clampedSize / 100));
          entity.setScaleX?.(ratio);
          entity.setScaleY?.(ratio);
        } else {
          const curSize = entity.getSize?.();
          if (typeof entity.setSize === 'function' && typeof curSize === 'number' && curSize > 0) {
            entity.setSize(clampedSize);
          } else {
            const avgDim = Math.max(1, ((entity.getWidth?.() || 100) + (entity.getHeight?.() || 100)) / 2);
            const resolvedScale = clampedSize / avgDim;
            entity.setScaleX?.(resolvedScale);
            entity.setScaleY?.(resolvedScale);
          }
        }
      } else if (typeof placement.scale === 'number' && Number.isFinite(placement.scale) && placement.scale > 0) {
        if (placement.scale > 5 && object.objectType !== 'textBox') {
          const clampedSize = Math.max(10, Math.min(250, placement.scale));
          const curSize = entity.getSize?.();
          if (typeof entity.setSize === 'function' && typeof curSize === 'number' && curSize > 0) {
            entity.setSize(clampedSize);
          } else {
            const avgDim = Math.max(1, ((entity.getWidth?.() || 100) + (entity.getHeight?.() || 100)) / 2);
            const resolvedScale = clampedSize / avgDim;
            entity.setScaleX?.(resolvedScale);
            entity.setScaleY?.(resolvedScale);
          }
        } else {
          entity.setScaleX?.(placement.scale);
          entity.setScaleY?.(placement.scale);
        }
      }

      if (typeof placement.direction === 'number' && Number.isFinite(placement.direction)) {
        entity.setDirection?.(placement.direction, true);
      }
      if (typeof placement.rotation === 'number' && Number.isFinite(placement.rotation)) {
        entity.setRotation?.(placement.rotation);
      }
      if (typeof placement.visible === 'boolean') {
        entity.setVisible?.(placement.visible);
      }

      if (typeof entity.getScaleX === 'function') {
        entity.scaleOriginX = entity.getScaleX();
      } else if (typeof entity.scaleX === 'number') {
        entity.scaleOriginX = entity.scaleX;
      }
      if (typeof entity.getScaleY === 'function') {
        entity.scaleOriginY = entity.getScaleY();
      } else if (typeof entity.scaleY === 'number') {
        entity.scaleOriginY = entity.scaleY;
      }
    }

    object.updateCoordinateView?.();
    entry?.stage?.updateObject?.();
    if (entry) {
      entry.requestUpdate = true;
    }
  }

  /**
   * Build live TranslationContext augmented with pending newObjects so cross-object references compile cleanly.
   */
  private preparePatchCompilation(
    entry: any,
    newObjects?: NewObjectSpec[]
  ): { ctx: TranslationContext; preparedNewObjects?: NewObjectSpec[] } {
    const preparedNewObjects: NewObjectSpec[] | undefined = Array.isArray(newObjects)
      ? newObjects.map((obj) => ({
          ...obj,
          id:
            obj.id ||
            (entry?.generateHash
              ? entry.generateHash()
              : Math.random().toString(36).substring(2, 6)),
        }))
      : undefined;

    const baseCtx = this.getTranslationContext();
    const existingObjIds = new Set((baseCtx.objects || []).map((o) => o.id));
    const extraObjEntries = (preparedNewObjects || [])
      .filter((o) => o.id && !existingObjIds.has(o.id))
      .map((o) => ({ id: String(o.id), name: String(o.name || '') }));

    return {
      ctx: {
        ...baseCtx,
        objects: [...(baseCtx.objects || []), ...extraObjEntries],
      },
      preparedNewObjects,
    };
  }

  /**
   * Restore initialSceneId (or fallback to Scene 1), select a visible non-background object in that scene,
   * inject its workspace blocks, and refresh the stage.
   */
  private finalizeWorkspaceSelection(entry: any, preferredSceneId?: string | null): void {
    const scenesList: any[] = entry?.scene?.scenes_ || [];
    const targetScene =
      (preferredSceneId ? scenesList.find((s: any) => s.id === preferredSceneId) : null) ||
      scenesList[0] ||
      null;

    if (
      targetScene &&
      entry?.scene?.selectedScene?.id !== targetScene.id &&
      typeof entry?.scene?.selectScene === 'function'
    ) {
      entry.scene.selectScene(targetScene);
    }

    const allObjs: any[] = entry?.container?.objects_ || entry?.container?.getAllObjects?.() || [];
    const activeSceneId = targetScene?.id || entry?.scene?.selectedScene?.id;
    const sceneObjs = activeSceneId
      ? allObjs.filter((o: any) => (o.scene?.id || o.scene) === activeSceneId)
      : allObjs;

    const isObjVisible = (o: any): boolean => {
      if (typeof o?.entity?.getVisible === 'function') return o.entity.getVisible() !== false;
      return o?.entity?.visible !== false;
    };
    const isObjBackground = (o: any): boolean =>
      Boolean(o?.lock) || o?.sprite?.category?.main === 'background';

    const preferredObj =
      sceneObjs.find((o: any) => isObjVisible(o) && !isObjBackground(o)) ||
      sceneObjs.find((o: any) => !isObjBackground(o)) ||
      sceneObjs[0] ||
      null;

    if (preferredObj) {
      entry?.container?.selectObject?.(preferredObj.id, false);
      useEntryStore.getState().setSelectedObjectId(preferredObj.id);
      if (
        entry?.playground &&
        entry.playground.object !== null &&
        typeof entry.playground.injectCode === 'function'
      ) {
        entry.playground.injectCode();
      }
    } else if (sceneObjs.length === 0) {
      useEntryStore.getState().setSelectedObjectId(null);
    }

    entry?.stage?.updateObject?.();
  }

  /**
   * AI -> GUI: Partial Script Patch
   * Efficiently replaces only the given object's script AST
   */
  public applyPartialScriptPatch(
    objectId: string,
    newScript: EntryThread[],
    _summary?: string,
    extra?: {
      sceneId?: string;
      x?: number;
      y?: number;
      size?: number;
      scale?: number;
      direction?: number;
      rotation?: number;
      visible?: boolean;
      code?: string;
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      messages?: Array<{ id: string; name: string }>;
      newObjects?: NewObjectSpec[];
    }
  ): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    this.beginInternalUpdate();
    try {
      const initialSceneId = this.getCurrentSceneId();

      // Was it running? If running, temporarily pause or re-run
      const wasRunning = entry.engine && !entry.engine.isState('stop');
      if (wasRunning) {
        entry.engine.toggleStop();
      }

      // Register any required variables or messages before injecting script
      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      // Create any requested newObjects first so their IDs exist if referenced
      let addedCount = 0;
      if (extra?.newObjects && Array.isArray(extra.newObjects)) {
        for (const objSpec of extra.newObjects) {
          const addRes = this.addObject(objSpec);
          if (addRes.success) addedCount++;
        }
      }

      const object = this.findEntryObject(objectId, extra?.sceneId);

      if (!object) {
        // If newObjects were created and target objectId wasn't found, succeed if newObjects succeeded
        if (addedCount > 0) {
          this.finalizeWorkspaceSelection(entry, initialSceneId);
          if (entry.creationChangedEvent) entry.creationChangedEvent.notify();
          if (entry.codeChangedEvent) entry.codeChangedEvent.notify();
          this.syncFromEntry();
          this.markDirtyIfInitialized();
          return { success: true };
        }
        return {
          success: false,
          error: `오브젝트 '${objectId}'를 찾을 수 없습니다.`,
        };
      }

      // Normalize script AST before injecting to ensure block params compatibility
      const sanitizedScript = normalizeScriptAST(newScript);

      // Create new Entry.Code instance with new AST
      object.script = new entry.Code(sanitizedScript, object);

      // Sync initial entity placement/size/visibility from explicit patch fields or when_start block
      const extractedPlacement = this.extractInitialPlacementFromCodeOrScript(extra?.code, sanitizedScript);
      const mergedPlacement: EntityPlacement = {
        x: extra?.x ?? extractedPlacement.x,
        y: extra?.y ?? extractedPlacement.y,
        size: extra?.size ?? extractedPlacement.size,
        scale: extra?.scale ?? extractedPlacement.scale,
        direction: extra?.direction ?? extractedPlacement.direction,
        rotation: extra?.rotation ?? extractedPlacement.rotation,
        visible: extra?.visible ?? extractedPlacement.visible,
      };
      if (Object.values(mergedPlacement).some((v) => v !== undefined)) {
        this.applyEntityPlacement(object, mergedPlacement);
      }

      // Refresh workspace board
      if (entry.playground) {
        if (entry.playground.object === object) {
          entry.playground.injectCode();
        } else {
          if (object.scene && entry.scene?.selectedScene?.id !== object.scene.id) {
            entry.scene.selectScene(object.scene);
          }
          entry.container.selectObject(object.id, true);
        }
      }

      // Notify Entry events
      if (entry.codeChangedEvent) {
        entry.codeChangedEvent.notify();
      }
      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }

      // If it was running, re-start
      if (wasRunning && entry.engine) {
        entry.engine.toggleRun();
      }

      // Sync state back to store
      this.syncFromEntry();
      this.markDirtyIfInitialized();
      return { success: true };
    } catch (err: any) {
      const msg = `Partial patch error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg, objectId });
      return { success: false, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * AI -> GUI: Multi Script Patch
   * Efficiently replaces multiple objects' script ASTs in a single atomic pass
   */
  public applyMultiScriptPatch(
    patches: Array<{
      objectId: string;
      sceneId?: string;
      scene?: string;
      x?: number;
      y?: number;
      size?: number;
      scale?: number;
      direction?: number;
      rotation?: number;
      visible?: boolean;
      code?: string;
      targetScript: EntryThread[];
      summary?: string;
    }>,
    _summary?: string,
    extra?: {
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      lists?: Array<{ id?: string; name: string; items?: any[] }>;
      messages?: Array<{ id: string; name: string }>;
      newObjects?: NewObjectSpec[];
      precompiled?: boolean;
      messageId?: string;
      skipSnapshot?: boolean;
    }
  ): { success: boolean; appliedCount: number; error?: string; snapshotId?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, appliedCount: 0, error: 'Entry engine is not ready.' };
    }

    let snapshotId: string | undefined;
    if (this.internalUpdateDepth === 0 && !extra?.skipSnapshot) {
      snapshotId =
        this.capturePrePatchSnapshot(_summary || '다중 블록 패치 적용', extra?.messageId) || undefined;
    }

    this.beginInternalUpdate();
    try {
      const initialSceneId = this.getCurrentSceneId();

      // Was it running? If running, temporarily pause or re-run
      const wasRunning = entry.engine && !entry.engine.isState('stop');
      if (wasRunning) {
        entry.engine.toggleStop();
      }

      // Register any required variables, lists, or messages before injecting/compiling scripts
      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.lists && Array.isArray(extra.lists)) {
        for (const l of extra.lists) {
          this.addList(l.name, l.items || [], l.id);
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      // Compile newObjects[].code with live post-registration context unless already compiled by applyAIPatch
      let objectsToAdd = extra?.newObjects;
      if (!extra?.precompiled && Array.isArray(extra?.newObjects) && extra.newObjects.length > 0) {
        const { ctx, preparedNewObjects } = this.preparePatchCompilation(entry, extra.newObjects);
        objectsToAdd = preparedNewObjects?.map((obj) => ({
          ...obj,
          script:
            obj.code && obj.code.trim()
              ? compilePythonDslToEntryAST(obj.code, ctx)
              : obj.script,
        }));
      }

      // Create any requested newObjects first so their IDs exist if referenced
      let addedCount = 0;
      const errors: string[] = [];
      if (objectsToAdd && Array.isArray(objectsToAdd)) {
        for (const objSpec of objectsToAdd) {
          const addRes = this.addObject(
            objSpec,
            objSpec.code && objSpec.code.trim() ? { precompiled: true } : undefined
          );
          if (addRes.success) {
            addedCount++;
          } else {
            errors.push(addRes.error || '오브젝트 추가 실패');
          }
        }
      }

      let appliedCount = 0;
      let activeObjectUpdated = false;
      let firstAppliedObject: any = null;
      const currentSelected = entry.playground?.object;
      const liveCtx = !extra?.precompiled ? this.getTranslationContext() : null;

      for (const p of patches) {
        const object = this.findEntryObject(p.objectId, p.sceneId || p.scene);
        if (!object) {
          console.warn(`[SyncEngine] Object '${p.objectId}' not found for multi-patch.`);
          continue;
        }

        const resolvedTargetScript =
          liveCtx && p.code && p.code.trim()
            ? compilePythonDslToEntryAST(p.code, liveCtx)
            : p.targetScript;

        const sanitizedScript = normalizeScriptAST(resolvedTargetScript);
        object.script = new entry.Code(sanitizedScript, object);

        const extractedPlacement = this.extractInitialPlacementFromCodeOrScript(p.code, sanitizedScript);
        const mergedPlacement: EntityPlacement = {
          x: p.x ?? extractedPlacement.x,
          y: p.y ?? extractedPlacement.y,
          size: p.size ?? extractedPlacement.size,
          scale: p.scale ?? extractedPlacement.scale,
          direction: p.direction ?? extractedPlacement.direction,
          rotation: p.rotation ?? extractedPlacement.rotation,
          visible: p.visible ?? extractedPlacement.visible,
        };
        if (Object.values(mergedPlacement).some((v) => v !== undefined)) {
          this.applyEntityPlacement(object, mergedPlacement);
        }

        if (!firstAppliedObject) {
          firstAppliedObject = object;
        }
        appliedCount++;

        if (currentSelected && object.id === currentSelected.id) {
          activeObjectUpdated = true;
        }
      }

      // Refresh workspace board
      if (activeObjectUpdated && entry.playground) {
        if (entry.playground.object !== null && typeof entry.playground.injectCode === 'function') {
          entry.playground.injectCode();
        }
      } else if (firstAppliedObject && entry.playground) {
        if (firstAppliedObject.scene && entry.scene?.selectedScene?.id !== firstAppliedObject.scene.id) {
          entry.scene.selectScene(firstAppliedObject.scene);
        }
        entry.container.selectObject(firstAppliedObject.id, true);
      } else if (addedCount > 0) {
        this.finalizeWorkspaceSelection(entry, initialSceneId);
      }

      // Notify Entry events
      if (entry.codeChangedEvent) {
        entry.codeChangedEvent.notify();
      }
      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }

      // If it was running, re-start
      if (wasRunning && entry.engine) {
        entry.engine.toggleRun();
      }

      // Sync state back to store
      this.syncFromEntry();
      const totalApplied = appliedCount + addedCount;
      const isSuccess = totalApplied > 0;
      if (!isSuccess && snapshotId) {
        useEntryStore.getState().removeProjectSnapshot(snapshotId);
        snapshotId = undefined;
      }
      if (isSuccess) {
        this.markDirtyIfInitialized();
      }
      return {
        success: isSuccess,
        appliedCount: totalApplied,
        ...(isSuccess && snapshotId ? { snapshotId } : {}),
        ...(totalApplied === 0 && errors[0] ? { error: errors[0] } : {}),
      };
    } catch (err: any) {
      if (snapshotId) {
        useEntryStore.getState().removeProjectSnapshot(snapshotId);
      }
      const msg = `Multi patch error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
      return { success: false, appliedCount: 0, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Add a new Sprite or TextBox object to EntryJS workspace (UI or AI-driven)
   * Prioritizes official Entry sprites over generic fallback templates.
   */
  public addObject(
    spec: NewObjectSpec,
    extra?: {
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      messages?: Array<{ id: string; name: string }>;
      precompiled?: boolean;
    }
  ): { success: boolean; objectId?: string; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    this.beginInternalUpdate();
    try {
      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      const id =
        spec.id ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));

      // Resolve pictures, dimensions, scale, and background setting
      let pictures: EntryPicture[] = [];
      let width = 100;
      let height = 100;
      const isExplicitTextBox =
        spec.objectType?.toLowerCase() === 'textbox' ||
        spec.template?.toLowerCase() === 'textbox' ||
        spec.officialSpriteName?.trim() === '글상자';
      let isBackground = isExplicitTextBox ? false : spec.isBackground || false;
      let objectType: 'sprite' | 'textBox' = isExplicitTextBox ? 'textBox' : 'sprite';
      const objectName = spec.name?.trim() || '오브젝트';

      // 1. Explicit pictures supplied directly
      if (spec.pictures && spec.pictures.length > 0) {
        pictures = spec.pictures.map((p, idx) => ({
          ...p,
          id: p.id || `${id}_p${idx + 1}`,
        }));
        width = pictures[0]?.dimension?.width || (isBackground ? 960 : 100);
        height = pictures[0]?.dimension?.height || (isBackground ? 540 : 100);
      }
      // 2. Explicit textBox
      else if (isExplicitTextBox) {
        objectType = 'textBox';
        isBackground = false;
        width = 100;
        height = 30;
      }
      // 3. Resolve from the 2,146 Official Entry Sprites Catalog
      else {
        let official = spec.officialSpriteId ? findOfficialSpriteById(spec.officialSpriteId) : null;
        if (!official && spec.officialSpriteName) {
          official = findOfficialSpriteByName(spec.officialSpriteName);
        }
        if (!official && spec.name) {
          official = findOfficialSpriteByName(spec.name);
        }
        if (!official && spec.template) {
          official = findOfficialSpriteByName(spec.template);
        }

        if (official) {
          pictures = convertOfficialSpriteToPictures(official, id);
          objectType = 'sprite';
          isBackground = official.category?.main === 'background' || spec.isBackground || false;
          width = pictures[0]?.dimension?.width || (isBackground ? 960 : 120);
          height = pictures[0]?.dimension?.height || (isBackground ? 540 : 120);
        } else {
          // Safe fallback to built-in EntryBot asset if catalog is still loading
          pictures = [
            {
              id: `${id}_p1`,
              name: objectName,
              fileurl: './entryjs/images/media/entrybot1.svg',
              thumbUrl: './entryjs/images/media/entrybot1.svg',
              imageType: 'svg',
              dimension: { width: 144, height: 144 },
            },
          ];
          width = 144;
          height = 144;
        }
      }

      let resolvedSpecScript = spec.script;
      if (!extra?.precompiled && spec.code && spec.code.trim()) {
        resolvedSpecScript = compilePythonDslToEntryAST(spec.code, this.getTranslationContext());
      }

      const sanitizedScript = Array.isArray(resolvedSpecScript) && resolvedSpecScript.length > 0
        ? normalizeScriptAST(resolvedSpecScript)
        : [
            [
              { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
            ],
          ];

      // Resolve target scene BEFORE computing anti-overlap position in that scene
      const rawSceneHint = spec.sceneId || spec.scene || (spec as any).sceneName;
      const targetSceneObj =
        this.resolveSceneObject(rawSceneHint) ||
        entry.scene?.selectedScene ||
        entry.scene?.scenes_?.[0];
      const targetSceneId = targetSceneObj?.id || entry.scene?.selectedScene?.id || '7dwq';

      // Extract initial placement from Python-DSL / Script and merge with explicit spec properties
      const extractedPlacement = this.extractInitialPlacementFromCodeOrScript(spec.code, sanitizedScript);
      const mergedPlacement: EntityPlacement = {
        x: typeof spec.x === 'number' ? spec.x : extractedPlacement.x,
        y: typeof spec.y === 'number' ? spec.y : extractedPlacement.y,
        size: typeof spec.size === 'number' ? spec.size : extractedPlacement.size,
        scale: typeof spec.scale === 'number' ? spec.scale : extractedPlacement.scale,
        direction: typeof spec.direction === 'number' ? spec.direction : extractedPlacement.direction,
        rotation: typeof spec.rotation === 'number' ? spec.rotation : extractedPlacement.rotation,
        visible: typeof spec.visible === 'boolean' ? spec.visible : extractedPlacement.visible,
        isBackground,
      };

      // Compute stage scale (backgrounds fill the 480x270 stage; sprites scale to target pixel size)
      let scaleX = 1;
      let scaleY = 1;
      if (isBackground) {
        const picW = width || 960;
        const picH = height || 540;
        scaleX = 480 / picW;
        scaleY = 270 / picH;
      } else if (objectType === 'textBox') {
        const tbScale =
          typeof mergedPlacement.size === 'number' && mergedPlacement.size > 0
            ? Math.max(0.4, Math.min(2.5, mergedPlacement.size / 100))
            : typeof mergedPlacement.scale === 'number' && mergedPlacement.scale > 0
            ? mergedPlacement.scale > 5
              ? Math.max(0.4, Math.min(2.5, mergedPlacement.scale / 100))
              : mergedPlacement.scale
            : 1;
        scaleX = tbScale;
        scaleY = tbScale;
      } else {
        const avgDim = Math.max(1, (width + height) / 2);
        const requestedSize =
          typeof mergedPlacement.size === 'number' && mergedPlacement.size > 0
            ? Math.max(15, Math.min(220, mergedPlacement.size))
            : typeof mergedPlacement.scale === 'number' && mergedPlacement.scale > 5
            ? Math.max(15, Math.min(220, mergedPlacement.scale))
            : 80;
        const resolvedScale =
          typeof mergedPlacement.scale === 'number' && mergedPlacement.scale > 0 && mergedPlacement.scale <= 5
            ? mergedPlacement.scale
            : requestedSize / avgDim;
        scaleX = resolvedScale;
        scaleY = resolvedScale;
      }

      // Compute stage position with smart non-overlapping slot fallback
      let x = 0;
      let y = 0;
      if (!isBackground) {
        const hasExplicitPos =
          typeof mergedPlacement.x === 'number' || typeof mergedPlacement.y === 'number';
        let candidateX =
          typeof mergedPlacement.x === 'number'
            ? Math.max(-230, Math.min(230, mergedPlacement.x))
            : 0;
        let candidateY =
          typeof mergedPlacement.y === 'number'
            ? Math.max(-125, Math.min(125, mergedPlacement.y))
            : 0;

        const sameSceneObjs: any[] = (entry.container.objects_ || []).filter(
          (o: any) =>
            o.scene?.id === targetSceneId &&
            o.id !== id &&
            o.sprite?.category?.main !== 'background' &&
            !o.lock
        );

        const isNearExistingAtOrigin =
          candidateX === 0 &&
          candidateY === 0 &&
          sameSceneObjs.some((o: any) => {
            const ox = Number(o.entity?.getX?.() ?? o.entity?.x ?? 0);
            const oy = Number(o.entity?.getY?.() ?? o.entity?.y ?? 0);
            return Math.hypot(ox - candidateX, oy - candidateY) < 20;
          });

        if (!hasExplicitPos || isNearExistingAtOrigin) {
          const fallbackSlots: Array<[number, number]> = [
            [-140, -50],
            [140, -50],
            [0, 40],
            [-140, 45],
            [140, 45],
            [-70, -50],
            [70, -50],
            [0, -65],
            [-170, 0],
            [170, 0],
          ];
          const freeSlot = fallbackSlots.find(([sx, sy]) =>
            sameSceneObjs.every((o: any) => {
              const ox = Number(o.entity?.getX?.() ?? o.entity?.x ?? 0);
              const oy = Number(o.entity?.getY?.() ?? o.entity?.y ?? 0);
              return Math.hypot(ox - sx, oy - sy) >= 55;
            })
          );
          if (freeSlot) {
            [candidateX, candidateY] = freeSlot;
          } else {
            let bestSlot: [number, number] = fallbackSlots[0];
            let bestMinDist = -1;
            for (const [sx, sy] of fallbackSlots) {
              const minDist = sameSceneObjs.reduce((min, o: any) => {
                const ox = Number(o.entity?.getX?.() ?? o.entity?.x ?? 0);
                const oy = Number(o.entity?.getY?.() ?? o.entity?.y ?? 0);
                return Math.min(min, Math.hypot(ox - sx, oy - sy));
              }, Infinity);
              if (minDist > bestMinDist) {
                bestMinDist = minDist;
                bestSlot = [sx, sy];
              }
            }
            [candidateX, candidateY] = bestSlot;
          }
        }

        x = candidateX;
        y = candidateY;
      }

      const direction =
        typeof mergedPlacement.direction === 'number' && Number.isFinite(mergedPlacement.direction)
          ? mergedPlacement.direction
          : 90;
      const rotation =
        typeof mergedPlacement.rotation === 'number' && Number.isFinite(mergedPlacement.rotation)
          ? mergedPlacement.rotation
          : 0;
      const visible =
        typeof mergedPlacement.visible === 'boolean' ? mergedPlacement.visible : true;

      // CRITICAL: EntryJS's internal `addObjectFunc` deletes `objectModel.scene` and binds
      // `object.scene = Entry.scene.selectedScene`! Therefore we MUST switch `selectedScene`
      // to `targetSceneObj` BEFORE calling `addObjectFunc` so the object is placed in the right scene!
      if (
        targetSceneObj &&
        entry.scene?.selectedScene?.id !== targetSceneObj.id &&
        typeof entry.scene?.selectScene === 'function'
      ) {
        entry.scene.selectScene(targetSceneObj);
      }

      const objectModel: any = {
        id,
        name: objectName,
        text: spec.text || objectName,
        objectType,
        rotateMethod: 'free',
        scene: targetSceneId,
        lock: isBackground,
        active: true,
        selectedPictureId: pictures[0]?.id,
        script: sanitizedScript,
        sprite: {
          name: objectName,
          category: { main: isBackground ? 'background' : objectType === 'textBox' ? 'textBox' : 'other' },
          pictures,
          sounds: [
            {
              duration: 1.3,
              ext: '.mp3',
              id: `${id}_s1`,
              fileurl: './entryjs/images/media/bark.mp3',
              name: '효과음',
            },
          ],
        },
        entity:
          objectType === 'textBox'
            ? {
                x,
                y,
                regX: 25,
                regY: 12,
                scaleX,
                scaleY,
                rotation,
                direction,
                width: 100,
                height: 30,
                text: spec.text || objectName,
                font: '20px NanumGothic',
                colour: '#1e293b',
                bgColor: 'transparent',
                lineBreak: false,
                visible,
              }
            : {
                x,
                y,
                regX: width / 2,
                regY: height / 2,
                scaleX,
                scaleY,
                rotation,
                direction,
                width,
                height,
                visible,
              },
      };

      // Pre-register picture resources with GEHelper if available
      try {
        const geHelper = (window as any)._GEHelper?.GEHelper;
        if (geHelper?.resManager?.reqResource) {
          for (const pic of pictures) {
            (pic as any).objectId = id;
            geHelper.resManager.reqResource(null, targetSceneId, pic);
          }
        }
      } catch {
        // ignore
      }

      if (typeof entry.container.addObjectFunc === 'function') {
        entry.container.addObjectFunc(objectModel, 0, false);
      } else {
        entry.container.addObject(objectModel, 0);
      }

      const addedObj = entry.container.getObject(id);
      if (addedObj) {
        if (targetSceneObj) {
          addedObj.scene = targetSceneObj;
        }
        if (addedObj.entity) {
          addedObj.entity.scaleOriginX = scaleX;
          addedObj.entity.scaleOriginY = scaleY;
        }
        if (isBackground) {
          entry.container.updateObjectsOrder?.();
          entry.stage?.sortZorder?.();
        }
        if (Array.isArray(sanitizedScript)) {
          addedObj.script = new entry.Code(sanitizedScript, addedObj);
        }
      }

      if (this.internalUpdateDepth <= 1) {
        if (addedObj) {
          entry.stage?.updateObject?.();
          if (Array.isArray(sanitizedScript) && entry.playground) {
            entry.container.selectObject(id, true);
            entry.playground.injectCode();
          }
        }
        useEntryStore.getState().setSelectedObjectId(id);
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return { success: true, objectId: id };
    } catch (err: any) {
      const msg = `오브젝트 추가 실패: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
      return { success: false, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * AI -> GUI: Full Project AST Load
   */
  public applyFullProject(
    project: Partial<EntryProject>,
    options?: { markClean?: boolean; preserveDirty?: boolean }
  ): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.loadProject) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    this.beginInternalUpdate();
    try {
      this.sceneAliasMap.clear();
      if (entry.clearProject) {
        entry.clearProject();
      }

      // Sanitize all scripts in objects
      const projectToLoad = { ...project };
      if (Array.isArray(projectToLoad.objects)) {
        projectToLoad.objects = projectToLoad.objects.map((obj) => {
          if (Array.isArray(obj.script)) {
            return {
              ...obj,
              script: normalizeScriptAST(obj.script as EntryThread[]),
            };
          }
          return obj;
        });
      }

      entry.loadProject(projectToLoad);

      // Sync state
      this.syncFromEntry();
      if (options?.markClean) {
        this.isProjectInitializedClean = true;
        useEntryStore.getState().markProjectClean();
      } else if (!options?.preserveDirty) {
        this.markDirtyIfInitialized();
      }
      return { success: true };
    } catch (err: any) {
      const msg = `Full project load error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
      return { success: false, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Helper to add a variable (idempotent if variable with same id or name exists)
   */
  public addVariable(
    name: string,
    value: any = 0,
    variableType: 'variable' | 'timer' = 'variable',
    customId?: string
  ): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    this.beginInternalUpdate();
    try {
      const vc = entry.variableContainer;
      if (customId && vc.getVariable && vc.getVariable(customId)) {
        return true;
      }
      if (vc.getVariableByName && vc.getVariableByName(name)) {
        return true;
      }

      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const newVar = {
        id,
        name,
        value: String(value),
        variableType,
        visible: true,
        x: 100,
        y: -100,
      };
      vc.addVariable(newVar);
      if (this.internalUpdateDepth <= 1) {
        this.syncFromEntry();
      }
      this.markDirtyIfInitialized();
      return true;
    } catch (err) {
      console.warn('Failed to add variable:', err);
      return false;
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Build live TranslationContext from current EntryJS container & variableContainer
   */
  public getTranslationContext(): TranslationContext {
    const entry = (window as any).Entry;
    const vc = entry?.variableContainer;
    const variables = (vc?.variables_ || []).map((v: any) => ({
      id: String(v.id || v.id_ || v.getId?.() || ''),
      name: String(v.name_ || v.name || v.getName?.() || ''),
    }));
    const lists = (vc?.lists_ || []).map((l: any) => ({
      id: String(l.id || l.id_ || l.getId?.() || ''),
      name: String(l.name_ || l.name || l.getName?.() || ''),
    }));
    const messages = (vc?.messages_ || []).map((m: any) => ({
      id: String(m.id ?? ''),
      name: String(m.name ?? ''),
    }));
    const baseScenes = this.getScenes();
    const validSceneIds = new Set(baseScenes.map((s) => s.id));
    const aliasScenes: Array<{ id: string; name: string }> = [];
    for (const [aliasKey, realId] of this.sceneAliasMap.entries()) {
      if (validSceneIds.size === 0 || validSceneIds.has(realId)) {
        aliasScenes.push({ id: realId, name: aliasKey });
      }
    }
    const scenes = [...baseScenes, ...aliasScenes];
    const allObjs = entry?.container?.objects_ || entry?.container?.getAllObjects?.() || [];
    const objects = allObjs.map((o: any) => ({
      id: String(o.id),
      name: String(o.name),
      pictures: (o.pictures || o.sprite?.pictures || []).map((p: any) => ({
        id: String(p.id),
        name: String(p.name),
      })),
      sounds: (o.sounds || o.sprite?.sounds || []).map((s: any) => ({
        id: String(s.id),
        name: String(s.name),
      })),
    }));

    return { variables, lists, messages, scenes, objects };
  }

  /**
   * Helper to add a list (idempotent)
   */
  public addList(name: string, items: any[] = [], customId?: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    this.beginInternalUpdate();
    try {
      const vc = entry.variableContainer;
      if (customId && vc.getList && vc.getList(customId)) {
        return true;
      }
      if (vc.getListByName && vc.getListByName(name)) {
        return true;
      }
      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const arrayData = Array.isArray(items)
        ? items.map((it) => (it && typeof it === 'object' && 'data' in it ? it : { data: String(it) }))
        : [];
      if (typeof vc.addList === 'function') {
        vc.addList({
          id,
          name,
          variableType: 'list',
          visible: true,
          x: 100,
          y: -60,
          width: 120,
          height: 120,
          array: arrayData,
        });
        if (this.internalUpdateDepth <= 1) {
          this.syncFromEntry();
        }
        this.markDirtyIfInitialized();
        return true;
      }
    } catch (err) {
      console.warn('Failed to add list:', err);
    } finally {
      this.endInternalUpdate();
    }
    return false;
  }

  /**
   * Helper to add a signal/message (idempotent)
   */
  public addMessage(name: string, customId?: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    this.beginInternalUpdate();
    try {
      const vc = entry.variableContainer;
      const messages = vc.messages_ || [];
      if (messages.some((m: any) => (customId && m.id === customId) || m.name === name)) {
        return true;
      }
      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      if (vc.addMessage) {
        vc.addMessage({ id, name });
        if (this.internalUpdateDepth <= 1) {
          this.syncFromEntry();
        }
        this.markDirtyIfInitialized();
        return true;
      }
    } catch (err) {
      console.warn('Failed to add message:', err);
    } finally {
      this.endInternalUpdate();
    }
    return false;
  }

  /**
   * Capture a deep snapshot of the current Entry project before applying an AI patch (max 10 stack).
   */
  public capturePrePatchSnapshot(summary: string, messageId?: string): string | null {
    const store = useEntryStore.getState();
    const project = this.syncFromEntry() || store.currentProject;
    if (!project) return null;

    const selectedSceneId = this.getCurrentSceneId() || store.selectedSceneId;
    const entry = (window as any).Entry;
    const selectedObjectId =
      entry?.playground?.object?.id || store.selectedObjectId || project.objects?.[0]?.id || null;

    return store.pushProjectSnapshot({
      summary,
      project,
      selectedSceneId,
      selectedObjectId,
      messageId,
    });
  }

  /**
   * Restore a project snapshot captured before an AI patch (1-click undo).
   */
  public restoreSnapshot(snapshotId: string): { success: boolean; error?: string } {
    const store = useEntryStore.getState();
    const snapshot = store.getProjectSnapshot(snapshotId);
    if (!snapshot) {
      return { success: false, error: '되돌릴 스냅샷을 찾을 수 없습니다.' };
    }

    const entry = (window as any).Entry;
    if (!entry || !entry.loadProject) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    this.beginInternalUpdate();
    try {
      const isRunning = entry.engine && !entry.engine.isState('stop');
      if (isRunning) {
        entry.engine.toggleStop();
      }
      store.setIsRunning(false);

      const clonedProject = JSON.parse(JSON.stringify(snapshot.project)) as EntryProject;
      const loadRes = this.applyFullProject(clonedProject);
      if (!loadRes.success) {
        return loadRes;
      }

      if (snapshot.selectedSceneId) {
        this.selectScene(snapshot.selectedSceneId);
      }

      const allObjects: any[] = entry.container?.objects_ || entry.container?.getAllObjects?.() || [];
      if (allObjects.length === 0) {
        if (entry.playground) {
          entry.playground.object = null;
          entry.playground.clear?.();
        }
        store.setSelectedObjectId(null);
      } else if (
        snapshot.selectedObjectId &&
        allObjects.some((o: any) => o.id === snapshot.selectedObjectId)
      ) {
        entry.container?.selectObject?.(snapshot.selectedObjectId, true);
        store.setSelectedObjectId(snapshot.selectedObjectId);
      } else {
        this.finalizeWorkspaceSelection(entry, snapshot.selectedSceneId);
      }

      if (entry.playground?.object && typeof entry.playground.injectCode === 'function') {
        entry.playground.injectCode();
      }
      entry.stage?.updateObject?.();
      entry.stage?.update?.();
      entry.codeChangedEvent?.notify?.();
      entry.creationChangedEvent?.notify?.();

      store.removeProjectSnapshot(snapshotId);
      this.syncFromEntry();
      this.markDirtyIfInitialized();
      return { success: true };
    } catch (err: any) {
      const msg = `스냅샷 복원 실패: ${err?.message || err}`;
      console.error(msg, err);
      store.addConsoleError({ message: msg });
      return { success: false, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  /**
   * Unified dispatcher for applying any AIPatchAction (partial_patch, add_object, full_project, create_variable, multi_patch)
   */
  public applyAIPatch(
    patch: AIPatchAction,
    options?: { messageId?: string; skipSnapshot?: boolean }
  ): { success: boolean; error?: string; snapshotId?: string } {
    let snapshotId: string | undefined;
    if (this.internalUpdateDepth === 0 && !options?.skipSnapshot) {
      snapshotId =
        this.capturePrePatchSnapshot(patch.summary || 'AI 블록 적용', options?.messageId) || undefined;
    }

    this.beginInternalUpdate();
    try {
      const res = this.executeAIPatchCore(patch);
      if (!res.success && snapshotId) {
        useEntryStore.getState().removeProjectSnapshot(snapshotId);
        snapshotId = undefined;
      }
      if (res.success) {
        this.markDirtyIfInitialized();
      }
      return {
        ...res,
        ...(res.success && snapshotId ? { snapshotId } : {}),
      };
    } catch (err: any) {
      if (snapshotId) {
        useEntryStore.getState().removeProjectSnapshot(snapshotId);
      }
      const msg = `패치 적용 오류: ${err?.message || err}`;
      console.error(msg, err);
      return { success: false, error: msg };
    } finally {
      this.endInternalUpdate();
    }
  }

  private executeAIPatchCore(patch: AIPatchAction): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    const initialSceneId = this.getCurrentSceneId();

    // 0. Handle Scene Additions (preserving initial selection and reusing Scene 1 when AI lists all scenes)
    if (Array.isArray(patch.newScenes) && patch.newScenes.length > 0) {
      patch.newScenes.forEach((s, idx) => {
        this.addScene(s.name, s.id, {
          isFirstInBatch: idx === 0,
          batchSize: patch.newScenes!.length,
          preserveSelection: true,
        });
      });
      if (initialSceneId) {
        this.selectScene(initialSceneId);
      }
    }

    // 0.1 Handle Scene Deletions
    if (Array.isArray(patch.deletedSceneIds) && patch.deletedSceneIds.length > 0) {
      for (const id of patch.deletedSceneIds) {
        this.removeScene(id);
      }
    }

    // 0.2 Handle Object Deletions
    if (Array.isArray(patch.deletedObjectIds) && patch.deletedObjectIds.length > 0) {
      for (const id of patch.deletedObjectIds) {
        this.removeObject(id);
      }
    }
    if (
      patch.type === 'delete_object' &&
      patch.objectId &&
      !patch.targetScript &&
      !patch.code &&
      !patch.deletedObjectIds?.includes(patch.objectId)
    ) {
      this.removeObject(patch.objectId);
    }

    // 0.3 Pre-register variables, lists, and messages so Python DSL compilation can resolve their IDs
    if (Array.isArray(patch.variables)) {
      for (const v of patch.variables) {
        this.addVariable(
          v.name,
          v.value ?? 0,
          (v.variableType as 'variable' | 'timer') || 'variable',
          v.id
        );
      }
    }
    if (Array.isArray(patch.lists)) {
      for (const l of patch.lists) {
        this.addList(l.name, l.items || [], l.id);
      }
    }
    if (Array.isArray(patch.messages)) {
      for (const m of patch.messages) {
        this.addMessage(m.name, m.id);
      }
    }

    // 0.4 Handle sequential agent open_modal tool actions
    if (Array.isArray(patch.actions)) {
      for (const act of patch.actions) {
        if (act.action === 'open_modal' && act.modalType) {
          try {
            useEntryStore.getState().openAssetModal(act.modalType);
          } catch (e) {
            console.warn('Failed to open asset modal:', e);
          }
        }
      }
    }

    // Only early-return for pure delete_object patches with no remaining variables/lists/messages/objects/scripts
    const hasRemainingWork =
      (Array.isArray(patch.variables) && patch.variables.length > 0) ||
      (Array.isArray(patch.lists) && patch.lists.length > 0) ||
      (Array.isArray(patch.messages) && patch.messages.length > 0) ||
      (Array.isArray(patch.newObjects) && patch.newObjects.length > 0) ||
      (Array.isArray(patch.patches) && patch.patches.length > 0) ||
      (Array.isArray(patch.targetScript) && patch.targetScript.length > 0) ||
      (typeof patch.code === 'string' && patch.code.trim().length > 0);

    if (patch.type === 'delete_object' && !hasRemainingWork) {
      this.syncFromEntry();
      return { success: true };
    }

    // Re-compile `patch.code`, `patch.patches[].code`, and `patch.newObjects[].code`
    // using live post-registration TranslationContext (scenes, variables, lists, messages, and sibling newObjects)
    const { ctx, preparedNewObjects } = this.preparePatchCompilation(entry, patch.newObjects);

    const compiledPatchTargetScript =
      patch.code && patch.code.trim()
        ? compilePythonDslToEntryAST(patch.code, ctx)
        : patch.targetScript;

    const compiledPatches = Array.isArray(patch.patches)
      ? patch.patches.map((p) => ({
          ...p,
          targetScript:
            p.code && p.code.trim()
              ? compilePythonDslToEntryAST(p.code, ctx)
              : p.targetScript || [],
        }))
      : undefined;

    const compiledNewObjects = preparedNewObjects
      ? preparedNewObjects.map((obj) => ({
          ...obj,
          script:
            obj.code && obj.code.trim()
              ? compilePythonDslToEntryAST(obj.code, ctx)
              : obj.script,
        }))
      : undefined;

    // 1. Multi-object script patch (modifying 2 or more sprites simultaneously)
    if (
      (patch.type === 'multi_patch' || (compiledPatches && compiledPatches.length > 0)) &&
      Array.isArray(compiledPatches) &&
      compiledPatches.length > 0
    ) {
      const res = this.applyMultiScriptPatch(
        compiledPatches.map((p) => ({
          objectId: p.objectId,
          sceneId: p.sceneId || p.scene,
          x: p.x,
          y: p.y,
          size: p.size,
          scale: p.scale,
          direction: p.direction,
          rotation: p.rotation,
          visible: p.visible,
          code: p.code,
          targetScript: p.targetScript || [],
          summary: p.summary,
        })),
        patch.summary,
        {
          variables: patch.variables,
          lists: patch.lists,
          messages: patch.messages,
          newObjects: compiledNewObjects,
          precompiled: true,
        }
      );
      return { success: res.success, error: res.error };
    }

    // 2. Batch newObjects addition (when patches is empty)
    if (Array.isArray(compiledNewObjects) && compiledNewObjects.length > 0) {
      let addedCount = 0;
      const errors: string[] = [];
      for (const spec of compiledNewObjects) {
        const addRes = this.addObject(
          spec,
          spec.code && spec.code.trim() ? { precompiled: true } : undefined
        );
        if (addRes.success) {
          addedCount++;
        } else {
          errors.push(addRes.error || '오브젝트 추가 실패');
        }
      }

      if (
        patch.type !== 'delete_object' &&
        patch.objectId &&
        compiledPatchTargetScript &&
        this.findEntryObject(patch.objectId, patch.sceneId || patch.scene)
      ) {
        const partialRes = this.applyPartialScriptPatch(
          patch.objectId,
          compiledPatchTargetScript,
          patch.summary,
          {
            sceneId: patch.sceneId || patch.scene,
            x: patch.x,
            y: patch.y,
            size: patch.size,
            scale: patch.scale,
            direction: patch.direction,
            rotation: patch.rotation,
            visible: patch.visible,
            code: patch.code,
          }
        );
        if (partialRes.success) {
          return {
            success: true,
            ...(errors[0] ? { error: errors[0] } : {}),
          };
        }
      }

      this.finalizeWorkspaceSelection(entry, initialSceneId);
      if (entry?.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }
      if (entry?.codeChangedEvent) {
        entry.codeChangedEvent.notify();
      }
      this.syncFromEntry();

      const isSuccess =
        (addedCount > 0 && errors.length === 0) ||
        (addedCount > 0 && errors.length < compiledNewObjects.length);
      return {
        success: isSuccess,
        ...(errors[0] ? { error: errors[0] } : {}),
      };
    }

    if (patch.type === 'partial_patch' && patch.objectId && compiledPatchTargetScript) {
      return this.applyPartialScriptPatch(patch.objectId, compiledPatchTargetScript, patch.summary, {
        sceneId: patch.sceneId || patch.scene,
        x: patch.x,
        y: patch.y,
        size: patch.size,
        scale: patch.scale,
        direction: patch.direction,
        rotation: patch.rotation,
        visible: patch.visible,
        code: patch.code,
        variables: patch.variables,
        messages: patch.messages,
      });
    }

    if (patch.type === 'full_project' && patch.fullProject) {
      return this.applyFullProject(patch.fullProject);
    }

    if (patch.type === 'create_variable' && patch.variable) {
      const ok = this.addVariable(
        patch.variable.name,
        patch.variable.value,
        (patch.variable.variableType as 'variable' | 'timer') || 'variable',
        patch.variable.id
      );
      if (ok) {
        this.syncFromEntry();
      }
      return { success: ok };
    }

    // If scenes, deletions, variables, lists, messages, or actions were processed without specific patch.type errors
    if (
      (patch.newScenes && patch.newScenes.length > 0) ||
      (patch.deletedSceneIds && patch.deletedSceneIds.length > 0) ||
      (patch.deletedObjectIds && patch.deletedObjectIds.length > 0) ||
      (patch.variables && patch.variables.length > 0) ||
      (patch.lists && patch.lists.length > 0) ||
      (patch.messages && patch.messages.length > 0) ||
      (patch.actions && patch.actions.length > 0)
    ) {
      this.syncFromEntry();
      return { success: true };
    }

    return { success: false, error: '알 수 없는 패치 형식입니다.' };
  }
}

export const syncEngine = SyncEngine.getInstance();

/**
 * Normalizes Entry block AST to match EntryJS internal block schemas and event signatures.
 * Fixes common AI block aliases, missing Indicator/Text null slots, and falsy 0 values.
 */
export function normalizeScriptAST(threads: EntryThread[]): EntryThread[] {
  if (!Array.isArray(threads)) return [];

  // Pre-validate and auto-correct AST hallucinations using astValidator
  const validated = validateAndNormalizeAST(threads);
  const validatedThreads = validated.threads;

  const normalizeBlock = (block: any): any => {
    if (!block || typeof block !== 'object') return block;

    const normalized = { ...block };

    // 0. Normalize common AI block type aliases to real EntryJS block types
    if (normalized.type === 'change_shape') {
      normalized.type = 'change_to_next_shape';
    } else if (normalized.type === 'if_then' || normalized.type === 'if') {
      normalized.type = '_if';
    } else if (normalized.type === 'change_x') {
      normalized.type = 'move_x';
    } else if (normalized.type === 'change_y') {
      normalized.type = 'move_y';
    }

    // Recursively normalize nested blocks inside params first
    if (Array.isArray(normalized.params)) {
      normalized.params = normalized.params.map((param: any) => {
        if (param && typeof param === 'object' && param.type) {
          return normalizeBlock(param);
        }
        // EntryJS loadSchema checks `if (value && ...)` so raw number `0` is treated as falsy!
        // Converting raw `0` to `'0'` guarantees EntryJS wraps it in a number Block properly.
        if (param === 0) {
          return '0';
        }
        return param;
      });
    }

    // 1. when_some_key_pressed: def = [null, '81'] (0: Indicator null, 1: Key code string)
    if (normalized.type === 'when_some_key_pressed') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = [null, '32']; // Space default
      } else if (p.length === 1) {
        normalized.params = [null, String(p[0])];
      } else if (p[0] !== null) {
        normalized.params = [null, String(p[0])];
      } else {
        normalized.params = [null, String(p[1] ?? '32')];
      }
    }
    // 2. Single-Indicator blocks: def = [null]
    else if (
      normalized.type === 'when_run_button_click' ||
      normalized.type === 'when_object_click' ||
      normalized.type === 'mouse_clicked' ||
      normalized.type === 'when_clone_start' ||
      normalized.type === 'repeat_inf' ||
      normalized.type === 'bounce_wall' ||
      normalized.type === 'show' ||
      normalized.type === 'hide' ||
      normalized.type === 'remove_dialog' ||
      normalized.type === 'erase_all_effects' ||
      normalized.type === 'stop_repeat' ||
      normalized.type === 'delete_clone' ||
      normalized.type === 'flip_x' ||
      normalized.type === 'flip_y' ||
      normalized.type === 'is_clicked' ||
      normalized.type === 'get_canvas_input_value'
    ) {
      if (!normalized.params || !Array.isArray(normalized.params) || normalized.params.length === 0) {
        normalized.params = [null];
      }
    }
    // 3. change_to_next_shape: def = ['next', null]
    else if (normalized.type === 'change_to_next_shape') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = ['next', null];
      } else if (p.length === 1) {
        normalized.params = [p[0] || 'next', null];
      }
    }
    // 4. is_press_some_key: def = ['81', null]
    else if (normalized.type === 'is_press_some_key') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = ['32', null];
      } else if (p.length === 1) {
        normalized.params = [String(p[0]), null];
      } else if (p.length >= 2 && p[0] === null) {
        normalized.params = [String(p[1] ?? '32'), null];
      }
    }
    // 5. reach_something (~에 닿았는가?): def = [null, 'wall', null]
    else if (normalized.type === 'reach_something') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 6. boolean_not (~이 아니다): def = [null, condBlock, null]
    else if (normalized.type === 'boolean_not') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 7. calc_rand (무작위 수): def = [null, 1, null, 10, null]
    else if (normalized.type === 'calc_rand') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1], null];
      }
    }
    // 8. coordinate_mouse: def = [null, 'x', null]
    else if (normalized.type === 'coordinate_mouse') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0] || 'x', null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 9. coordinate_object: def = [null, 'self', null, 'x']
    else if (normalized.type === 'coordinate_object') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1]];
      }
    }
    // 10. length_of_string: def = [null, textBlock, null]
    else if (normalized.type === 'length_of_string') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      }
    }
    // 11. combine_something: def = [null, val1, null, val2, null]
    else if (normalized.type === 'combine_something') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1], null];
      }
    }
    // 12. quotient_and_mod: def = [null, val1, null, val2, null, 'QUOTIENT']
    else if (normalized.type === 'quotient_and_mod') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 3) {
        normalized.params = [null, p[0], null, p[1], null, p[2]];
      }
    }
    // 13. dialog: def = [text, 'speak', null]
    else if (normalized.type === 'dialog') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [p[0], 'speak', null];
      } else if (p.length === 2) {
        normalized.params = [p[0], p[1] || 'speak', null];
      }
    }
    // 14. dialog_time: def = [text, sec, 'speak', null]
    else if (normalized.type === 'dialog_time') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [p[0], p[1], 'speak', null];
      } else if (p.length === 3) {
        normalized.params = [p[0], p[1], p[2] || 'speak', null];
      }
    }

    // Recursively normalize statements
    if (Array.isArray(normalized.statements)) {
      normalized.statements = normalized.statements.map((stmtThread: any) =>
        Array.isArray(stmtThread) ? stmtThread.map(normalizeBlock) : stmtThread
      );
    }

    return normalized;
  };

  const normalizedThreads = validatedThreads.map((thread) =>
    Array.isArray(thread) ? thread.map(normalizeBlock) : thread
  );

  // Automatically calculate non-overlapping (x, y) coordinates via DFS bounding-box measurement
  return layoutThreadsAlgorithmically(normalizedThreads);
}
