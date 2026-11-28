import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Send,
  Sparkles,
  Bot,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  Zap,
  RotateCcw,
  RefreshCw,
  Loader2,
  Trash2,
  Layers,
  Search,
  ChevronDown,
  ChevronUp,
  X,
  Copy,
  Check,
  ArrowUp,
  Gamepad2,
  Star,
  Shield,
  Timer,
  BookOpen,
  Compass,
  Lightbulb,
  Puzzle,
  Target,
  Undo2,
  Wrench,
  Info,
  ExternalLink,
  Scale,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import {
  sendChatMessageToLLM,
  DEFAULT_PROVIDER_MODELS,
  fetchAvailableModels,
  stripJsonCodeBlocks,
  parseThinkingStream,
} from '../lib/llmClient';
import {
  clearAICacheStorage,
  getCacheStats,
  listGeminiCachedContents,
  updateGeminiCacheTtl,
  deleteGeminiCachedContent,
  deleteAllVibentryCaches,
  uploadFileToGemini,
  type CacheStatsSummary,
  type GeminiCachedContent,
} from '../lib/cacheManager';
import { syncEngine } from '../lib/syncEngine';
import { LEARNING_MODE_META } from '../lib/systemPrompt';
import type {
  AgentThinkingStep,
  AIPatchAction,
  ChatMessage,
  LearningGuide,
  LearningMode,
  LLMProvider,
  ThinkingLevel,
} from '../types/entry';
import {
  OFFICIAL_CATEGORIES,
  loadOfficialSpriteCatalog,
  searchOfficialCatalog,
  getOfficialSpriteThumbUrl,
  type EntryOfficialSprite,
} from '../lib/entryOfficialCatalog';

/**
 * Cleanly formats inline markdown (**bold**, `code`) into React elements
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-zinc-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-zinc-100 text-zinc-800 font-mono text-[11px] border border-zinc-200/70"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

/**
 * Renders assistant prose cleanly (headings, bullet lists, paragraphs) without leaking raw ** or ---
 */
function renderFormattedMarkdown(rawText: string): React.ReactNode {
  if (!rawText) return null;
  const cleaned = rawText
    .replace(/💭\s*\*\*\[AI 추론[^\]]*\]\*\*[\s\S]*?(?:\n---\n|$)/gi, '')
    .replace(/^\s*---+\s*$/gm, '')
    .replace(/^[⚡🌟✅]\s*/gm, '')
    .trim();

  if (!cleaned) return null;

  const lines = cleaned.split('\n');
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-zinc-700">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;

        // Bullet list line
        if (/^[-*•]\s+/.test(trimmed)) {
          const itemText = trimmed.replace(/^[-*•]\s+/, '');
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-2 w-1 h-1 rounded-full bg-zinc-400 shrink-0" />
              <span className="flex-1">{renderInlineMarkdown(itemText)}</span>
            </div>
          );
        }

        // Heading line
        if (/^#{1,3}\s+/.test(trimmed)) {
          const headingText = trimmed.replace(/^#{1,3}\s+/, '');
          return (
            <div key={i} className="font-semibold text-zinc-900 text-[13px] pt-1">
              {renderInlineMarkdown(headingText)}
            </div>
          );
        }

        return <p key={i}>{renderInlineMarkdown(trimmed)}</p>;
      })}
    </div>
  );
}

// Helper to normalize thinking steps from either msg.thinkingSteps or <thinking> tags
interface ParsedThinking {
  rawThinking: string;
  cleanedContent: string;
  steps: Array<{ title: string; detail: string }>;
}

function extractThinking(msg: ChatMessage): ParsedThinking {
  const content = msg.content || '';
  const match = content.match(/<think(?:ing)?>([\s\S]*?)(?:<\/think(?:ing)?>|$)/i);
  const rawThinking = msg.thinking || (match ? match[1].trim() : '');
  const cleanedContent = content.replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '').trim();

  if (msg.thinkingSteps && msg.thinkingSteps.length > 0) {
    return {
      rawThinking,
      cleanedContent,
      steps: msg.thinkingSteps.map((s: AgentThinkingStep) => ({
        title: s.title,
        detail: s.content,
      })),
    };
  }

  const steps: Array<{ title: string; detail: string }> = [];
  if (rawThinking) {
    const parsed = parseThinkingStream(`<thinking>${rawThinking}</thinking>`).thinkingSteps;
    for (const s of parsed) {
      steps.push({ title: s.title, detail: s.content });
    }
  }

  if (steps.length === 0 && msg.patch?.summary) {
    steps.push({
      title: '1. 요구사항 분석',
      detail: `요청 의도: ${msg.patch.summary}`,
    });
    steps.push({
      title: '2. 블록 설계 및 점검',
      detail: '엔트리 블록 규칙과 안전 영역 배치 점검 통과',
    });
    steps.push({
      title: '3. 실행 계획',
      detail: '작업 공간 오브젝트에 블록을 알맞게 연결',
    });
  }

  return { rawThinking, cleanedContent, steps };
}

const STARTER_CARDS: Array<{
  id: string;
  badge: string;
  mode: LearningMode;
  title: string;
  description: string;
  prompt: string;
  cardClass: string;
  badgeClass: string;
}> = [
  {
    id: 'starter-pattern',
    badge: '[순차·반복]',
    mode: 'learn',
    title: '규칙적인 도형을 그리는 알고리즘 원리 배우기',
    description: '이동과 회전 각도를 반복해 정사각형·정삼각형을 그리는 원리를 살펴봐요.',
    prompt: '붓으로 규칙적인 정사각형 도형을 그리는 알고리즘 원리 알려줘',
    cardClass: 'border-sky-200/90 bg-sky-50/50 hover:bg-sky-50 hover:border-sky-300',
    badgeClass: 'bg-sky-100 text-sky-700 border-sky-200',
  },
  {
    id: 'starter-quiz',
    badge: '[선택·변수]',
    mode: 'scaffold',
    title: '정답에 따라 반응하는 퀴즈 게임 뼈대 만들기',
    description: '배경·제목·점수 변수는 AI가 준비하고, 정답 조건 블록은 내가 직접 채워요.',
    prompt: '정답에 따라 점수 변수가 올라가는 퀴즈 게임 뼈대 만들어줘',
    cardClass: 'border-emerald-200/90 bg-emerald-50/50 hover:bg-emerald-50 hover:border-emerald-300',
    badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  },
  {
    id: 'starter-debug',
    badge: '[디버깅·문제해결]',
    mode: 'debug',
    title: '내 프로젝트 블록의 오류 찾아 고치기',
    description: '내 블록을 바로 덮어쓰지 않고, 문제 원인과 단계별 힌트를 알려줘요.',
    prompt: '내 프로젝트 블록의 오류 찾아 고치기 힌트 알려줘',
    cardClass: 'border-amber-200/90 bg-amber-50/50 hover:bg-amber-50 hover:border-amber-300',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
  },
];

function getConceptBadgeClass(concept: string): string {
  const c = concept.trim();
  if (c.includes('순차')) return 'bg-sky-50 text-sky-700 border-sky-200';
  if (c.includes('반복')) return 'bg-violet-50 text-violet-700 border-violet-200';
  if (c.includes('선택')) return 'bg-amber-50 text-amber-700 border-amber-200';
  if (c.includes('변수')) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (c.includes('신호')) return 'bg-rose-50 text-rose-700 border-rose-200';
  if (c.includes('디버깅')) return 'bg-orange-50 text-orange-700 border-orange-200';
  return 'bg-zinc-100 text-zinc-700 border-zinc-200';
}

const LearningGuideCard: React.FC<{ guide: LearningGuide }> = ({ guide }) => {
  return (
    <div className="rounded-xl border border-indigo-200/80 bg-gradient-to-b from-indigo-50/60 to-white p-3 flex flex-col gap-2.5 shadow-2xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <div className="w-5 h-5 rounded-md bg-indigo-100 border border-indigo-200 flex items-center justify-center text-indigo-700">
            <BookOpen className="w-3 h-3" />
          </div>
          <span className="text-xs font-semibold text-indigo-950">알고리즘 풀이 노트</span>
        </div>

        {guide.concepts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {guide.concepts.map((concept, cIdx) => (
              <span
                key={`${concept}-${cIdx}`}
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getConceptBadgeClass(
                  concept
                )}`}
              >
                {concept}
              </span>
            ))}
          </div>
        )}
      </div>

      {guide.algorithmSteps.length > 0 && (
        <div className="bg-white/90 rounded-lg border border-indigo-100 p-2.5 flex flex-col gap-1.5">
          <div className="text-[11px] font-semibold text-zinc-700">차근차근 알고리즘 순서</div>
          <ol className="space-y-1">
            {guide.algorithmSteps.map((step, idx) => (
              <li key={idx} className="flex items-start gap-2 text-[12px] leading-relaxed text-zinc-700">
                <span className="w-4 h-4 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  {idx + 1}
                </span>
                <span className="flex-1">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {guide.whyThisWorks && (
        <div className="rounded-lg bg-amber-50/70 border border-amber-200/70 p-2.5 flex items-start gap-2">
          <Lightbulb className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-[11.5px] leading-relaxed text-zinc-700">
            <span className="font-semibold text-amber-900 block mb-0.5">왜 이렇게 동작할까요?</span>
            <span>{guide.whyThisWorks}</span>
          </div>
        </div>
      )}

      {guide.tryYourselfMission && (
        <div className="rounded-lg bg-emerald-50/70 border border-emerald-200/80 p-2.5 flex items-start gap-2">
          <Target className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
          <div className="text-[11.5px] leading-relaxed text-emerald-950">
            <span className="font-semibold text-emerald-800 block mb-0.5">🎯 직접 바꿔보기 미션</span>
            <span>{guide.tryYourselfMission}</span>
          </div>
        </div>
      )}
    </div>
  );
};

export const ChatPanel: React.FC = () => {
  const {
    messages,
    isGenerating,
    llmSettings,
    currentProject,
    selectedObjectId,
    scenes,
    selectedSceneId,
    consoleErrors,
    learningMode,
    setLearningMode,
    addMessage,
    updateMessage,
    setIsGenerating,
    setLLMSettings,
    clearMessages,
  } = useEntryStore();

  const [inputText, setInputText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [collapsedThinkingMap, setCollapsedThinkingMap] = useState<Record<string, boolean>>({});
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);

  const [availableModels, setAvailableModels] = useState<string[]>(
    () => DEFAULT_PROVIDER_MODELS[llmSettings?.provider || 'gemini'] || []
  );
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [modelFetchStatus, setModelFetchStatus] = useState<{ success: boolean; message: string } | null>(null);
  const [isCustomModelInput, setIsCustomModelInput] = useState(false);
  const [cacheStats, setCacheStats] = useState<CacheStatsSummary>({
    storageEntryCount: 0,
    cacheHits: 0,
    totalSavedTokens: 0,
    lastHitType: 'none',
    activeCaches: [],
  });

  const [serverCaches, setServerCaches] = useState<GeminiCachedContent[]>([]);
  const [isLoadingServerCaches, setIsLoadingServerCaches] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [serverCacheMsg, setServerCacheMsg] = useState<{ success: boolean; message: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Official Sprite Switcher State
  const [switcherTarget, setSwitcherTarget] = useState<{
    idOrName: string;
    displayName: string;
  } | null>(null);
  const [catalogSprites, setCatalogSprites] = useState<EntryOfficialSprite[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogCategory, setCatalogCategory] = useState('all');
  const [toastNotification, setToastNotification] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Active object and scene names for Context Pill Bar
  const activeObject = currentProject?.objects?.find((o) => o.id === selectedObjectId);
  const activeObjectName = activeObject?.name || '엔트리봇';

  const activeScene =
    scenes?.find((s) => s.id === selectedSceneId) ||
    currentProject?.scenes?.find((s) => s.id === selectedSceneId) ||
    currentProject?.scenes?.[0];
  const activeSceneName = activeScene?.name || '장면 1';

  const variablesList = currentProject?.variables || [];

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isGenerating]);

  // Handle inserting context badges into prompt
  const handleInsertContextPill = (textToInsert: string) => {
    setInputText((prev) => {
      const next = prev.trim() ? `${prev.trim()} ${textToInsert}` : textToInsert;
      return next;
    });
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
  };

  // Auto-expand textarea
  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
    }
  };

  const toggleThinkingCollapse = (msgId: string) => {
    setCollapsedThinkingMap((prev) => ({
      ...prev,
      [msgId]: !prev[msgId],
    }));
  };

  const handleCopyCode = (id: string, code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCodeId(id);
    setTimeout(() => setCopiedCodeId(null), 1500);
  };

  const refreshCacheStats = useCallback(async () => {
    try {
      const stats = await getCacheStats();
      setCacheStats(stats);
    } catch {
      // ignore
    }
  }, []);

  const refreshServerCaches = useCallback(async () => {
    if (!llmSettings.apiKey.trim() || llmSettings.provider !== 'gemini') {
      setServerCaches([]);
      return;
    }
    setIsLoadingServerCaches(true);
    try {
      const list = await listGeminiCachedContents(llmSettings.apiKey);
      setServerCaches(list);
    } catch {
      // ignore
    } finally {
      setIsLoadingServerCaches(false);
    }
  }, [llmSettings.apiKey, llmSettings.provider]);

  const handleProviderChange = (newProvider: LLMProvider) => {
    const defaultModels = DEFAULT_PROVIDER_MODELS[newProvider] || [];
    const topModel = defaultModels[0] || '';
    setAvailableModels(defaultModels);
    setModelFetchStatus(null);
    setIsCustomModelInput(false);
    setLLMSettings({
      provider: newProvider,
      model: topModel,
    });
  };

  const handleFetchModels = useCallback(
    async (forceRefresh = false, silent = false) => {
      if (llmSettings.provider === 'mock') {
        setAvailableModels(DEFAULT_PROVIDER_MODELS.mock);
        return;
      }

      if (llmSettings.provider !== 'ollama' && !llmSettings.apiKey.trim()) {
        if (!silent) {
          setModelFetchStatus({
            success: false,
            message: 'API Key를 먼저 입력해 주세요.',
          });
        }
        return;
      }

      setIsFetchingModels(true);
      if (!silent) {
        setModelFetchStatus(null);
      }

      try {
        const models = await fetchAvailableModels(llmSettings, forceRefresh);
        setAvailableModels(models);
        if (models.length > 0) {
          setIsCustomModelInput(false);
          const currentModel = useEntryStore.getState().llmSettings.model;
          if (!currentModel || !models.includes(currentModel)) {
            setLLMSettings({ model: models[0] });
          }
          setModelFetchStatus({
            success: true,
            message: `✓ ${models.length}개의 사용 가능한 모델을 불러왔습니다.`,
          });
        } else {
          setModelFetchStatus({
            success: false,
            message: '사용 가능한 모델을 찾지 못했습니다. 모델명을 직접 입력해 주세요.',
          });
        }
      } catch (err: any) {
        setModelFetchStatus({
          success: false,
          message: `모델 목록 조회 실패: ${err.message || err}`,
        });
      } finally {
        setIsFetchingModels(false);
      }
    },
    [llmSettings, setLLMSettings]
  );

  // Auto-fetch available models when API key or provider changes (debounced)
  useEffect(() => {
    if (llmSettings.provider === 'mock') {
      setAvailableModels(DEFAULT_PROVIDER_MODELS.mock);
      return;
    }

    const trimmedKey = llmSettings.apiKey.trim();
    if (llmSettings.provider !== 'ollama' && trimmedKey.length < 10) {
      return;
    }

    const timer = setTimeout(() => {
      handleFetchModels(false, true);
    }, 450);

    return () => clearTimeout(timer);
  }, [llmSettings.provider, llmSettings.apiKey, llmSettings.baseUrl, handleFetchModels]);

  const handleClearCache = async () => {
    await clearAICacheStorage();
    await refreshCacheStats();
    setModelFetchStatus({
      success: true,
      message: '✓ 브라우저 캐시 스토리지를 초기화했습니다.',
    });
  };

  const handleExtendServerCacheTtl = async (cacheName: string) => {
    if (!llmSettings.apiKey.trim()) return;
    try {
      await updateGeminiCacheTtl(llmSettings.apiKey, cacheName, 3600);
      setServerCacheMsg({ success: true, message: 'TTL이 1시간 연장되었습니다.' });
      await refreshServerCaches();
    } catch (err: any) {
      setServerCacheMsg({ success: false, message: err.message || 'TTL 연장 실패' });
    }
  };

  const handleDeleteServerCache = async (cacheName: string) => {
    if (!llmSettings.apiKey.trim()) return;
    try {
      await deleteGeminiCachedContent(llmSettings.apiKey, cacheName);
      setServerCacheMsg({ success: true, message: '서버 캐시가 삭제되어 스토리지 보관비 청구가 중단되었습니다.' });
      await refreshServerCaches();
      await refreshCacheStats();
    } catch (err: any) {
      setServerCacheMsg({ success: false, message: err.message || '캐시 삭제 실패' });
    }
  };

  const handleDeleteAllServerCaches = async () => {
    if (!llmSettings.apiKey.trim()) return;
    try {
      const count = await deleteAllVibentryCaches(llmSettings.apiKey);
      setServerCacheMsg({ success: true, message: `${count}개의 서버 캐시가 안전하게 회수/삭제되었습니다.` });
      await refreshServerCaches();
      await refreshCacheStats();
    } catch (err: any) {
      setServerCacheMsg({ success: false, message: err.message || '캐시 삭제 실패' });
    }
  };

  const handleUploadReferenceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !llmSettings.apiKey.trim()) return;
    setIsUploadingFile(true);
    setServerCacheMsg(null);
    try {
      const ref = await uploadFileToGemini(
        llmSettings.apiKey,
        file,
        file.name,
        file.type || 'text/plain'
      );
      const existing = llmSettings.referenceFiles || [];
      setLLMSettings({
        referenceFiles: [...existing, ref],
      });
      setServerCacheMsg({ success: true, message: `참고 파일 '${file.name}'이 Gemini Files API에 업로드되었습니다.` });
    } catch (err: any) {
      setServerCacheMsg({ success: false, message: err.message || '파일 업로드 실패' });
    } finally {
      setIsUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveReferenceFile = (name: string) => {
    const existing = llmSettings.referenceFiles || [];
    setLLMSettings({
      referenceFiles: existing.filter((f) => f.name !== name),
    });
  };

  // Stop / Cancel in-flight request
  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  };

  // Handle Send
  const handleSendMessage = async (customPrompt?: string, overrideMode?: LearningMode) => {
    const textToSend = customPrompt || inputText.trim();
    if (!textToSend || isGenerating) return;

    const activeMode: LearningMode = overrideMode || learningMode;

    if (!customPrompt) {
      setInputText('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }

    // Build trimmed multi-turn history BEFORE appending current turn placeholders
    const history = useEntryStore
      .getState()
      .messages.filter((m) => {
        if (m.role !== 'user' && m.role !== 'assistant') return false;
        if (m.id === 'welcome-msg' || m.id.startsWith('welcome-')) return false;
        if (m.isStreaming) return false;
        const trimmed = (m.content || '').trim();
        if (!trimmed) return false;
        if (
          trimmed === '요구사항을 분석하고 블록을 설계하고 있습니다...' ||
          trimmed === '블록 코드를 설계하고 있습니다...'
        ) {
          return false;
        }
        if (
          trimmed.startsWith('오류가 발생했습니다:') ||
          trimmed === '요청이 사용자에 의해 취소되었습니다.' ||
          (trimmed.startsWith('⚠️') && !m.patch)
        ) {
          return false;
        }
        return true;
      })
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content:
          m.role === 'user'
            ? m.content.trim()
            : stripJsonCodeBlocks(m.content, m.patch?.summary).trim(),
      }))
      .filter((m) => m.content.length > 0)
      .slice(-6);

    // 1. Add User Message
    addMessage({
      role: 'user',
      content: textToSend,
    });

    // 2. Add Assistant streaming placeholder
    const assistantMsgId = addMessage({
      role: 'assistant',
      content: '요구사항을 분석하고 블록을 설계하고 있습니다...',
      thinkingSteps: [
        { title: '1. 요구사항 분석', content: '요청과 현재 블록 상태를 차근차근 살피는 중...', status: 'in_progress' },
      ],
      learningMode: activeMode,
      isStreaming: true,
    });

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);

    try {
      const currentAST = syncEngine.syncFromGUI() || currentProject;

      const result = await sendChatMessageToLLM(
        textToSend,
        llmSettings,
        {
          project: currentAST,
          selectedObjectId,
          recentErrors: consoleErrors.slice(0, 5),
          history,
          signal: controller.signal,
          learningMode: activeMode,
        },
        (chunk) => {
          const parsed = parseThinkingStream(chunk);
          updateMessage(assistantMsgId, {
            content: stripJsonCodeBlocks(chunk) || '블록을 알맞게 배치하고 있어요...',
            thinking: parsed.thinking || undefined,
            thinkingSteps: parsed.thinkingSteps.length > 0 ? parsed.thinkingSteps : undefined,
          });
        },
        {
          history,
          signal: controller.signal,
          learningMode: activeMode,
          onStatus: (status) => {
            updateMessage(assistantMsgId, { statusText: status });
          },
        }
      );

      if (result.cancelled || controller.signal.aborted) {
        updateMessage(assistantMsgId, {
          content: result.content || '요청이 사용자에 의해 취소되었습니다.',
          patch: undefined,
          patchApplied: false,
          patchError: undefined,
          thinkingSteps: undefined,
          statusText: undefined,
          isStreaming: false,
        });
        return;
      }

      // In debug coach mode, do NOT overwrite student's blocks automatically
      let applied = false;
      let patchError: string | undefined;
      let snapshotId: string | undefined;
      let requiresManualApply = false;

      if (result.patch) {
        if (activeMode === 'debug') {
          applied = false;
          requiresManualApply = true;
        } else {
          const res = syncEngine.applyAIPatch(result.patch, { messageId: assistantMsgId });
          applied = res.success;
          snapshotId = res.snapshotId;
          if (!res.success) {
            patchError = res.error || '작업 공간에 적용하지 못했어요.';
          }
        }
      }

      updateMessage(assistantMsgId, {
        content: result.content || '설명을 완성했어요.',
        patch: result.patch,
        patchApplied: applied,
        patchError,
        snapshotId,
        reverted: false,
        requiresManualApply,
        learningGuide: result.learningGuide || result.patch?.learningGuide,
        learningMode: activeMode,
        repairAttempts: result.repairAttempts,
        statusText: undefined,
        cacheInfo: result.cacheInfo,
        thinking: result.thinking,
        thinkingSteps: result.thinkingSteps,
        actions: result.actions,
        isStreaming: false,
      });
      await refreshCacheStats();
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        updateMessage(assistantMsgId, {
          content: '요청이 사용자에 의해 취소되었습니다.',
          thinkingSteps: undefined,
          statusText: undefined,
          isStreaming: false,
        });
      } else {
        updateMessage(assistantMsgId, {
          content: `오류가 발생했습니다: ${err?.message || err}`,
          thinkingSteps: undefined,
          statusText: undefined,
          isStreaming: false,
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  // Apply (or re-apply) a patch manually with pre-patch snapshot
  const handleApplyPatch = (msgId: string, patch: AIPatchAction) => {
    const res = syncEngine.applyAIPatch(patch, { messageId: msgId });
    if (res.success) {
      updateMessage(msgId, {
        patchApplied: true,
        reverted: false,
        snapshotId: res.snapshotId,
        requiresManualApply: false,
        patchError: undefined,
      });
    } else {
      updateMessage(msgId, {
        patchApplied: false,
        patchError: res.error || '작업 공간에 적용하지 못했어요.',
      });
    }
  };

  // 1-click Undo to restore pre-patch snapshot
  const handleUndoPatch = (msgId: string, snapshotId: string) => {
    const res = syncEngine.restoreSnapshot(snapshotId);
    if (res.success) {
      updateMessage(msgId, {
        patchApplied: false,
        reverted: true,
        snapshotId: undefined,
        patchError: undefined,
      });
    } else {
      updateMessage(msgId, {
        patchError: res.error || '이전 상태로 되돌리지 못했어요.',
      });
    }
  };

  const handleOpenSpriteSwitcher = async (idOrName: string, displayName: string) => {
    setSwitcherTarget({ idOrName, displayName });
    setCatalogQuery('');
    setCatalogCategory('all');
    setToastNotification(null);

    if (catalogSprites.length === 0) {
      setIsLoadingCatalog(true);
      try {
        const data = await loadOfficialSpriteCatalog();
        setCatalogSprites(data);
      } catch (err) {
        console.warn('Failed to load official sprites:', err);
      } finally {
        setIsLoadingCatalog(false);
      }
    }
  };

  const handleSelectOfficialSprite = async (sprite: EntryOfficialSprite) => {
    if (!switcherTarget) return;
    try {
      const success = await syncEngine.replaceObjectSprite(switcherTarget.idOrName, sprite.id);
      if (success) {
        setToastNotification(`✓ '${switcherTarget.displayName}'의 모양이 '${sprite.name}'(으)로 변경되었습니다.`);
        setTimeout(() => {
          setSwitcherTarget(null);
          setToastNotification(null);
        }, 1200);
      } else {
        setToastNotification('스프라이트 교체에 실패했습니다.');
      }
    } catch (err: any) {
      setToastNotification(`오류: ${err.message || err}`);
    }
  };

  const filteredSprites = useMemo(() => {
    if (!catalogSprites || catalogSprites.length === 0) return [];
    return searchOfficialCatalog(catalogSprites, catalogQuery, catalogCategory).slice(0, 60);
  }, [catalogSprites, catalogQuery, catalogCategory]);

  // Helper to resolve an object ID to a human-readable object name
  const resolveObjectDisplayName = useCallback(
    (idOrName: string) => {
      const found = currentProject?.objects?.find(
        (o) => o.id === idOrName || o.name === idOrName
      );
      return found?.name || idOrName;
    },
    [currentProject?.objects]
  );

  const quickPrompts = [
    { icon: ArrowUp, label: '점프 기능 추가', prompt: '스페이스바를 누르면 엔트리봇이 점프했다가 착지하는 블록 스크립트 작성해줘' },
    { icon: Gamepad2, label: '방향키 4방향 조작', prompt: '상/하/좌/우 화살표 방향키를 누르면 엔트리봇이 그 방향으로 이동하게 해줘' },
    { icon: Star, label: '황금 별 아이템', prompt: '엔트리봇에 닿으면 무작위 위치로 이동하는 황금 별 아이템 오브젝트를 추가해줘' },
    { icon: Shield, label: '장애물 왼쪽 이동', prompt: '오른쪽에서 왼쪽으로 무한히 다가오는 장애물 오브젝트를 새로 추가해줘' },
    { icon: Timer, label: '점수 변수 & 클릭', prompt: '점수 변수를 만들고 오브젝트를 클릭하면 점수가 1점씩 올라가게 해줘' },
  ];

  const isDemoMode =
    llmSettings.provider === 'mock' ||
    (!llmSettings.apiKey.trim() && llmSettings.provider !== 'ollama');
  const hasUserMessages = messages.some((m) => m.role === 'user');
  const activeModeMeta = LEARNING_MODE_META[learningMode] || LEARNING_MODE_META.learn;

  const learningModes: Array<{
    id: LearningMode;
    icon: React.ComponentType<{ className?: string }>;
    label: string;
  }> = [
    { id: 'learn', icon: Search, label: '🔍 원리 배우기' },
    { id: 'scaffold', icon: Puzzle, label: '🧩 뼈대 만들기' },
    { id: 'debug', icon: Compass, label: '🧭 디버깅 코치' },
  ];

  return (
    <div
      data-testid="chat-panel"
      className="flex flex-col h-full w-full bg-white border-l border-zinc-200 text-zinc-900 overflow-hidden select-none relative font-sans"
    >
      {/* Studio Panel Header (44px) */}
      <div className="h-11 px-3.5 border-b border-zinc-200 flex items-center justify-between gap-2 bg-white flex-shrink-0 z-10">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" />
          <h2 className="text-[13px] font-semibold text-zinc-900 tracking-tight truncate">
            AI 코딩 도우미
          </h2>
          <button
            type="button"
            onClick={() => {
              const next = !showSettings;
              setShowSettings(next);
              if (next) {
                refreshCacheStats();
                refreshServerCaches();
              }
            }}
            data-testid="connection-status-badge"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors truncate max-w-[185px] cursor-pointer ${
              isDemoMode
                ? 'bg-amber-50 hover:bg-amber-100/80 text-amber-800 border-amber-200'
                : 'bg-emerald-50 hover:bg-emerald-100/80 text-emerald-700 border-emerald-200'
            }`}
            title="AI 연결 상태 (클릭하여 설정 열기)"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isDemoMode ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
            />
            <span className="truncate">
              {isDemoMode ? '체험 모드 · API 키 없이 실행 중' : '실시간 AI 연결됨'}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => {
              abortControllerRef.current?.abort();
              clearMessages();
            }}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            title="대화 초기화"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              const next = !showSettings;
              setShowSettings(next);
              if (next) {
                refreshCacheStats();
                refreshServerCaches();
              }
            }}
            className={`p-1.5 rounded-md transition-colors cursor-pointer ${
              showSettings
                ? 'bg-zinc-100 text-zinc-900'
                : 'text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100'
            }`}
            title="교사/고급 설정"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 3 Learning Modes Selector Bar */}
      <div className="px-3 py-2 border-b border-zinc-200/90 bg-zinc-50/70 flex flex-col gap-1.5 flex-shrink-0 z-10">
        <div className="grid grid-cols-3 gap-1 bg-zinc-200/60 p-0.5 rounded-lg">
          {learningModes.map((modeItem) => {
            const isActive = learningMode === modeItem.id;
            return (
              <button
                key={modeItem.id}
                type="button"
                data-testid={`mode-btn-${modeItem.id}`}
                aria-pressed={isActive}
                onClick={() => setLearningMode(modeItem.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer truncate ${
                  isActive
                    ? 'bg-white text-zinc-900 shadow-2xs border border-zinc-200/80'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {modeItem.label}
              </button>
            );
          })}
        </div>
        <div className="text-[11px] text-zinc-500 px-0.5 leading-snug">
          {activeModeMeta.shortDesc}
        </div>
      </div>

      {/* Slim Context Reference Strip */}
      <div className="px-3.5 py-1.5 border-b border-zinc-200/80 bg-white flex items-center gap-1.5 overflow-x-auto scrollbar-none text-[11px] select-none flex-shrink-0 z-10">
        <button
          type="button"
          onClick={() => handleInsertContextPill(`@${activeObjectName} `)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-50 hover:bg-zinc-100 text-zinc-700 border border-zinc-200 transition-colors cursor-pointer font-medium shrink-0"
          title="클릭하여 내 캐릭터 이름 넣기"
        >
          <Bot className="w-3 h-3 text-zinc-500" />
          <span>@{activeObjectName}</span>
        </button>

        <button
          type="button"
          onClick={() => handleInsertContextPill(`#${activeSceneName} `)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-50 hover:bg-zinc-100 text-zinc-600 border border-zinc-200 transition-colors cursor-pointer shrink-0"
          title="클릭하여 장면 이름 넣기"
        >
          <Layers className="w-3 h-3 text-zinc-400" />
          <span>#{activeSceneName}</span>
        </button>

        {variablesList.slice(0, 3).map((v) => (
          <button
            key={v.id || v.name}
            type="button"
            onClick={() => handleInsertContextPill(`변수 '${v.name}' `)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100/80 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200/60 transition-colors cursor-pointer text-[10px] shrink-0"
            title={`클릭하여 변수 '${v.name}' 넣기`}
          >
            <span>{v.name}</span>
          </button>
        ))}

        {consoleErrors.length > 0 && (
          <button
            type="button"
            onClick={() => handleInsertContextPill(`오류 해결: ${consoleErrors[0]?.message} `)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors cursor-pointer font-medium text-[10px] shrink-0"
            title="클릭하여 오류 해결 질문하기"
          >
            <AlertTriangle className="w-3 h-3 text-rose-600" />
            <span>오류 {consoleErrors.length}건</span>
          </button>
        )}
      </div>

      {/* Settings Drawer (Collapsible Teacher / Advanced Settings) */}
      {showSettings && (
        <div className="p-3.5 bg-zinc-50 border-b border-zinc-200 flex flex-col gap-2.5 text-xs max-h-[75vh] overflow-y-auto z-20">
          <div className="flex items-center justify-between">
            <div>
              <span className="font-semibold text-zinc-900 block">교사/고급 설정</span>
              <span className="text-[10.5px] text-zinc-500">LLM & 컨텍스트 캐시 설정</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-zinc-400">
                {isDemoMode ? '체험 모드 활성' : 'API 연결 활성'}
              </span>
              <button
                type="button"
                data-testid="about-credits-btn"
                onClick={() => setShowAboutModal(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white hover:bg-zinc-100 border border-zinc-200 text-[11px] font-medium text-zinc-700 transition-colors cursor-pointer"
                title="제작자 GitHub 및 오픈소스 저작권 정보"
              >
                <Info className="w-3 h-3 text-zinc-500" />
                <span>정보 · 저작권</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-zinc-500 block mb-1">Provider</label>
              <select
                value={llmSettings.provider}
                onChange={(e) => handleProviderChange(e.target.value as LLMProvider)}
                className="w-full bg-white border border-zinc-200 rounded-lg px-2 py-1.5 text-zinc-800 text-xs focus:outline-none focus:border-zinc-400"
              >
                <option value="gemini">Google Gemini (추천)</option>
                <option value="openai">OpenAI (GPT-5 / o4)</option>
                <option value="anthropic">Anthropic (Claude 4.5)</option>
                <option value="ollama">Local (Ollama)</option>
                <option value="mock">오프라인 스마트 프리셋</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-zinc-500">Model</label>
                {llmSettings.provider !== 'mock' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleFetchModels(true, false)}
                      disabled={isFetchingModels || (llmSettings.provider !== 'ollama' && !llmSettings.apiKey.trim())}
                      className="text-[10px] text-zinc-600 hover:text-zinc-900 flex items-center gap-0.5 disabled:opacity-40 cursor-pointer"
                      title="API Key로 모델 목록 새로고침"
                    >
                      <RefreshCw className={`w-2.5 h-2.5 ${isFetchingModels ? 'animate-spin' : ''}`} />
                      <span>새로고침</span>
                    </button>
                    {availableModels.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setIsCustomModelInput(!isCustomModelInput)}
                        className="text-[10px] text-blue-600 hover:text-blue-700 underline cursor-pointer"
                      >
                        {isCustomModelInput ? '목록에서 선택' : '직접 입력...'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {availableModels.length === 0 || isCustomModelInput || llmSettings.provider === 'mock' ? (
                <input
                  type="text"
                  value={llmSettings.model}
                  onChange={(e) => setLLMSettings({ model: e.target.value })}
                  placeholder="예: gemini-2.5-flash"
                  className="w-full bg-white border border-zinc-200 rounded-lg px-2 py-1.5 text-zinc-800 text-xs focus:outline-none focus:border-zinc-400 font-mono"
                />
              ) : (
                <select
                  value={llmSettings.model}
                  onChange={(e) => setLLMSettings({ model: e.target.value })}
                  className="w-full bg-white border border-zinc-200 rounded-lg px-2 py-1.5 text-zinc-800 text-xs focus:outline-none focus:border-zinc-400 font-mono"
                >
                  {availableModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {llmSettings.provider !== 'mock' && (
            <div>
              <label className="text-[11px] text-zinc-500 block mb-1">API Key (미입력 시 체험 모드 동작)</label>
              <div className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={llmSettings.apiKey}
                  onChange={(e) => setLLMSettings({ apiKey: e.target.value })}
                  placeholder={llmSettings.provider === 'ollama' ? '선택 사항 (로컬 서버 URL 사용 시)' : 'API Key 입력...'}
                  className="flex-1 min-w-0 bg-white border border-zinc-200 rounded-lg px-2.5 py-1.5 text-zinc-800 text-xs focus:outline-none focus:border-zinc-400 font-mono"
                />
                <button
                  type="button"
                  onClick={() => handleFetchModels(true, false)}
                  disabled={isFetchingModels || (llmSettings.provider !== 'ollama' && !llmSettings.apiKey.trim())}
                  title="API Key로 사용 가능한 모델 목록 불러오기"
                  className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isFetchingModels ? 'animate-spin' : ''}`} />
                  <span>{isFetchingModels ? '불러오는 중...' : '모델 불러오기'}</span>
                </button>
              </div>
            </div>
          )}

          {modelFetchStatus && (
            <div className={`text-[11px] px-2.5 py-1.5 rounded-lg border ${modelFetchStatus.success ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>
              {modelFetchStatus.message}
            </div>
          )}

          {/* Collapsible Teacher / Advanced Technical Details */}
          <details className="mt-1 pt-2 border-t border-zinc-200">
            <summary className="cursor-pointer text-[11px] font-semibold text-zinc-700 hover:text-zinc-900 select-none flex items-center gap-1.5">
              <span>교사/고급 설정 · 사고 깊이 · 캐시 · 기술 로그</span>
            </summary>

            <div className="mt-2.5 flex flex-col gap-2.5">
              {/* Thinking Level */}
              <div className="bg-white p-2.5 rounded-lg border border-zinc-200 flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-700 font-medium">AI 사고 깊이 (Thinking)</span>
                <div className="flex items-center gap-1">
                  {[
                    { value: 'auto', label: '자동' },
                    { value: 'off', label: '끄기' },
                    { value: 'low', label: '낮음' },
                    { value: 'medium', label: '보통' },
                    { value: 'high', label: '높음' },
                  ].map((lvl) => {
                    const isCurrent = (llmSettings.thinkingLevel || 'auto') === lvl.value;
                    return (
                      <button
                        key={lvl.value}
                        type="button"
                        onClick={() => setLLMSettings({ thinkingLevel: lvl.value as ThinkingLevel })}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-zinc-900 text-white'
                            : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100'
                        }`}
                      >
                        {lvl.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Gemini Files & Server Cache Section */}
              {llmSettings.provider === 'gemini' && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-col gap-1.5 bg-white p-2.5 rounded-lg border border-zinc-200">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-700 font-medium">참고 문서 캐시 (Gemini Files API)</span>
                      <input
                        type="file"
                        ref={fileInputRef}
                        onChange={handleUploadReferenceFile}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isUploadingFile || !llmSettings.apiKey.trim()}
                        className="flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-700 text-[10px] border border-zinc-200 transition-colors disabled:opacity-40 cursor-pointer"
                      >
                        {isUploadingFile ? <Loader2 className="w-3 h-3 animate-spin" /> : <span>+ 파일 업로드</span>}
                      </button>
                    </div>

                    {llmSettings.referenceFiles && llmSettings.referenceFiles.length > 0 ? (
                      <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                        {llmSettings.referenceFiles.map((rf) => (
                          <div
                            key={rf.name}
                            className="flex items-center justify-between text-[10px] bg-zinc-50 px-2 py-1 rounded border border-zinc-200"
                          >
                            <span className="font-mono text-zinc-700 truncate max-w-[80%]">{rf.displayName}</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveReferenceFile(rf.name)}
                              className="text-zinc-400 hover:text-rose-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[10px] text-zinc-400">수업 자료 문서를 시스템 지침과 함께 캐시할 수 있습니다.</p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1.5 bg-white p-2.5 rounded-lg border border-zinc-200">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-700 font-medium">
                        Google 서버 캐시 ({serverCaches.length}개)
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={refreshServerCaches}
                          disabled={isLoadingServerCaches || !llmSettings.apiKey.trim()}
                          className="p-1 rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-600 transition-colors cursor-pointer"
                          title="캐시 새로고침"
                        >
                          <RefreshCw className={`w-3 h-3 ${isLoadingServerCaches ? 'animate-spin' : ''}`} />
                        </button>
                        {serverCaches.length > 0 && (
                          <button
                            type="button"
                            onClick={handleDeleteAllServerCaches}
                            className="px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] cursor-pointer"
                          >
                            전체 삭제
                          </button>
                        )}
                      </div>
                    </div>

                    {serverCaches.length > 0 ? (
                      <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                        {serverCaches.map((c) => (
                          <div
                            key={c.name}
                            className="flex items-center justify-between text-[10px] bg-zinc-50 px-2 py-1 rounded border border-zinc-200"
                          >
                            <span className="font-mono text-zinc-600 truncate max-w-[60%] text-[10px]">{c.name}</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleExtendServerCacheTtl(c.name)}
                                className="px-1.5 py-0.5 rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-700 text-[10px] cursor-pointer"
                              >
                                +1h
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteServerCache(c.name)}
                                className="p-1 rounded bg-zinc-100 hover:bg-rose-50 text-zinc-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[10px] text-zinc-400">생성된 서버 캐시가 없습니다.</p>
                    )}

                    {serverCacheMsg && (
                      <div className={`text-[10px] mt-0.5 ${serverCacheMsg.success ? 'text-emerald-600' : 'text-amber-600'}`}>
                        {serverCacheMsg.message}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Browser Cache Storage Bar */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-500">브라우저 Cache Storage & 절약 통계</span>
                  <button
                    type="button"
                    onClick={handleClearCache}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-zinc-100 text-zinc-600 text-[10px] border border-zinc-200 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>로컬 캐시 비우기</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1 text-[10px] text-zinc-500 bg-white px-2.5 py-1.5 rounded-lg border border-zinc-200 font-mono text-center">
                  <div>
                    <div className="text-[9px] text-zinc-400">CacheStorage</div>
                    <div className="text-zinc-800 font-medium">{cacheStats.storageEntryCount}건</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-zinc-400">캐시 적중</div>
                    <div className="text-zinc-800 font-medium">{cacheStats.cacheHits}회</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-zinc-400">절약 토큰</div>
                    <div className="text-emerald-600 font-semibold">{cacheStats.totalSavedTokens.toLocaleString()}</div>
                  </div>
                </div>
              </div>

              {/* Technical Console Log */}
              <div className="bg-white p-2.5 rounded-lg border border-zinc-200 flex flex-col gap-1">
                <span className="text-[11px] text-zinc-700 font-medium">최근 기술 로그 ({consoleErrors.length}건)</span>
                {consoleErrors.length === 0 ? (
                  <p className="text-[10px] text-zinc-400">기록된 엔진 오류가 없습니다.</p>
                ) : (
                  <div className="max-h-20 overflow-y-auto space-y-1 font-mono text-[10px] text-rose-700">
                    {consoleErrors.slice(0, 5).map((err) => (
                      <div key={err.id} className="truncate">
                        • {err.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </details>
        </div>
      )}

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 select-text bg-white">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const { rawThinking, cleanedContent, steps } = extractThinking(msg);
          const hasThinking = steps.length > 0 || !!rawThinking;
          const isThinkingCollapsed = collapsedThinkingMap[msg.id] ?? false;

          if (isUser) {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-zinc-900 text-white px-3.5 py-2.5 text-[13px] leading-relaxed shadow-2xs">
                  <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                </div>
              </div>
            );
          }

          const rawDisplayContent = stripJsonCodeBlocks(cleanedContent, msg.patch?.summary);
          const effectiveDisplayContent =
            rawDisplayContent.trim() ||
            (!msg.isStreaming && !msg.patch && !msg.patchError
              ? '내용을 불러오지 못했어요. 다시 한 번 물어봐 줄래?'
              : !msg.isStreaming && msg.patchError && !msg.patch
              ? '블록을 넣는 중에 문제가 생겼어요.'
              : '');
          const renderedMarkdown = effectiveDisplayContent
            ? renderFormattedMarkdown(effectiveDisplayContent)
            : null;
          const guide = msg.learningGuide || msg.patch?.learningGuide;

          return (
            <div key={msg.id} className="flex flex-col gap-2">
              {/* Minimal Assistant Label */}
              <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500">
                <div className="w-5 h-5 rounded-md bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600">
                  <Sparkles className="w-3 h-3" />
                </div>
                <span>Vibentry 코딩 도우미</span>
                {msg.isStreaming && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>생각하는 중</span>
                  </span>
                )}
              </div>

              <div className="pl-7 flex flex-col gap-2.5">
                {/* Self-Repair Status Banner */}
                {msg.isStreaming && msg.statusText && (
                  <div
                    data-testid="self-repair-status"
                    className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11.5px] font-medium"
                  >
                    <Wrench className="w-3.5 h-3.5 text-amber-600 animate-pulse shrink-0" />
                    <span>{msg.statusText}</span>
                  </div>
                )}

                {/* Collapsible AI Thought Process */}
                {hasThinking && (
                  <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/70 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleThinkingCollapse(msg.id)}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-zinc-100/80 transition-colors cursor-pointer select-none"
                    >
                      <span className="text-[11px] font-medium text-zinc-600 flex items-center gap-1.5">
                        <span>AI 생각 과정</span>
                        <span className="sr-only"> (에이전트 추론 과정)</span>
                        <span className="text-zinc-400 font-normal">· {steps.length}단계</span>
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                        {msg.isStreaming ? (
                          <span className="text-amber-600 font-medium">살펴보는 중...</span>
                        ) : (
                          <span>완료</span>
                        )}
                        {isThinkingCollapsed ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronUp className="w-3.5 h-3.5" />
                        )}
                      </span>
                    </button>

                    {!isThinkingCollapsed && (
                      <div className="px-3 pb-2.5 pt-1 border-t border-zinc-200/60">
                        <div className="border-l-2 border-zinc-200 pl-3 ml-1 space-y-2 py-0.5">
                          {steps.map((step, sIdx) => (
                            <div key={sIdx} className="text-[11.5px] leading-relaxed">
                              <div className="font-medium text-zinc-800">
                                {step.title}
                              </div>
                              {step.detail && (
                                <p className="text-zinc-500 whitespace-pre-wrap mt-0.5 font-sans">
                                  {step.detail}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Formatted Assistant Markdown Content */}
                {renderedMarkdown ||
                  (!msg.isStreaming && !msg.patch && !msg.patchError ? (
                    <p className="text-[13px] text-zinc-500">
                      {effectiveDisplayContent || '내용을 불러오지 못했어요. 다시 시도해 주세요.'}
                    </p>
                  ) : null)}

                {/* Educational Algorithm Guide Card */}
                {!msg.isStreaming && guide && <LearningGuideCard guide={guide} />}

                {/* Standalone Error Alert when no block card is rendered */}
                {!msg.patch && msg.patchError && !msg.patchApplied && (
                  <div className="flex items-start gap-1.5 px-2.5 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] leading-relaxed">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span>적용 실패: {msg.patchError}</span>
                  </div>
                )}

                {/* Clean Action Execution Card */}
                {msg.patch && (
                  <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <Zap className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
                        <span className="text-xs font-medium text-zinc-900 truncate">
                          {msg.patch.summary}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {msg.patchApplied ? (
                          <>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium text-[11px]">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              <span>블록 적용됨</span>
                            </span>
                            {msg.snapshotId && (
                              <button
                                type="button"
                                onClick={() => handleUndoPatch(msg.id, msg.snapshotId!)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-300 font-medium text-[11px] transition-colors cursor-pointer"
                                title="방금 적용한 블록을 이전 상태로 되돌립니다"
                              >
                                <Undo2 className="w-3 h-3 text-zinc-500" />
                                <span>이 적용 되돌리기</span>
                              </button>
                            )}
                          </>
                        ) : msg.reverted ? (
                          <>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 border border-zinc-200 font-medium text-[11px]">
                              <Undo2 className="w-3 h-3 text-zinc-500" />
                              <span>되돌리기 완료</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => handleApplyPatch(msg.id, msg.patch!)}
                              className="px-2.5 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors cursor-pointer"
                            >
                              다시 적용하기
                            </button>
                          </>
                        ) : msg.requiresManualApply || msg.learningMode === 'debug' ? (
                          <button
                            type="button"
                            onClick={() => handleApplyPatch(msg.id, msg.patch!)}
                            className="px-2.5 py-0.5 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-medium transition-colors cursor-pointer"
                          >
                            수정 예시 적용해보기
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleApplyPatch(msg.id, msg.patch!)}
                            className="px-2.5 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors cursor-pointer"
                          >
                            블록 적용
                          </button>
                        )}
                      </div>
                    </div>

                    {!msg.patchApplied && !msg.reverted && (msg.requiresManualApply || msg.learningMode === 'debug') && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-amber-50/70 border border-amber-200/80 text-amber-900 text-[11px] leading-relaxed">
                        내 블록은 그대로 지켜 두었어요. 힌트를 보고 직접 고쳐 본 뒤, 필요할 때만 버튼을 눌러 적용해 보세요.
                      </div>
                    )}

                    {msg.patchError && !msg.patchApplied && (
                      <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] leading-relaxed">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                        <span>적용 실패: {msg.patchError}</span>
                      </div>
                    )}

                    {/* Human-readable target objects breakdown */}
                    {msg.patch.patches && msg.patch.patches.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {msg.patch.patches.map((p, pIdx) => (
                          <span
                            key={pIdx}
                            className="px-2 py-0.5 rounded-md bg-white border border-zinc-200 text-zinc-600 text-[11px] font-medium"
                          >
                            {resolveObjectDisplayName(p.objectId)} · {p.targetScript?.length || 1}묶음
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Teacher-only collapsible code preview */}
                    {msg.patch.code && (
                      <details className="rounded-lg bg-white border border-zinc-200 overflow-hidden">
                        <summary className="px-2.5 py-1.5 bg-zinc-50 text-[11px] font-medium text-zinc-500 hover:text-zinc-800 cursor-pointer select-none">
                          선생님용 코드 보기
                        </summary>
                        <div className="flex items-center justify-between px-2.5 py-1 bg-zinc-50 border-y border-zinc-200 text-[10px] text-zinc-500">
                          <span className="font-mono">블록 코드 미리보기</span>
                          <button
                            type="button"
                            onClick={() => handleCopyCode(msg.id, msg.patch!.code!)}
                            className="flex items-center gap-1 hover:text-zinc-900 transition-colors cursor-pointer"
                          >
                            {copiedCodeId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span className="text-emerald-600">복사됨</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>복사</span>
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-2.5 text-[11px] font-mono text-zinc-800 overflow-x-auto whitespace-pre leading-relaxed">
                          {msg.patch.code}
                        </pre>
                      </details>
                    )}
                  </div>
                )}

                {/* Added Objects List */}
                {msg.patch?.newObjects && msg.patch.newObjects.length > 0 && (
                  <div className="p-2.5 bg-zinc-50 rounded-xl border border-zinc-200 flex flex-col gap-2">
                    <div className="text-[11px] font-medium text-zinc-500 flex items-center justify-between">
                      <span>{msg.patchApplied ? '추가된 오브젝트' : '추가 예정 오브젝트'}</span>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {msg.patch.newObjects.length}개
                      </span>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      {msg.patch.newObjects.map((obj, oIdx) => {
                        const pic = obj.pictures?.[0];
                        const thumb = pic?.thumbUrl || pic?.fileurl;
                        return (
                          <div
                            key={obj.id || oIdx}
                            className="flex items-center justify-between p-2 rounded-lg bg-white border border-zinc-200/80 gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {thumb ? (
                                <img
                                  src={thumb}
                                  alt={obj.name}
                                  className="w-7 h-7 object-contain rounded bg-zinc-50 border border-zinc-200 p-0.5 shrink-0"
                                  onError={(e) => {
                                    (e.target as HTMLElement).style.display = 'none';
                                  }}
                                />
                              ) : (
                                <div className="w-7 h-7 flex items-center justify-center rounded bg-zinc-50 border border-zinc-200 text-zinc-400 shrink-0">
                                  <Sparkles className="w-3.5 h-3.5" />
                                </div>
                              )}
                              <div className="flex flex-col min-w-0">
                                <span className="font-medium text-zinc-900 truncate text-xs">
                                  {obj.name}
                                </span>
                                <span className="text-[10px] text-zinc-400 truncate">
                                  {obj.isBackground ? '배경 오브젝트' : obj.objectType === 'textBox' ? '글상자' : '스프라이트'}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleOpenSpriteSwitcher(obj.name || obj.id || '', obj.name)}
                              className="flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-100 hover:bg-zinc-200 text-zinc-700 text-[11px] font-medium transition-colors shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>모양 변경</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* 2022 Revised Curriculum One-Click Starter Cards on Empty Chat */}
        {!hasUserMessages && (
          <div data-testid="starter-cards" className="pt-1 flex flex-col gap-2">
            <div className="text-[11px] font-semibold text-zinc-500 px-0.5">
              2022 실과 SW·AI 핵심 체험 시작하기
            </div>
            {STARTER_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                data-testid={card.id}
                disabled={isGenerating}
                onClick={() => {
                  setLearningMode(card.mode);
                  handleSendMessage(card.prompt, card.mode);
                }}
                className={`w-full text-left p-3 rounded-xl border transition-all flex flex-col gap-1 cursor-pointer disabled:opacity-50 ${card.cardClass}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${card.badgeClass}`}
                  >
                    {card.badge}
                  </span>
                  <span className="text-[10px] font-medium text-zinc-500">
                    {LEARNING_MODE_META[card.mode].label}
                  </span>
                </div>
                <div className="text-[12.5px] font-semibold text-zinc-900 leading-snug mt-0.5">
                  {card.title}
                </div>
                <div className="text-[11px] text-zinc-600 leading-relaxed">
                  {card.description}
                </div>
              </button>
            ))}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Unified Bottom Area: Quick Suggestion Chips + Elementary-Friendly Composer */}
      <div className="border-t border-zinc-200 bg-zinc-50/50 pt-2.5 pb-3 px-3 flex flex-col gap-2 flex-shrink-0">
        {/* Clean Wrapping Quick Prompts */}
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((qp, idx) => {
            const Icon = qp.icon;
            return (
              <button
                key={idx}
                onClick={() => handleSendMessage(qp.prompt)}
                disabled={isGenerating}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-white hover:bg-zinc-100 text-zinc-600 hover:text-zinc-900 border border-zinc-200 transition-colors disabled:opacity-40 cursor-pointer"
              >
                <Icon className="w-3 h-3 text-zinc-400" />
                <span>{qp.label}</span>
              </button>
            );
          })}
        </div>

        {/* Single Unified Composer Card */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="flex flex-col bg-white border border-zinc-200 rounded-xl shadow-2xs focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-900/5 transition-all overflow-hidden"
        >
          <textarea
            ref={textareaRef}
            value={inputText}
            onChange={handleTextareaChange}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSendMessage();
              }
            }}
            placeholder="엔트리봇에게 원하는 기능이나 블록 동작을 말씀해주세요... (Shift+Enter 줄바꿈)"
            rows={2}
            disabled={isGenerating}
            className="w-full bg-transparent px-3 pt-2.5 pb-1 text-[13px] text-zinc-900 placeholder-zinc-400 focus:outline-none resize-none max-h-32 min-h-[48px] font-sans"
          />

          {/* Embedded Composer Bottom Toolbar */}
          <div className="px-2.5 py-1.5 flex items-center justify-between border-t border-zinc-100 bg-zinc-50/40">
            <div className="flex items-center gap-1.5 select-none text-[11px] text-zinc-500">
              <span className="px-2 py-0.5 rounded-md bg-white border border-zinc-200 text-zinc-700 font-medium text-[10.5px]">
                {activeModeMeta.label}
              </span>
              <span className="hidden sm:inline text-[10.5px] text-zinc-400">
                {activeModeMeta.badge}
              </span>
            </div>

            {isGenerating ? (
              <button
                type="button"
                onClick={handleStopGeneration}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium transition-colors cursor-pointer"
                title="응답 생성 중지"
              >
                <X className="w-3.5 h-3.5" />
                <span>생성 중지</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputText.trim()}
                className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white disabled:bg-zinc-200 disabled:text-zinc-400 disabled:cursor-not-allowed transition-colors cursor-pointer"
                title="프롬프트 전송 (Enter)"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Official Sprite Switcher Dialog (Studio Light) */}
      {switcherTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4 select-none">
          <div className="bg-white border border-zinc-200 rounded-2xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-200 flex items-center justify-between bg-white shrink-0">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 flex items-center gap-1.5">
                  <span>스프라이트 모양 변경</span>
                  <span className="text-zinc-500 font-normal text-xs">({switcherTarget.displayName})</span>
                </h3>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  엔트리 공식 스프라이트 중 원하는 모양을 선택하세요
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSwitcherTarget(null);
                  setToastNotification(null);
                }}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {toastNotification && (
              <div
                className={`px-4 py-2 text-xs font-medium border-b ${
                  toastNotification.startsWith('✓')
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <span>{toastNotification}</span>
              </div>
            )}

            <div className="p-3 border-b border-zinc-200 flex flex-col gap-2 shrink-0 bg-zinc-50">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="스프라이트 검색 (예: 달리기, 고양이, 자동차, 별)..."
                  className="w-full bg-white border border-zinc-200 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-900 placeholder-zinc-400 focus:outline-none focus:border-zinc-400"
                  autoFocus
                />
              </div>

              <div className="flex items-center gap-1 overflow-x-auto scrollbar-none py-0.5">
                {OFFICIAL_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCatalogCategory(cat.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium shrink-0 transition-colors cursor-pointer ${
                      catalogCategory === cat.id
                        ? 'bg-zinc-900 text-white'
                        : 'bg-white border border-zinc-200 text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    {cat.label.split(' ')[0]}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 bg-white">
              {isLoadingCatalog ? (
                <div className="flex flex-col items-center justify-center py-12 text-zinc-400 gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-zinc-500" />
                  <span className="text-xs">엔트리 공식 스프라이트 로딩 중...</span>
                </div>
              ) : filteredSprites.length === 0 ? (
                <div className="text-center py-12 text-zinc-400 text-xs">
                  검색 결과가 없습니다.
                </div>
              ) : (
                <div className="grid grid-cols-4 sm:grid-cols-5 gap-2">
                  {filteredSprites.map((sprite) => {
                    const firstPic = sprite.pictures[0];
                    const thumbUrl = firstPic ? getOfficialSpriteThumbUrl(firstPic.filename) : '';
                    return (
                      <button
                        key={sprite.id}
                        type="button"
                        onClick={() => handleSelectOfficialSprite(sprite)}
                        className="group flex flex-col items-center p-2 rounded-xl bg-zinc-50 hover:bg-zinc-100 border border-zinc-200/80 hover:border-zinc-300 transition-colors text-center cursor-pointer"
                        title={`${sprite.name} (${sprite.pictures.length}개 모양)`}
                      >
                        <div className="w-14 h-14 rounded-lg bg-white border border-zinc-200/60 flex items-center justify-center p-1 mb-1.5">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={sprite.name}
                              className="w-full h-full object-contain"
                              loading="lazy"
                            />
                          ) : (
                            <Sparkles className="w-4 h-4 text-zinc-400" />
                          )}
                        </div>
                        <span className="text-[11px] font-medium text-zinc-800 truncate w-full">
                          {sprite.name}
                        </span>
                        <span className="text-[10px] text-zinc-400">
                          {sprite.pictures.length}개 모양
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* About & Open Source Credits Modal */}
      {showAboutModal && (
        <div
          data-testid="about-credits-modal"
          onClick={() => setShowAboutModal(false)}
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 backdrop-blur-[1px] p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 bg-zinc-50">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-zinc-900 text-white flex items-center justify-center font-bold text-xs">
                  V
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900">
                    Vibentry v1.0.0
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    초등 실과 SW·AI 교육용 엔트리 AI 바이브코딩 IDE
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="about-credits-close"
                onClick={() => setShowAboutModal(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/70 transition-colors cursor-pointer"
                title="닫기"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-zinc-700">
              {/* Creator & Vibentry Repository */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wide">
                  제작자 및 프로젝트 저장소
                </div>
                <a
                  href="https://github.com/plaaat/vibentry"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 bg-zinc-50 hover:bg-zinc-100 hover:border-zinc-300 transition-colors group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <svg viewBox="0 0 24 24" className="w-4 h-4 fill-zinc-900 shrink-0" aria-hidden="true">
                      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.11.79-.25.79-.56 0-.28-.01-1.01-.02-1.99-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
                    </svg>
                    <div className="min-w-0">
                      <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                        <span>plaaat / vibentry</span>
                        <span className="px-1.5 py-0.2 rounded bg-zinc-200/70 text-zinc-700 text-[10px] font-medium">
                          Apache-2.0
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">
                        https://github.com/plaaat/vibentry
                      </div>
                    </div>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-900 shrink-0" />
                </a>
              </div>

              {/* EntryJS & Open Source Copyright Notice */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-500 uppercase tracking-wide">
                  <Scale className="w-3.5 h-3.5" />
                  <span>오픈소스 및 저작권 고지 (NOTICE)</span>
                </div>
                <div className="rounded-xl border border-zinc-200 bg-white p-3 space-y-2.5">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-900">
                        EntryJS (@entrylabs/entry v4.0.23)
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium">
                        Apache-2.0
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Copyright 2015 Entry Labs · Entry Korea corp and other contributors
                    </p>
                    <p className="text-[10.5px] text-zinc-400 mt-0.5 leading-relaxed">
                      포함된 EntryJS 하위 구성요소: Google Blockly (Apache-2.0), Collision-Detection-for-EaselJS (MIT), CanvasInput (MIT), Context.js (MIT)
                    </p>
                    <div className="flex flex-wrap items-center gap-3 mt-1.5">
                      <a
                        href="https://github.com/entrylabs/entryjs"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:underline"
                      >
                        <span>EntryJS GitHub</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href="https://playentry.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 hover:underline"
                      >
                        <span>엔트리 공식 홈페이지</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>

                  <div className="border-t border-zinc-100 pt-2 text-[11px] text-zinc-500 leading-relaxed">
                    <span className="font-medium text-zinc-700">기타 포함 오픈소스:</span>{' '}
                    @entrylabs/tool (MIT), React (MIT), Vite (MIT), Electron (MIT), Zustand (MIT), Tailwind CSS (MIT), Lucide Icons (ISC), fflate (MIT)
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 bg-zinc-50 border-t border-zinc-200 flex justify-end">
              <button
                type="button"
                onClick={() => setShowAboutModal(false)}
                className="px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
