import React from 'react';
import { EntryWorkspace } from './components/EntryWorkspace';
import { ChatPanel } from './components/ChatPanel';
import { useEntryStore } from './store/useEntryStore';
import { Sparkles, ChevronRight, ChevronLeft, Layers, Variable, CheckCircle2 } from 'lucide-react';

export const App: React.FC = () => {
  const { sidebarOpen, setSidebarOpen, isEntryReady, currentProject, isRunning } = useEntryStore();
  const chatWidth = 380;

  const objectsCount = currentProject?.objects?.length || 1;
  const variablesCount = currentProject?.variables?.length || 0;

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans">
      {/* Main Split Layout */}
      <div className="flex-1 flex w-full h-[calc(100vh-28px)] overflow-hidden relative">
        {/* Left: EntryJS Workspace */}
        <div className="flex-1 h-full min-w-0 relative flex flex-col overflow-hidden">
          <EntryWorkspace />
        </div>

        {/* AI Sidebar Toggle floating pill when collapsed */}
        {!sidebarOpen && (
          <button
            onClick={() => setSidebarOpen(true)}
            className="absolute top-16 right-4 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium shadow-lg shadow-indigo-600/30 transition-all border border-indigo-400/30"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>AI 패널 열기</span>
            <ChevronLeft className="w-3 h-3 ml-0.5" />
          </button>
        )}

        {/* Right: AI Chat Panel */}
        {sidebarOpen && (
          <div
            style={{ width: `${chatWidth}px` }}
            className="h-full flex-shrink-0 relative transition-all duration-150 flex flex-col z-20 shadow-2xl"
          >
            {/* Collapse toggle icon */}
            <button
              onClick={() => setSidebarOpen(false)}
              className="absolute top-3.5 -left-3 z-30 w-6 h-6 rounded-full bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center shadow transition-colors"
              title="사이드 패널 닫기"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <ChatPanel />
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <footer className="h-7 bg-slate-950 border-t border-slate-800/80 px-3 flex items-center justify-between text-[11px] text-slate-400 flex-shrink-0 select-none">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                isEntryReady
                  ? isRunning
                    ? 'bg-emerald-400 animate-ping'
                    : 'bg-emerald-500'
                  : 'bg-amber-500 animate-pulse'
              }`}
            />
            <span className="font-medium text-slate-300">
              {isEntryReady ? (isRunning ? '실행 중 (Running)' : '대기 중 (Ready)') : '엔진 연결 중...'}
            </span>
          </div>

          <div className="h-3 w-px bg-slate-800" />

          <div className="flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-slate-500" />
            <span>오브젝트 {objectsCount}개</span>
          </div>

          <div className="flex items-center gap-1">
            <Variable className="w-3.5 h-3.5 text-slate-500" />
            <span>변수 {variablesCount}개</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 text-emerald-400/90">
            <CheckCircle2 className="w-3 h-3" />
            <span>AST 실시간 양방향 동기화 활성</span>
          </div>
          <span className="text-slate-600 font-mono">EntryJS 4.0.23</span>
        </div>
      </footer>
    </div>
  );
};

export default App;
