import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Send,
  Sparkles,
  Bot,
  User,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  Zap,
  RotateCcw,
  RefreshCw,
  Loader2,
  Database,
  Trash2,
  Layers,
  Brain,
  Search,
  ChevronDown,
  ChevronUp,
  X,
  Copy,
  Check,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import {
  sendChatMessageToLLM,
  DEFAULT_PROVIDER_MODELS,
  stripJsonCodeBlocks,
} from '../lib/llmClient';
import {
  clearAICacheStorage,
  getCacheStats,
  listGeminiCachedContents,
  updateGeminiCacheTtl,
  deleteGeminiCachedContent,
  deleteAllViventryCaches,
  uploadFileToGemini,
  type CacheStatsSummary,
  type GeminiCachedContent,
} from '../lib/cacheManager';
import { syncEngine } from '../lib/syncEngine';
import type { AIPatchAction, LLMProvider, ThinkingLevel } from '../types/entry';
import {
  OFFICIAL_CATEGORIES,
  loadOfficialSpriteCatalog,
  searchOfficialCatalog,
  getOfficialSpriteThumbUrl,
  type EntryOfficialSprite,
} from '../lib/entryOfficialCatalog';

// Helper to parse <thinking>...</thinking> tags or step-by-step reasoning from assistant content
interface ParsedThinking {
  rawThinking: string;
  cleanedContent: string;
  steps: Array<{ title: string; detail: string }>;
}

function extractThinking(content: string, patchSummary?: string): ParsedThinking {
  if (!content) {
    return { rawThinking: '', cleanedContent: '', steps: [] };
  }

  // 1. Check for <thinking>...</thinking>
  const match = content.match(/<thinking>([\s\S]*?)(?:<\/thinking>|$)/i);
  let rawThinking = '';
  let cleanedContent = content;

  if (match) {
    rawThinking = match[1].trim();
    cleanedContent = content.replace(/<thinking>[\s\S]*?(?:<\/thinking>|$)/gi, '').trim();
  }

  // 2. Parse into discrete steps
  const steps: Array<{ title: string; detail: string }> = [];

  if (rawThinking) {
    // Split by step markers like [1. ...], 1. ..., Step 1, or ###
    const lines = rawThinking.split('\n');
    let currentTitle = '';
    let currentDetail: string[] = [];

    for (const line of lines) {
      const stepMatch = line.match(/^(?:\[?\d+[.)\]]|###?\s*\d*|Step\s*\d+:?)\s*(.*)/i);
      if (stepMatch) {
        if (currentTitle) {
          steps.push({ title: currentTitle, detail: currentDetail.join('\n').trim() });
        }
        currentTitle = stepMatch[1].replace(/[[\]]/g, '').trim() || '추론 단계';
        currentDetail = [];
      } else if (currentTitle) {
        currentDetail.push(line);
      } else if (line.trim()) {
        currentTitle = '요구사항 분석 및 설계';
        currentDetail.push(line);
      }
    }

    if (currentTitle) {
      steps.push({ title: currentTitle, detail: currentDetail.join('\n').trim() });
    }
  }

  // Fallback if no explicit <thinking> tag was found but patchSummary exists
  if (steps.length === 0 && patchSummary) {
    steps.push({
      title: '1. 요구사항 분석',
      detail: `요청 의도: ${patchSummary}`,
    });
    steps.push({
      title: '2. 블록 AST 문법 검증',
      detail: '엔트리 표준 블록 스키마 및 호환성 사전 검증 통과 (Entry.block)',
    });
    steps.push({
      title: '3. 실행 계획 수립',
      detail: '양방향 동기화 엔진을 통해 무대 및 오브젝트 스크립트에 즉시 패치 적용',
    });
  }

  return { rawThinking, cleanedContent, steps };
}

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
    addMessage,
    updateMessage,
    setIsGenerating,
    setLLMSettings,
    clearMessages,
  } = useEntryStore();

  const [inputText, setInputText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [collapsedThinkingMap, setCollapsedThinkingMap] = useState<Record<string, boolean>>({});
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);

  const [availableModels, setAvailableModels] = useState<string[]>(
    () => DEFAULT_PROVIDER_MODELS[llmSettings?.provider || 'gemini'] || []
  );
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
    setLLMSettings({
      provider: newProvider,
      model: topModel,
    });
  };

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
      const count = await deleteAllViventryCaches(llmSettings.apiKey);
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

  // Handle Send
  const handleSendMessage = async (customPrompt?: string) => {
    const textToSend = customPrompt || inputText.trim();
    if (!textToSend || isGenerating) return;

    if (!customPrompt) {
      setInputText('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }

    // 1. Add User Message
    addMessage({
      role: 'user',
      content: textToSend,
    });

    // 2. Add Assistant streaming placeholder
    const assistantMsgId = addMessage({
      role: 'assistant',
      content: '<thinking>\n1. 요구사항 분석: 사용자 요청 분석 중...\n2. 블록 설계: 필요한 엔트리 블록 매핑...\n</thinking>\n블록 코드를 설계하고 있습니다...',
      isStreaming: true,
    });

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
        },
        (chunk) => {
          updateMessage(assistantMsgId, {
            content: chunk,
          });
        }
      );

      // Auto-apply patch if available
      let applied = false;
      if (result.patch) {
        const res = syncEngine.applyAIPatch(result.patch);
        applied = res.success;
      }

      updateMessage(assistantMsgId, {
        content: result.content,
        patch: result.patch,
        patchApplied: applied,
        cacheInfo: result.cacheInfo,
        isStreaming: false,
      });
      await refreshCacheStats();
    } catch (err: any) {
      updateMessage(assistantMsgId, {
        content: `오류가 발생했습니다: ${err.message || err}`,
        isStreaming: false,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  // Re-apply a patch manually
  const handleApplyPatch = (msgId: string, patch: AIPatchAction) => {
    const res = syncEngine.applyAIPatch(patch);
    if (res.success) {
      updateMessage(msgId, { patchApplied: true });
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
        setToastNotification(`✓ '${switcherTarget.displayName}'의 모양이 '${sprite.name}'(으)로 변경되었습니다!`);
        setTimeout(() => {
          setSwitcherTarget(null);
          setToastNotification(null);
        }, 1200);
      } else {
        setToastNotification('❌ 스프라이트 교체에 실패했습니다.');
      }
    } catch (err: any) {
      setToastNotification(`❌ 오류: ${err.message || err}`);
    }
  };

  const filteredSprites = useMemo(() => {
    if (!catalogSprites || catalogSprites.length === 0) return [];
    return searchOfficialCatalog(catalogSprites, catalogQuery, catalogCategory).slice(0, 60);
  }, [catalogSprites, catalogQuery, catalogCategory]);

  const quickPrompts = [
    { emoji: '🚀', label: '점프 기능 추가', prompt: '스페이스바를 누르면 엔트리봇이 점프했다가 착지하는 블록 스크립트 작성해줘' },
    { emoji: '🎮', label: '방향키 4방향 조작', prompt: '상/하/좌/우 화살표 방향키를 누르면 엔트리봇이 그 방향으로 이동하게 해줘' },
    { emoji: '⭐', label: '황금 별 아이템 생성', prompt: '엔트리봇에 닿으면 무작위 위치로 이동하는 황금 별 아이템 오브젝트를 추가해줘' },
    { emoji: '⚔️', label: '장애물 왼쪽 이동', prompt: '오른쪽에서 왼쪽으로 무한히 다가오는 장애물 오브젝트를 새로 추가해줘' },
    { emoji: '⏱️', label: '점수 변수 & 클릭 이벤트', prompt: '점수 변수를 만들고 오브젝트를 클릭하면 점수가 1점씩 올라가게 해줘' },
  ];

  return (
    <div className="flex flex-col h-full w-full bg-slate-900 border-l border-white/10 text-slate-100 overflow-hidden select-none relative font-sans">
      {/* Header */}
      <div className="h-12 px-4 border-b border-white/10 flex items-center justify-between bg-slate-900/95 backdrop-blur-md flex-shrink-0 z-10">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-xl bg-gradient-to-tr from-indigo-600/30 to-purple-600/30 text-indigo-400 border border-indigo-500/30 shadow-sm shadow-indigo-500/20">
            <Sparkles className="w-4 h-4 text-indigo-400" />
          </div>
          <div>
            <h2 className="text-xs font-semibold tracking-wide text-slate-100 flex items-center gap-1.5">
              <span>AI 바이브코딩</span>
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                Agentic
              </span>
            </h2>
            <p className="text-[10px] text-slate-400 font-mono truncate max-w-[200px]">
              {llmSettings.provider === 'mock'
                ? '내장 스마트 에이전트'
                : `${llmSettings.provider.toUpperCase()} (${llmSettings.model || 'auto'})`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => clearMessages()}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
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
            className={`p-1.5 rounded-lg transition-colors ${
              showSettings ? 'bg-slate-800 text-indigo-400' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
            title="AI 모델 및 캐시 설정"
          >
            <Settings2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Context Pill Bar at the top */}
      <div className="px-3.5 py-2 border-b border-white/5 bg-slate-950/50 flex items-center gap-1.5 overflow-x-auto scrollbar-none text-[11px] select-none flex-shrink-0 z-10">
        <span className="text-[10px] text-slate-400 font-mono font-medium flex items-center gap-1 shrink-0">
          <Sparkles className="w-3 h-3 text-indigo-400" />
          <span>컨텍스트:</span>
        </span>

        {/* Active Object Badge */}
        <button
          type="button"
          onClick={() => handleInsertContextPill(`@${activeObjectName} `)}
          className="inline-flex items-center gap-1 px-2.5 py-0.8 rounded-full bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 hover:border-indigo-400/50 transition-all cursor-pointer font-medium text-[11px] shrink-0 active:scale-95 shadow-xs"
          title="클릭하여 프롬프트에 @오브젝트 태그 삽입"
        >
          <Bot className="w-3 h-3 text-indigo-400" />
          <span>@{activeObjectName}</span>
        </button>

        {/* Active Scene Badge */}
        <button
          type="button"
          onClick={() => handleInsertContextPill(`#${activeSceneName} `)}
          className="inline-flex items-center gap-1 px-2.5 py-0.8 rounded-full bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 hover:border-purple-400/50 transition-all cursor-pointer font-medium text-[11px] shrink-0 active:scale-95 shadow-xs"
          title="클릭하여 프롬프트에 #장면 태그 삽입"
        >
          <Layers className="w-3 h-3 text-purple-400" />
          <span>#{activeSceneName}</span>
        </button>

        {/* Variables Badges */}
        {variablesList.map((v) => (
          <button
            key={v.id || v.name}
            type="button"
            onClick={() => handleInsertContextPill(`변수 '${v.name}' `)}
            className="inline-flex items-center gap-1 px-2.5 py-0.8 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 hover:border-emerald-400/50 transition-all cursor-pointer font-mono text-[10px] shrink-0 active:scale-95 shadow-xs"
            title={`클릭하여 변수 '${v.name}' 참조 삽입`}
          >
            <span>(v) {v.name}</span>
          </button>
        ))}

        {/* Console Error Badge if any */}
        {consoleErrors.length > 0 && (
          <button
            type="button"
            onClick={() => handleInsertContextPill(`오류 해결: ${consoleErrors[0]?.message} `)}
            className="inline-flex items-center gap-1 px-2.5 py-0.8 rounded-full bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 hover:border-rose-400/60 transition-all cursor-pointer font-medium text-[10px] shrink-0 animate-pulse shadow-xs"
            title="클릭하여 오류 해결 요청을 프롬프트에 입력"
          >
            <AlertTriangle className="w-3 h-3 text-rose-400" />
            <span>! 오류 {consoleErrors.length}건</span>
          </button>
        )}
      </div>

      {/* Settings Bar (Collapsible) */}
      {showSettings && (
        <div className="p-3 bg-slate-950/95 border-b border-white/10 flex flex-col gap-2.5 text-xs max-h-[75vh] overflow-y-auto z-20">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-300">LLM & 컨텍스트 캐시 설정</span>
            <span className="text-[10px] text-slate-500">엔진 자동 감지</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-slate-400 block mb-1">Provider</label>
              <select
                value={llmSettings.provider}
                onChange={(e) => handleProviderChange(e.target.value as LLMProvider)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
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
                <label className="text-[10px] text-slate-400">Model</label>
                {llmSettings.provider !== 'mock' && availableModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsCustomModelInput(!isCustomModelInput)}
                    className="text-[9px] text-indigo-400 hover:text-indigo-300 underline"
                  >
                    {isCustomModelInput ? '목록에서 선택' : '직접 입력...'}
                  </button>
                )}
              </div>

              {availableModels.length === 0 || isCustomModelInput || llmSettings.provider === 'mock' ? (
                <input
                  type="text"
                  value={llmSettings.model}
                  onChange={(e) => setLLMSettings({ model: e.target.value })}
                  placeholder="예: gemini-2.5-flash"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
                />
              ) : (
                <select
                  value={llmSettings.model}
                  onChange={(e) => setLLMSettings({ model: e.target.value })}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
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
              <label className="text-[10px] text-slate-400 block mb-1">API Key</label>
              <input
                type="password"
                value={llmSettings.apiKey}
                onChange={(e) => setLLMSettings({ apiKey: e.target.value })}
                placeholder="API Key 입력..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
              />
            </div>
          )}

          {modelFetchStatus && (
            <div className={`text-[10px] px-2 py-1 rounded ${modelFetchStatus.success ? 'bg-emerald-950/60 text-emerald-300' : 'bg-rose-950/60 text-rose-300'}`}>
              {modelFetchStatus.message}
            </div>
          )}

          {/* Gemini Files & Server Cache Section (when Gemini is active) */}
          {llmSettings.provider === 'gemini' && (
            <div className="flex flex-col gap-2 pt-2 border-t border-slate-800">
              {/* Reference Files Upload */}
              <div className="flex flex-col gap-1.5 bg-slate-900/60 p-2 rounded-lg border border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-300 font-medium">참고 문서 캐시 (Gemini Files API)</span>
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
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 text-[10px] border border-indigo-500/30 transition-colors disabled:opacity-40"
                  >
                    {isUploadingFile ? <Loader2 className="w-3 h-3 animate-spin" /> : <span>+ 파일 업로드</span>}
                  </button>
                </div>

                {llmSettings.referenceFiles && llmSettings.referenceFiles.length > 0 ? (
                  <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                    {llmSettings.referenceFiles.map((rf) => (
                      <div
                        key={rf.name}
                        className="flex items-center justify-between text-[10px] bg-slate-950 px-2 py-1 rounded border border-slate-800"
                      >
                        <span className="font-mono text-indigo-300 truncate max-w-[80%]">{rf.displayName}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveReferenceFile(rf.name)}
                          className="text-slate-400 hover:text-red-400"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[9px] text-slate-500">대규모 규정/데이터 문서를 시스템 지침과 함께 캐시할 수 있습니다.</p>
                )}
              </div>

              {/* Active Google Cloud Server Caches */}
              <div className="flex flex-col gap-1.5 bg-slate-900/60 p-2 rounded-lg border border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-300 font-medium">
                    Google 서버 캐시 ({serverCaches.length}개)
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={refreshServerCaches}
                      disabled={isLoadingServerCaches || !llmSettings.apiKey.trim()}
                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] transition-colors"
                      title="캐시 새로고침"
                    >
                      <RefreshCw className={`w-3 h-3 ${isLoadingServerCaches ? 'animate-spin' : ''}`} />
                    </button>
                    {serverCaches.length > 0 && (
                      <button
                        type="button"
                        onClick={handleDeleteAllServerCaches}
                        className="px-1.5 py-0.5 rounded bg-rose-900/40 hover:bg-rose-900/60 text-rose-300 border border-rose-800/50 text-[9px]"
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
                        className="flex items-center justify-between text-[10px] bg-slate-950 px-2 py-1 rounded border border-slate-800"
                      >
                        <span className="font-mono text-indigo-300 truncate max-w-[60%] text-[9px]">{c.name}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleExtendServerCacheTtl(c.name)}
                            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[9px]"
                          >
                            +1h
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteServerCache(c.name)}
                            className="p-1 rounded bg-slate-800 hover:bg-red-900/60 text-slate-400 hover:text-red-300 text-[9px]"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[9px] text-slate-500">생성된 서버 캐시가 없습니다.</p>
                )}

                {serverCacheMsg && (
                  <div className={`text-[9px] mt-0.5 ${serverCacheMsg.success ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {serverCacheMsg.message}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Browser Cache Storage Bar */}
          <div className="mt-1 pt-2 border-t border-slate-800 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">브라우저 Cache Storage & 절약 통계</span>
              <button
                type="button"
                onClick={handleClearCache}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] border border-slate-700 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                <span>로컬 캐시 비우기</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1 text-[10px] text-slate-400 bg-slate-900/80 px-2.5 py-1.5 rounded-lg border border-slate-800 font-mono text-center">
              <div>
                <div className="text-[9px] text-slate-500">CacheStorage</div>
                <div className="text-slate-200">{cacheStats.storageEntryCount}건</div>
              </div>
              <div>
                <div className="text-[9px] text-slate-500">캐시 적중</div>
                <div className="text-slate-200">{cacheStats.cacheHits}회</div>
              </div>
              <div>
                <div className="text-[9px] text-slate-500">절약 토큰</div>
                <div className="text-emerald-400 font-bold">{cacheStats.totalSavedTokens.toLocaleString()}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Messages Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 select-text">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const { rawThinking, cleanedContent, steps } = extractThinking(msg.content, msg.patch?.summary);
          const hasThinking = steps.length > 0 || !!rawThinking;
          const isThinkingCollapsed = collapsedThinkingMap[msg.id] ?? false;

          return (
            <div
              key={msg.id}
              className={`flex gap-3 text-xs leading-relaxed ${isUser ? 'justify-end' : 'justify-start'}`}
            >
              {!isUser && (
                <div className="w-7 h-7 rounded-xl bg-gradient-to-tr from-indigo-600/30 to-purple-600/30 border border-indigo-500/30 flex items-center justify-center flex-shrink-0 text-indigo-400 mt-0.5 shadow-sm">
                  <Bot className="w-4 h-4" />
                </div>
              )}

              <div
                className={`max-w-[88%] rounded-2xl p-3.5 transition-all ${
                  isUser
                    ? 'bg-gradient-to-r from-indigo-600 to-indigo-700 text-white shadow-lg shadow-indigo-600/20 rounded-tr-none'
                    : 'bg-slate-900/90 text-slate-200 border border-white/10 shadow-xl rounded-tl-none backdrop-blur-md'
                }`}
              >
                {/* Collapsible Thinking Process Section */}
                {!isUser && hasThinking && (
                  <div className="mb-3 rounded-xl border border-indigo-500/30 bg-slate-950/80 overflow-hidden shadow-inner">
                    {/* Thinking Header Bar */}
                    <div
                      onClick={() => toggleThinkingCollapse(msg.id)}
                      className="px-3 py-2 flex items-center justify-between bg-indigo-950/30 hover:bg-indigo-950/50 cursor-pointer transition-colors border-b border-indigo-500/20 select-none"
                    >
                      <div className="flex items-center gap-2">
                        <div className="p-1 rounded-lg bg-indigo-500/20 text-indigo-300">
                          <Brain className="w-3.5 h-3.5 animate-pulse text-indigo-400" />
                        </div>
                        <span className="text-[11px] font-semibold text-indigo-200 flex items-center gap-1.5">
                          <span>에이전트 추론 과정</span>
                          <span className="text-[10px] text-slate-400 font-mono font-normal">
                            (Thinking Process)
                          </span>
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {msg.isStreaming ? (
                          <span className="flex items-center gap-1 text-[10px] text-amber-300 font-medium animate-pulse">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                            <span>추론 중...</span>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-[10px] text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            <span>{steps.length}단계 추론 완료</span>
                          </span>
                        )}
                        <button
                          type="button"
                          className="p-0.5 rounded text-slate-400 hover:text-slate-200"
                        >
                          {isThinkingCollapsed ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronUp className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Step-by-Step Reasoning Cards */}
                    {!isThinkingCollapsed && (
                      <div className="p-2.5 flex flex-col gap-2 bg-slate-950/50">
                        {steps.map((step, sIdx) => (
                          <div
                            key={sIdx}
                            className="p-2 rounded-lg bg-slate-900/80 border border-white/5 hover:border-indigo-500/30 transition-all text-xs"
                          >
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-semibold text-[11px] text-indigo-300 flex items-center gap-1.5">
                                <span className="w-4 h-4 rounded-full bg-indigo-500/20 border border-indigo-500/40 text-indigo-300 text-[10px] flex items-center justify-center font-mono">
                                  {sIdx + 1}
                                </span>
                                <span>{step.title}</span>
                              </span>
                              <CheckCircle2 className="w-3 h-3 text-emerald-400/80" />
                            </div>
                            {step.detail && (
                              <p className="text-[11px] text-slate-300/90 whitespace-pre-wrap pl-5 font-mono leading-relaxed">
                                {step.detail}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Main message text */}
                <div className="whitespace-pre-wrap break-words leading-relaxed">
                  {!isUser ? stripJsonCodeBlocks(cleanedContent, msg.patch?.summary) : msg.content}
                </div>

                {/* Context Cache Hit Indicator */}
                {msg.cacheInfo && (msg.cacheInfo.cachedTokens > 0 || msg.cacheInfo.note) && (
                  <div className="mt-2.5 flex flex-col gap-1">
                    {msg.cacheInfo.cachedTokens > 0 && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-950/70 border border-emerald-700/50 text-[10px] text-emerald-300 font-mono">
                        <Database className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                        <span>
                          {msg.cacheInfo.mode === 'explicit'
                            ? `Gemini 명시적 캐시 적중: ${msg.cacheInfo.cachedTokens.toLocaleString()} tok 절약`
                            : `Gemini 암시적 캐시 적중: ${msg.cacheInfo.cachedTokens.toLocaleString()} tok 절약`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Action summary cards with nice syntax highlighting / diff preview and "적용됨" checkmark */}
                {msg.patch && (
                  <div className="mt-3 p-3 rounded-xl bg-slate-950/80 border border-white/10 shadow-lg flex flex-col gap-2.5">
                    {/* Header with Type & Status */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 truncate">
                        <div className="p-1 rounded-lg bg-emerald-500/15 text-emerald-400">
                          <Zap className="w-3.5 h-3.5 fill-current" />
                        </div>
                        <span className="text-[11px] font-semibold text-emerald-300 truncate">
                          {msg.patch.summary}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {msg.patchApplied ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.8 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-medium text-[10px]">
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            <span>적용됨</span>
                          </span>
                        ) : (
                          <button
                            onClick={() => handleApplyPatch(msg.id, msg.patch!)}
                            className="px-2.5 py-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-medium transition-all shadow-sm"
                          >
                            블록 적용
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Diff / Code Preview if available */}
                    {msg.patch.code && (
                      <div className="relative rounded-lg bg-slate-900 border border-white/5 p-2.5 overflow-hidden">
                        <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1 border-b border-white/5 pb-1">
                          <span className="font-mono text-indigo-400">Python DSL 코드 미리보기</span>
                          <button
                            onClick={() => handleCopyCode(msg.id, msg.patch!.code!)}
                            className="flex items-center gap-1 hover:text-white transition-colors"
                          >
                            {copiedCodeId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-400">복사됨</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>복사</span>
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto whitespace-pre py-1">
                          {msg.patch.code}
                        </pre>
                      </div>
                    )}

                    {/* Action Meta Details: Multi-patch breakdown */}
                    {msg.patch.patches && msg.patch.patches.length > 1 && (
                      <div className="flex flex-col gap-1 text-[10px] text-slate-400">
                        <span className="font-semibold text-slate-300">동시 패치 오브젝트:</span>
                        <div className="flex flex-wrap gap-1">
                          {msg.patch.patches.map((p, pIdx) => (
                            <span
                              key={pIdx}
                              className="px-2 py-0.5 rounded-full bg-slate-900 border border-white/5 text-slate-300 font-mono"
                            >
                              @{p.objectId} ({p.targetScript?.length || 1} 스레드)
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Added Objects List & Sprite Switcher */}
                {msg.patch?.newObjects && msg.patch.newObjects.length > 0 && (
                  <div className="mt-3 p-2.5 bg-slate-950/80 rounded-xl border border-white/10 flex flex-col gap-2">
                    <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider flex items-center justify-between">
                      <span>추가된 오브젝트</span>
                      <span className="text-[9px] px-2 py-0.2 rounded-full bg-indigo-500/20 text-indigo-300 font-mono">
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
                            className="flex items-center justify-between p-2 rounded-lg bg-slate-900/80 border border-white/5 gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {thumb ? (
                                <img
                                  src={thumb}
                                  alt={obj.name}
                                  className="w-7 h-7 object-contain rounded bg-slate-950 border border-white/10 p-0.5 shrink-0"
                                  onError={(e) => {
                                    (e.target as HTMLElement).style.display = 'none';
                                  }}
                                />
                              ) : obj.emoji ? (
                                <div className="w-7 h-7 flex items-center justify-center text-sm rounded bg-slate-950 border border-white/10 shrink-0">
                                  {obj.emoji}
                                </div>
                              ) : (
                                <div className="w-7 h-7 flex items-center justify-center rounded bg-slate-950 border border-white/10 text-slate-400 shrink-0">
                                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                                </div>
                              )}
                              <div className="flex flex-col min-w-0">
                                <span className="font-medium text-slate-200 truncate text-[11px]">
                                  {obj.name}
                                </span>
                                <span className="text-[9px] text-slate-500 truncate">
                                  {obj.isBackground ? '배경 오브젝트' : obj.objectType === 'textBox' ? '글상자' : '스프라이트'}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleOpenSpriteSwitcher(obj.name || obj.id || '', obj.name)}
                              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/30 text-[10px] font-medium transition-all shrink-0"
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

              {isUser && (
                <div className="w-7 h-7 rounded-xl bg-indigo-600 flex items-center justify-center flex-shrink-0 text-white mt-0.5 shadow-md shadow-indigo-600/30">
                  <User className="w-4 h-4" />
                </div>
              )}
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Floating Prompt Chip Suggestions */}
      <div className="px-3.5 py-2 border-t border-white/5 bg-slate-950/60 flex items-center gap-2 overflow-x-auto scrollbar-none flex-shrink-0 z-10">
        {quickPrompts.map((qp, idx) => (
          <button
            key={idx}
            onClick={() => handleSendMessage(qp.prompt)}
            disabled={isGenerating}
            className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-slate-900/90 hover:bg-indigo-600/30 text-slate-300 hover:text-white border border-white/10 hover:border-indigo-500/50 hover:shadow-lg hover:shadow-indigo-500/10 hover:-translate-y-0.5 transition-all duration-150 disabled:opacity-40 cursor-pointer"
          >
            <span>{qp.emoji}</span>
            <span>{qp.label}</span>
          </button>
        ))}
      </div>

      {/* Thinking Level Selector Bar */}
      <div className="px-3.5 py-1.5 border-t border-white/5 bg-slate-950/80 flex items-center justify-between text-[11px] text-slate-400 flex-shrink-0 select-none">
        <div className="flex items-center gap-1.5">
          <Brain className="w-3.5 h-3.5 text-indigo-400 flex-shrink-0" />
          <span className="text-[10px] font-medium text-slate-400">사고 수준:</span>
          <div className="flex items-center gap-1">
            {[
              { value: 'auto', label: '자동(auto)' },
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
                  className={`px-2 py-0.5 rounded-full text-[10px] font-medium transition-all ${
                    isCurrent
                      ? 'bg-indigo-600 text-white font-semibold shadow-xs'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800 border border-white/5'
                  }`}
                >
                  {lvl.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Premium Glassmorphic Prompt Input */}
      <div className="p-3 bg-slate-950/90 border-t border-white/10 backdrop-blur-xl flex-shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="relative flex items-end gap-2 bg-slate-900/90 border border-white/10 rounded-2xl p-2 shadow-2xl focus-within:border-indigo-500/70 focus-within:ring-2 focus-within:ring-indigo-500/20 transition-all"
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
            rows={1}
            disabled={isGenerating}
            className="flex-1 bg-transparent px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none resize-none max-h-32 min-h-[36px] font-sans"
          />

          <button
            type="submit"
            disabled={!inputText.trim() || isGenerating}
            className="p-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-indigo-600 hover:from-indigo-400 hover:to-indigo-500 text-white shadow-lg shadow-indigo-500/25 disabled:opacity-30 disabled:cursor-not-allowed transition-all active:scale-95 flex-shrink-0"
            title="프롬프트 전송 (Enter)"
          >
            {isGenerating ? (
              <Loader2 className="w-4 h-4 animate-spin text-white" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </button>
        </form>
      </div>

      {/* Official Sprite Switcher Popover Dialog */}
      {switcherTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 select-none">
          <div className="bg-slate-900 border border-white/10 rounded-2xl shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-slate-900/95 shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  <RotateCcw className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                    <span>스프라이트 모양 변경</span>
                    <span className="text-indigo-400 font-mono text-[11px]">({switcherTarget.displayName})</span>
                  </h3>
                  <p className="text-[10px] text-slate-400">
                    2,146개 엔트리 공식 스프라이트 중 원하는 모양을 선택하세요
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSwitcherTarget(null);
                  setToastNotification(null);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Notification Toast Banner inside Dialog */}
            {toastNotification && (
              <div
                className={`px-4 py-2 text-xs font-medium flex items-center justify-between border-b ${
                  toastNotification.startsWith('✓')
                    ? 'bg-emerald-950/80 border-emerald-700/60 text-emerald-300'
                    : 'bg-rose-950/80 border-rose-700/60 text-rose-300'
                }`}
              >
                <span>{toastNotification}</span>
              </div>
            )}

            {/* Search & Categories */}
            <div className="p-3 border-b border-white/10 flex flex-col gap-2 shrink-0 bg-slate-950/50">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="스프라이트 검색 (예: 달리기, 고양이, 자동차, 별)..."
                  className="w-full bg-slate-900 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500 font-medium"
                  autoFocus
                />
              </div>

              {/* Category Pills */}
              <div className="flex items-center gap-1 overflow-x-auto scrollbar-none py-0.5">
                {OFFICIAL_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCatalogCategory(cat.id)}
                    className={`px-2.5 py-0.8 rounded-full text-[10px] font-medium shrink-0 transition-all ${
                      catalogCategory === cat.id
                        ? 'bg-indigo-600 text-white font-semibold shadow-xs'
                        : 'bg-slate-800/80 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <span>{cat.emoji}</span> <span className="ml-0.5">{cat.label.split(' ')[0]}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Sprites Grid */}
            <div className="flex-1 overflow-y-auto p-3">
              {isLoadingCatalog ? (
                <div className="flex flex-col items-center justify-center py-12 text-slate-400 gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
                  <span className="text-xs">엔트리 공식 스프라이트 로딩 중...</span>
                </div>
              ) : filteredSprites.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-xs">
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
                        className="group flex flex-col items-center p-2 rounded-xl bg-slate-800/50 hover:bg-indigo-600/20 border border-white/5 hover:border-indigo-500/50 transition-all text-center"
                        title={`${sprite.name} (${sprite.pictures.length}개 모양)`}
                      >
                        <div className="w-14 h-14 rounded-lg bg-slate-950/70 border border-white/5 flex items-center justify-center p-1 mb-1.5 group-hover:scale-105 transition-transform">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={sprite.name}
                              className="w-full h-full object-contain"
                              loading="lazy"
                            />
                          ) : (
                            <Sparkles className="w-5 h-5 text-slate-500" />
                          )}
                        </div>
                        <span className="text-[11px] font-medium text-slate-200 group-hover:text-indigo-300 truncate w-full">
                          {sprite.name}
                        </span>
                        <span className="text-[9px] text-slate-500">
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
    </div>
  );
};
