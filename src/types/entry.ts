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
  fileurl: string;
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
  fileurl: string;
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

export interface PartialPatchPayload {
  objectId: string;
  objectName?: string;
  targetScript: EntryThread[];
  summary?: string;
}

export interface AIPatchAction {
  type: 'partial_patch' | 'full_project' | 'add_object' | 'create_variable';
  objectId?: string;
  targetScript?: EntryThread[];
  fullProject?: Partial<EntryProject>;
  variable?: { name: string; value: any; variableType?: string };
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  isStreaming?: boolean;
  patch?: AIPatchAction;
  patchApplied?: boolean;
  patchError?: string;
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
}
