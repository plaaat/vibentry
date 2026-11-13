import { create } from 'zustand';
import type {
  AICacheInfo,
  AIPatchAction,
  AssetModalType,
  ChatMessage,
  ConsoleErrorItem,
  EntryObject,
  EntryProject,
  EntryScene,
  LLMSettings,
} from '../types/entry';

interface EntryStoreState {
  // Engine & Workspace state
  isEntryReady: boolean;
  isRunning: boolean;
  currentProject: EntryProject | null;
  scenes: EntryScene[];
  selectedSceneId: string | null;
  objects: EntryObject[];
  selectedObjectId: string | null;
  workspaceMode: 'block' | 'python';
  consoleErrors: ConsoleErrorItem[];
  lastSyncTime: number;
  isObjectLibraryOpen: boolean;
  activeModalType: AssetModalType;

  // AI Chat & Vibe-Coding state
  messages: ChatMessage[];
  isGenerating: boolean;
  llmSettings: LLMSettings;
  sidebarOpen: boolean;

  // Actions
  setEntryReady: (ready: boolean) => void;
  setIsRunning: (running: boolean) => void;
  setCurrentProject: (project: EntryProject) => void;
  setScenes: (scenes: EntryScene[]) => void;
  setSelectedSceneId: (id: string | null) => void;
  setObjects: (objects: EntryObject[]) => void;
  setSelectedObjectId: (id: string | null) => void;
  setWorkspaceMode: (mode: 'block' | 'python') => void;
  setObjectLibraryOpen: (open: boolean) => void;
  openAssetModal: (type: NonNullable<AssetModalType>) => void;
  closeAssetModal: () => void;
  addConsoleError: (error: { message: string; source?: string; blockId?: string; objectId?: string }) => void;
  clearConsoleErrors: () => void;
  setSidebarOpen: (open: boolean) => void;

  // Chat Actions
  addMessage: (msg: {
    role: 'user' | 'assistant' | 'system';
    content: string;
    patch?: AIPatchAction;
    isStreaming?: boolean;
    cacheInfo?: AICacheInfo;
  }) => string;
  updateMessage: (id: string, updates: Partial<ChatMessage>) => void;
  clearMessages: () => void;
  setIsGenerating: (generating: boolean) => void;
  setLLMSettings: (settings: Partial<LLMSettings>) => void;
}

const DEFAULT_LLM_SETTINGS: LLMSettings = {
  provider: 'gemini',
  apiKey: '',
  model: '',
  baseUrl: 'https://generativelanguage.googleapis.com',
  temperature: 0.2,
  thinkingLevel: 'auto',
  cacheMode: 'auto',
  cacheTtlMinutes: 60,
  autoExtendCache: true,
  deleteCacheOnExit: false,
};

const getInitialLLMSettings = (): LLMSettings => {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('viventry_llm_settings');
      if (saved) {
        return { ...DEFAULT_LLM_SETTINGS, ...JSON.parse(saved) };
      }
    } catch {
      // ignore error
    }
  }
  return DEFAULT_LLM_SETTINGS;
};

export const useEntryStore = create<EntryStoreState>((set) => ({
  isEntryReady: false,
  isRunning: false,
  currentProject: null,
  scenes: [],
  selectedSceneId: null,
  objects: [],
  selectedObjectId: null,
  workspaceMode: 'block',
  consoleErrors: [],
  lastSyncTime: 0,
  isObjectLibraryOpen: false,
  activeModalType: null,

  messages: [
    {
      id: 'welcome-msg',
      role: 'assistant',
      content:
        '안녕하세요! 엔트리 AI 바이브코딩 IDE에 오신 것을 환영합니다 🚀\n자연어로 원하는 기능이나 블록 동작을 말씀해주시면 실시간으로 블록 코드를 생성/수정해 드립니다.\n예: "점프 기능 추가해줘", "장애물이 오른쪽에서 왼쪽으로 스폰되게 해줘", "스페이스바로 총알 발사"',
      timestamp: Date.now(),
    },
  ],
  isGenerating: false,
  llmSettings: getInitialLLMSettings(),
  sidebarOpen: true,

  setEntryReady: (ready) => set({ isEntryReady: ready }),
  setIsRunning: (running) => set({ isRunning: running }),
  setCurrentProject: (project) =>
    set({
      currentProject: project,
      scenes: project.scenes || [],
      objects: project.objects || [],
      lastSyncTime: Date.now(),
    }),
  setScenes: (scenes) => set({ scenes }),
  setSelectedSceneId: (id) => set({ selectedSceneId: id }),
  setObjects: (objects) => set({ objects }),
  setSelectedObjectId: (id) => set({ selectedObjectId: id }),
  setWorkspaceMode: (mode) => set({ workspaceMode: mode }),
  setObjectLibraryOpen: (open) =>
    set((state) => ({
      isObjectLibraryOpen: open,
      activeModalType: open ? state.activeModalType || 'sprite' : null,
    })),
  openAssetModal: (type) =>
    set({
      activeModalType: type,
      isObjectLibraryOpen: true,
    }),
  closeAssetModal: () =>
    set({
      activeModalType: null,
      isObjectLibraryOpen: false,
    }),

  addConsoleError: (err) =>
    set((state) => ({
      consoleErrors: [
        {
          id: `err-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          timestamp: Date.now(),
          ...err,
        },
        ...state.consoleErrors.slice(0, 49),
      ],
    })),

  clearConsoleErrors: () => set({ consoleErrors: [] }),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),

  addMessage: (msg) => {
    const id = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    set((state) => ({
      messages: [
        ...state.messages,
        {
          id,
          timestamp: Date.now(),
          ...msg,
        },
      ],
    }));
    return id;
  },

  updateMessage: (id, updates) =>
    set((state) => ({
      messages: state.messages.map((m) => (m.id === id ? { ...m, ...updates } : m)),
    })),

  clearMessages: () =>
    set({
      messages: [
        {
          id: `welcome-${Date.now()}`,
          role: 'assistant',
          content: '대화 기록이 초기화되었습니다. 새로운 질문이나 요청을 입력해 주세요!',
          timestamp: Date.now(),
        },
      ],
    }),

  setIsGenerating: (generating) => set({ isGenerating: generating }),
  setLLMSettings: (settings) =>
    set((state) => {
      const nextSettings = { ...state.llmSettings, ...settings };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('viventry_llm_settings', JSON.stringify(nextSettings));
        } catch {
          // ignore
        }
      }
      return { llmSettings: nextSettings };
    }),
}));
