import React, { useState, useRef, useEffect } from 'react';
import {
  Send,
  Sparkles,
  Bot,
  User,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Zap,
  RotateCcw,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import { sendChatMessageToLLM } from '../lib/llmClient';
import { syncEngine } from '../lib/syncEngine';
import type { AIPatchAction, LLMProvider } from '../types/entry';

export const ChatPanel: React.FC = () => {
  const [inputText, setInputText] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [previewPatchId, setPreviewPatchId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const {
    messages,
    isGenerating,
    llmSettings,
    currentProject,
    selectedObjectId,
    consoleErrors,
    addMessage,
    updateMessage,
    setIsGenerating,
    setLLMSettings,
    clearMessages,
  } = useEntryStore();

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isGenerating]);

  // Handle Send
  const handleSendMessage = async (customPrompt?: string) => {
    const textToSend = customPrompt || inputText.trim();
    if (!textToSend || isGenerating) return;

    if (!customPrompt) {
      setInputText('');
    }

    // 1. Add User Message
    addMessage({
      role: 'user',
      content: textToSend,
    });

    // 2. Add Assistant streaming placeholder
    const assistantMsgId = addMessage({
      role: 'assistant',
      content: '블록 코드를 구상하고 분석하는 중입니다...',
      isStreaming: true,
    });

    setIsGenerating(true);

    try {
      // Latest project snapshot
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

      // Auto-apply patch if available for seamless vibe-coding!
      let applied = false;
      if (result.patch) {
        if (result.patch.type === 'partial_patch' && result.patch.objectId && result.patch.targetScript) {
          const res = syncEngine.applyPartialScriptPatch(
            result.patch.objectId,
            result.patch.targetScript,
            result.patch.summary
          );
          applied = res.success;
        } else if (result.patch.type === 'full_project' && result.patch.fullProject) {
          const res = syncEngine.applyFullProject(result.patch.fullProject);
          applied = res.success;
        } else if (result.patch.type === 'create_variable' && result.patch.variable) {
          applied = syncEngine.addVariable(result.patch.variable.name, result.patch.variable.value);
        }
      }

      updateMessage(assistantMsgId, {
        content: result.content,
        patch: result.patch,
        patchApplied: applied,
        isStreaming: false,
      });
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
    let success = false;
    if (patch.type === 'partial_patch' && patch.objectId && patch.targetScript) {
      const res = syncEngine.applyPartialScriptPatch(patch.objectId, patch.targetScript, patch.summary);
      success = res.success;
    } else if (patch.type === 'full_project' && patch.fullProject) {
      const res = syncEngine.applyFullProject(patch.fullProject);
      success = res.success;
    } else if (patch.type === 'create_variable' && patch.variable) {
      success = syncEngine.addVariable(patch.variable.name, patch.variable.value);
    }

    if (success) {
      updateMessage(msgId, { patchApplied: true });
    }
  };

  const quickPrompts = [
    { label: '🚀 점프 기능 추가 (스페이스바)', prompt: '스페이스바를 누르면 엔트리봇이 점프했다가 착지하는 블록 스크립트 작성해줘' },
    { label: '🎮 4방향 방향키 조작', prompt: '상/하/좌/우 화살표 방향키를 누르면 엔트리봇이 그 방향으로 이동하게 해줘' },
    { label: '⏱️ 점수 변수 & 클릭 상호작용', prompt: '점수 변수를 만들고 오브젝트를 클릭하면 점수가 올라가며 말하게 해줘' },
    { label: '💥 무한 순찰 & 벽 튕기기', prompt: '시작하면 앞으로 계속 이동하면서 벽에 닿으면 튕기며 걸어가는 애니메이션 만들어줘' },
  ];

  return (
    <div className="flex flex-col h-full w-full bg-slate-900 border-l border-slate-800 text-slate-100 overflow-hidden select-none">
      {/* Header */}
      <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between bg-slate-900/90 flex-shrink-0">
        <div className="flex items-center gap-2">
          <div className="p-1 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs font-semibold tracking-wide text-slate-100">AI 바이브코딩</h2>
            <p className="text-[10px] text-slate-400 font-mono">
              {llmSettings.provider === 'mock' ? '내장 스마트 생성기' : `${llmSettings.provider.toUpperCase()} (${llmSettings.model})`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => clearMessages()}
            className="p-1.5 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
            title="대화 초기화"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setShowSettings(!showSettings)}
            className={`p-1.5 rounded transition-colors ${
              showSettings ? 'bg-slate-800 text-indigo-400' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
            title="AI 모델 설정"
          >
            <Settings2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Settings Modal Bar (Collapsible) */}
      {showSettings && (
        <div className="p-3 bg-slate-950/90 border-b border-slate-800 flex flex-col gap-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-300">LLM 설정</span>
            <span className="text-[10px] text-slate-500">API 키 미입력 시 내장 생성기로 동작</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-slate-400 block mb-1">Provider</label>
              <select
                value={llmSettings.provider}
                onChange={(e) =>
                  setLLMSettings({
                    provider: e.target.value as LLMProvider,
                    model:
                      e.target.value === 'gemini'
                        ? 'gemini-2.5-flash'
                        : e.target.value === 'openai'
                        ? 'gpt-4o-mini'
                        : 'mock',
                  })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
              >
                <option value="gemini">Google Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="ollama">Local (Ollama)</option>
                <option value="mock">오프라인 스마트 프리셋</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] text-slate-400 block mb-1">Model</label>
              <input
                type="text"
                value={llmSettings.model}
                onChange={(e) => setLLMSettings({ model: e.target.value })}
                placeholder="gemini-2.5-flash"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {llmSettings.provider !== 'mock' && (
            <div>
              <label className="text-[10px] text-slate-400 block mb-1">API Key</label>
              <input
                type="password"
                value={llmSettings.apiKey}
                onChange={(e) => setLLMSettings({ apiKey: e.target.value })}
                placeholder="API 키 입력 (선택)"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}
        </div>
      )}

      {/* Messages Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 select-text">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex gap-3 text-xs leading-relaxed ${
              msg.role === 'user' ? 'justify-end' : 'justify-start'
            }`}
          >
            {msg.role !== 'user' && (
              <div className="w-7 h-7 rounded-lg bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center flex-shrink-0 text-indigo-400 mt-0.5">
                <Bot className="w-4 h-4" />
              </div>
            )}

            <div
              className={`max-w-[85%] rounded-xl p-3 ${
                msg.role === 'user'
                  ? 'bg-indigo-600 text-white rounded-tr-none'
                  : 'bg-slate-800/90 text-slate-200 border border-slate-700/60 rounded-tl-none'
              }`}
            >
              <div className="whitespace-pre-wrap break-words">{msg.content}</div>

              {/* Patch Card */}
              {msg.patch && (
                <div className="mt-3 p-2.5 rounded-lg bg-slate-900/90 border border-slate-700/80 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-emerald-400 flex items-center gap-1">
                      <Zap className="w-3.5 h-3.5 fill-current" />
                      {msg.patch.summary}
                    </span>
                    <span className="text-[9px] uppercase px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 border border-slate-700 font-mono">
                      {msg.patch.type}
                    </span>
                  </div>

                  {/* AST Preview Accordion */}
                  <div>
                    <button
                      onClick={() =>
                        setPreviewPatchId(previewPatchId === msg.id ? null : msg.id)
                      }
                      className="text-[10px] text-slate-400 hover:text-slate-200 flex items-center gap-1 transition-colors"
                    >
                      {previewPatchId === msg.id ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                      <span>블록 AST JSON 보기</span>
                    </button>

                    {previewPatchId === msg.id && (
                      <pre className="mt-1.5 p-2 rounded bg-slate-950 text-[10px] text-emerald-300 font-mono overflow-x-auto max-h-40 border border-slate-800">
                        {JSON.stringify(
                          msg.patch.targetScript || msg.patch.fullProject || msg.patch.variable,
                          null,
                          2
                        )}
                      </pre>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-800">
                    {msg.patchApplied ? (
                      <span className="text-[11px] text-emerald-400 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>엔트리 워크스페이스에 즉시 반영됨</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => handleApplyPatch(msg.id, msg.patch!)}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium transition-colors shadow-sm"
                      >
                        워크스페이스에 적용
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {msg.role === 'user' && (
              <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center flex-shrink-0 text-white mt-0.5 shadow-sm">
                <User className="w-4 h-4" />
              </div>
            )}
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Prompts Carousel */}
      <div className="px-3 py-2 border-t border-slate-800/80 bg-slate-950/40 flex items-center gap-1.5 overflow-x-auto scrollbar-none flex-shrink-0">
        {quickPrompts.map((qp, idx) => (
          <button
            key={idx}
            onClick={() => handleSendMessage(qp.prompt)}
            disabled={isGenerating}
            className="flex-shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium bg-slate-800/90 hover:bg-indigo-600 text-slate-300 hover:text-white border border-slate-700 hover:border-indigo-500 transition-colors disabled:opacity-40"
          >
            {qp.label}
          </button>
        ))}
      </div>

      {/* Error Feedback Loop Banner (if console errors detected) */}
      {consoleErrors.length > 0 && (
        <div className="px-3 py-1.5 bg-amber-950/40 border-t border-amber-900/50 flex items-center justify-between text-[11px] text-amber-300 flex-shrink-0">
          <div className="flex items-center gap-1.5 truncate max-w-[70%]">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-400" />
            <span className="truncate">{consoleErrors[0].message}</span>
          </div>
          <button
            onClick={() =>
              handleSendMessage(
                `현재 발생한 블록 오류를 고쳐줘: ${consoleErrors[0].message}`
              )
            }
            className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium text-[10px] transition-colors flex-shrink-0"
          >
            오류 자동 해결 요청
          </button>
        </div>
      )}

      {/* Input Form */}
      <div className="p-3 bg-slate-950 border-t border-slate-800 flex-shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="flex items-center gap-2 bg-slate-900 border border-slate-700/80 rounded-xl p-1.5 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500 transition-all"
        >
          <textarea
            ref={textareaRef}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSendMessage();
              }
            }}
            placeholder="엔트리봇에게 원하는 기능이나 블록 동작을 말씀해주세요..."
            rows={1}
            disabled={isGenerating}
            className="flex-1 bg-transparent px-2.5 py-1 text-xs text-slate-100 placeholder-slate-500 focus:outline-none resize-none max-h-24"
          />

          <button
            type="submit"
            disabled={!inputText.trim() || isGenerating}
            className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 disabled:hover:bg-indigo-600 transition-colors shadow-sm flex-shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </div>
  );
};
