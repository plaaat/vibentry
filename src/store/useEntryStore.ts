import { create } from 'zustand';
import type {
  AIPatchAction,
  ChatMessage,
  ConsoleErrorItem,
  EntryObject,
  EntryProject,
  LLMSettings,
} from '../types/entry';

interface EntryStoreState {
  // Engine & Workspace state
  isEntryReady: boolean;
  isRunning: boolean;
  currentProject: EntryProject | null;
  objects: EntryObject[];
  selectedObjectId: string | null;
  workspaceMode: 'block' | 'python';
  consoleErrors: ConsoleErrorItem[];
  lastSyncTime: number;

  // AI Chat & Vibe-Coding state
  messages: ChatMessage[];
  isGenerating: boolean;
  llmSettings: LLMSettings;
  sidebarOpen: boolean;

  // Actions
  setEntryReady: (ready: boolean) => void;
  setIsRunning: (running: boolean) => void;
  setCurrentProject: (project: EntryProject) => void;
  setObjects: (objects: EntryObject[]) => void;
  setSelectedObjectId: (id: string | null) => void;
  setWorkspaceMode: (mode: 'block' | 'python') => void;
  addConsoleError: (error: { message: string; source?: string; blockId?: string; objectId?: string }) => void;
  clearConsoleErrors: () => void;
  setSidebarOpen: (open: boolean) => void;

  // Chat Actions
  addMessage: (msg: {
    role: 'user' | 'assistant' | 'system';
    content: string;
    patch?: AIPatchAction;
    isStreaming?: boolean;
  }) => string;
  updateMessage: (id: string, updates: Partial<ChatMessage>) => void;
  clearMessages: () => void;
  setIsGenerating: (generating: boolean) => void;
  setLLMSettings: (settings: Partial<LLMSettings>) => void;
}

const DEFAULT_LLM_SETTINGS: LLMSettings = {
  provider: 'gemini',
  apiKey: '',
  model: 'gemini-2.5-flash',
  baseUrl: 'https://generativelanguage.googleapis.com',
  temperature: 0.2,
};

export const useEntryStore = create<EntryStoreState>((set) => ({
  isEntryReady: false,
  isRunning: false,
  currentProject: null,
  objects: [],
  selectedObjectId: null,
  workspaceMode: 'block',
  consoleErrors: [],
  lastSyncTime: 0,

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
  llmSettings: DEFAULT_LLM_SETTINGS,
  sidebarOpen: true,

  setEntryReady: (ready) => set({ isEntryReady: ready }),
  setIsRunning: (running) => set({ isRunning: running }),
  setCurrentProject: (project) =>
    set({
      currentProject: project,
      objects: project.objects || [],
      lastSyncTime: Date.now(),
    }),
  setObjects: (objects) => set({ objects }),
  setSelectedObjectId: (id) => set({ selectedObjectId: id }),
  setWorkspaceMode: (mode) => set({ workspaceMode: mode }),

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
    set((state) => ({
      llmSettings: { ...state.llmSettings, ...settings },
    })),
}));
