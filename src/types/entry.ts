/**
 * Types for Entry Project AST, Blocks, and Vibe-Coding Sync
 */

export interface EntryBlockAST {
  id?: string;
  type: string;
  x?: number;
  y?: number;
  params?: any[];
  statements?: EntryBlockAST[][];
  values?: Record<string, any>;
  mutation?: any;
}

export type EntryThread = EntryBlockAST[];

export interface EntryPicture {
  id: string;
  name: string;
  fileurl?: string;
  thumbUrl?: string;
  imageType?: string;
  dimension?: {
    width: number;
    height: number;
  };
  filename?: string;
}

export interface EntrySound {
  id: string;
  name: string;
  fileurl?: string;
  duration?: number;
  ext?: string;
  filename?: string;
}

export interface EntryObjectEntity {
  x: number;
  y: number;
  regX: number;
  regY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  direction: number;
  visible?: boolean;
}

export interface EntryObject {
  id: string;
  name: string;
  objectType: 'sprite' | 'textBox';
  scene: string;
  rotateMethod?: 'free' | 'vertical' | 'none';
  lock?: boolean;
  entity?: EntryObjectEntity;
  sprite?: {
    pictures?: EntryPicture[];
    sounds?: EntrySound[];
    name?: string;
  };
  selectedPictureId?: string;
  script: EntryThread[] | string;
  text?: string;
}

export interface EntryScene {
  id: string;
  name: string;
}

export interface EntryVariable {
  id: string;
  name: string;
  value: any;
  variableType: 'variable' | 'timer' | 'answer' | 'slide';
  visible: boolean;
  x: number;
  y: number;
  minValue?: number;
  maxValue?: number;
}

export interface EntryMessage {
  id: string;
  name: string;
}

export interface EntryFunction {
  id: string;
  name?: string;
  content?: string;
  block?: string;
}

export interface EntryProject {
  _id?: string;
  name?: string;
  scenes: EntryScene[];
  objects: EntryObject[];
  variables: EntryVariable[];
  messages: EntryMessage[];
  functions: EntryFunction[];
  tables?: any[];
  speed?: number;
  interface?: Record<string, any>;
  expansionBlocks?: string[];
  aiUtilizeBlocks?: string[];
}

export type AssetModalType = 'sprite' | 'picture' | 'sound' | 'expansion' | 'aiUtilize' | 'table' | null;

export interface AgentThinkingStep {
  title: string;
  content: string;
  status: 'completed' | 'in_progress';
}

export type AgentActionType =
  | 'create_variable'
  | 'add_object'
  | 'patch_script'
  | 'open_modal'
  | 'delete_object'
  | 'multi_patch';

export interface AgentAction {
  action: AgentActionType;
  name?: string;
  value?: any;
  variableType?: string;
  id?: string;
  objectType?: 'sprite' | 'textBox';
  isBackground?: boolean;
  template?: string;
  officialSpriteName?: string;
  officialSpriteId?: string;
  x?: number;
  y?: number;
  size?: number;
  scale?: number;
  direction?: number;
  rotation?: number;
  visible?: boolean;
  text?: string;
  code?: string;
  script?: EntryThread[];
  objectId?: string;
  sceneId?: string;
  targetScript?: EntryThread[];
  summary?: string;
  modalType?: AssetModalType;
  message?: string;
}

/** Object library item ID (e.g. 'entrybot', 'dog', 'car', 'bg-sky', 'shape-circle') */
export type ObjectTemplateId = string;

export type ThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high';

export type LearningMode = 'learn' | 'scaffold' | 'debug';

export interface LearningGuide {
  concepts: string[];
  algorithmSteps: string[];
  whyThisWorks: string;
  tryYourselfMission: string;
}

export type DryRunErrorCategory =
  | 'json_parse'
  | 'dsl_parse'
  | 'ast_schema'
  | 'undeclared_ref'
  | 'safe_zone';

export interface DryRunIssue {
  severity: 'fatal' | 'warning';
  category: DryRunErrorCategory;
  message: string;
  target?: string;
  suggestion?: string;
}

export interface DryRunValidationResult {
  isValid: boolean;
  fatalErrors: DryRunIssue[];
  warnings: DryRunIssue[];
  repairFeedback: string;
}

export interface ProjectSnapshot {
  id: string;
  timestamp: number;
  summary: string;
  project: EntryProject;
  selectedSceneId: string | null;
  selectedObjectId: string | null;
  messageId?: string;
}

export interface NewObjectSpec {
  id?: string;
  name: string;
  /** Object library item ID */
  template?: ObjectTemplateId;
  /** Any single emoji — rendered as a sprite picture */
  emoji?: string;
  /** Fill color for shape templates (e.g. '#3b82f6') */
  color?: string;
  /** Fully custom pictures (e.g. user-uploaded images or official Entry pictures) */
  pictures?: Array<Omit<EntryPicture, 'id'> & { id?: string }>;
  objectType?: 'sprite' | 'textBox';
  isBackground?: boolean;
  officialSpriteId?: string;
  officialSpriteName?: string;
  /** Target scene ID or name (e.g. 'scene_2' or '2단계') */
  sceneId?: string;
  scene?: string;
  x?: number;
  y?: number;
  size?: number;
  scale?: number;
  direction?: number;
  rotation?: number;
  visible?: boolean;
  text?: string;
  script?: EntryThread[];
  /** Python-like DSL code (compiled automatically to EntryThread[] by Vibentry compiler) */
  code?: string;
}

export interface PartialPatchPayload {
  objectId: string;
  objectName?: string;
  targetScript: EntryThread[];
  summary?: string;
}

export interface AIPatchAction {
  type: 'partial_patch' | 'full_project' | 'add_object' | 'delete_object' | 'create_variable' | 'multi_patch';
  objectId?: string;
  sceneId?: string;
  scene?: string;
  x?: number;
  y?: number;
  size?: number;
  scale?: number;
  direction?: number;
  rotation?: number;
  visible?: boolean;
  targetScript?: EntryThread[];
  /** Python-like DSL code for the target object (compiled automatically to targetScript) */
  code?: string;
  /** Multiple object script patches in a single atomic action */
  patches?: Array<{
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
    targetScript: EntryThread[];
    /** Python-like DSL code for this object (compiled automatically to targetScript) */
    code?: string;
    summary?: string;
  }>;
  newObjects?: NewObjectSpec[];
  deletedObjectIds?: string[];
  newScenes?: Array<{ id?: string; name: string }>;
  deletedSceneIds?: string[];
  fullProject?: Partial<EntryProject>;
  variable?: { id?: string; name: string; value: any; variableType?: string };
  variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
  lists?: Array<{ id?: string; name: string; items?: any[] }>;
  messages?: Array<{ id: string; name: string }>;
  actions?: AgentAction[];
  learningGuide?: LearningGuide;
  summary: string;
}

/** Gemini usageMetadata-based context cache result for one request */
export interface AICacheInfo {
  /** explicit = cachedContents resource used, implicit = automatic prefix caching */
  mode: 'explicit' | 'implicit' | 'none';
  cachedTokens: number;
  promptTokens: number;
  outputTokens: number;
  cacheName?: string;
  /** Why explicit caching was not used (e.g. below minimum token threshold) */
  note?: string;
}

/** File uploaded through the Gemini Files API (kept 48h on Google's servers) */
export interface GeminiFileRef {
  name: string; // "files/abc123"
  uri: string;
  mimeType: string;
  displayName: string;
  sizeBytes?: number;
  expirationTime?: string;
}

export type GeminiCacheMode = 'auto' | 'explicit' | 'implicit';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  isStreaming?: boolean;
  patch?: AIPatchAction;
  patchApplied?: boolean;
  patchError?: string;
  cacheInfo?: AICacheInfo;
  thinking?: string;
  thinkingSteps?: AgentThinkingStep[];
  actions?: AgentAction[];
  learningGuide?: LearningGuide;
  learningMode?: LearningMode;
  snapshotId?: string;
  reverted?: boolean;
  requiresManualApply?: boolean;
  repairAttempts?: number;
  statusText?: string;
}

export interface ConsoleErrorItem {
  id: string;
  timestamp: number;
  message: string;
  source?: string;
  blockId?: string;
  objectId?: string;
}

export type LLMProvider = 'gemini' | 'openai' | 'anthropic' | 'ollama' | 'mock';

export interface LLMSettings {
  provider: LLMProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
  temperature: number;
  thinkingLevel?: ThinkingLevel;
  /** auto: explicit cache when above min token threshold, otherwise implicit */
  cacheMode?: GeminiCacheMode;
  /** Explicit cache TTL in minutes (default 60 = API default 1h) */
  cacheTtlMinutes?: number;
  /** Extend TTL automatically when the cache is used and close to expiry */
  autoExtendCache?: boolean;
  /** Delete explicit cache when the page is closed (avoids storage billing) */
  deleteCacheOnExit?: boolean;
  /** Reference documents uploaded via Files API and included in the cached context */
  referenceFiles?: GeminiFileRef[];
}
