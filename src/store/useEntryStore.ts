import { create } from 'zustand';
import type {
  AgentAction,
  AgentThinkingStep,
  AICacheInfo,
  AIPatchAction,
  AssetModalType,
  ChatMessage,
  ConsoleErrorItem,
  EntryObject,
  EntryProject,
  EntryScene,
  LearningGuide,
  LearningMode,
  LLMSettings,
  ProjectSnapshot,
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
  hasUnsavedChanges: boolean;

  // AI Chat & Vibe-Coding state
  messages: ChatMessage[];
  isGenerating: boolean;
  llmSettings: LLMSettings;
  sidebarOpen: boolean;
  learningMode: LearningMode;
  projectSnapshots: ProjectSnapshot[];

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
  markProjectDirty: () => void;
  markProjectClean: () => void;
  setLearningMode: (mode: LearningMode) => void;
  pushProjectSnapshot: (snapshot: Omit<ProjectSnapshot, 'id' | 'timestamp'>) => string;
  getProjectSnapshot: (id: string) => ProjectSnapshot | undefined;
  removeProjectSnapshot: (id: string) => void;
  clearProjectSnapshots: () => void;

  // Chat Actions
  addMessage: (msg: {
    role: 'user' | 'assistant' | 'system';
    content: string;
    patch?: AIPatchAction;
    isStreaming?: boolean;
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
      const saved =
        localStorage.getItem('vibentry_llm_settings') ||
        localStorage.getItem('viventry_llm_settings');
      if (saved) {
        return { ...DEFAULT_LLM_SETTINGS, ...JSON.parse(saved) };
      }
    } catch {
      // ignore error
    }
  }
  return DEFAULT_LLM_SETTINGS;
};

const getInitialLearningMode = (): LearningMode => {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('vibentry_learning_mode');
      if (saved === 'learn' || saved === 'scaffold' || saved === 'debug') {
        return saved;
      }
    } catch {
      // ignore error
    }
  }
  return 'learn';
};

const MAX_PROJECT_SNAPSHOTS = 10;

function syncDesktopDirtyFlag(dirty: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    (
      window as unknown as {
        vibentryDesktop?: { setDirtyState?: (dirty: boolean) => void };
      }
    ).vibentryDesktop?.setDirtyState?.(dirty);
  } catch {
    // ignore IPC errors in headless/web contexts
  }
}

export const useEntryStore = create<EntryStoreState>((set, get) => ({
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
  hasUnsavedChanges: false,

  messages: [
    {
      id: 'welcome-msg',
      role: 'assistant',
      content:
        '안녕! 나는 너의 **Vibentry 코딩 도우미**야.\n만들고 싶은 작품이나 궁금한 알고리즘을 말로 들려주면, 블록을 함께 만들고 **왜 그렇게 움직이는지** 차근차근 설명해 줄게!\n아래 시작 카드를 눌러 바로 체험해 보자.',
      timestamp: Date.now(),
    },
  ],
  isGenerating: false,
  llmSettings: getInitialLLMSettings(),
  sidebarOpen: true,
  learningMode: getInitialLearningMode(),
  projectSnapshots: [],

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
  markProjectDirty: () => {
    if (!get().hasUnsavedChanges) {
      set({ hasUnsavedChanges: true });
    }
    syncDesktopDirtyFlag(true);
  },
  markProjectClean: () => {
    if (get().hasUnsavedChanges) {
      set({ hasUnsavedChanges: false });
    }
    syncDesktopDirtyFlag(false);
  },
  setLearningMode: (mode) => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('vibentry_learning_mode', mode);
      } catch {
        // ignore
      }
    }
    set({ learningMode: mode });
  },

  pushProjectSnapshot: (snapshot) => {
    const id = `snap-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    let clonedProject: EntryProject;
    try {
      clonedProject = JSON.parse(JSON.stringify(snapshot.project)) as EntryProject;
    } catch {
      clonedProject = { ...snapshot.project };
    }
    const nextSnapshot: ProjectSnapshot = {
      id,
      timestamp: Date.now(),
      summary: snapshot.summary,
      project: clonedProject,
      selectedSceneId: snapshot.selectedSceneId,
      selectedObjectId: snapshot.selectedObjectId,
      ...(snapshot.messageId ? { messageId: snapshot.messageId } : {}),
    };
    set((state) => ({
      projectSnapshots: [...state.projectSnapshots, nextSnapshot].slice(-MAX_PROJECT_SNAPSHOTS),
    }));
    return id;
  },

  getProjectSnapshot: (id) => {
    return get().projectSnapshots.find((s) => s.id === id);
  },

  removeProjectSnapshot: (id) =>
    set((state) => ({
      projectSnapshots: state.projectSnapshots.filter((s) => s.id !== id),
    })),

  clearProjectSnapshots: () => set({ projectSnapshots: [] }),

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
          content: '대화를 새로 시작했어! 아래 시작 카드를 고르거나 만들고 싶은 작품을 자유롭게 말해 보자.',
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
          localStorage.setItem('vibentry_llm_settings', JSON.stringify(nextSettings));
        } catch {
          // ignore
        }
      }
      return { llmSettings: nextSettings };
    }),
}));
