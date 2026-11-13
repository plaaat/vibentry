import React, {
  Component,
  type ReactNode,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { EntryWorkspace } from './components/EntryWorkspace';
import { ChatPanel } from './components/ChatPanel';
import { AssetManagerModal } from './components/AssetManagerModal';
import { useEntryStore } from './store/useEntryStore';
import {
  Sparkles,
  ChevronRight,
  ChevronLeft,
  Layers,
  Variable,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  GripVertical,
} from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center h-full w-full bg-slate-950 text-slate-100 p-6 text-center">
          <div className="p-3 rounded-2xl bg-rose-500/10 text-rose-400 mb-3 border border-rose-500/20">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h2 className="text-base font-semibold mb-1 text-slate-200">
            컴포넌트 렌더링 중 오류가 발생했습니다
          </h2>
          <p className="text-xs text-rose-400/90 font-mono mb-4 max-w-md bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
            {this.state.error?.message || '알 수 없는 오류'}
          </p>
          <button
            onClick={() => window.location.reload()}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-medium transition-colors shadow-lg shadow-indigo-600/30"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>화면 새로고침</span>
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const { sidebarOpen, setSidebarOpen, isEntryReady, currentProject, isRunning } =
    useEntryStore();

  // Chat width state with localStorage persistence and smart defaults
  const [chatWidth, setChatWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('viventry_chat_width');
        if (saved) {
          const parsed = Number(saved);
          if (!isNaN(parsed) && parsed >= 320 && parsed <= 800) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
      return Math.round(Math.min(Math.max(window.innerWidth * 0.35, 380), 550));
    }
    return 420;
  });

  const [isDragging, setIsDragging] = useState(false);
  const lastWidthRatioRef = useRef<'65/35' | '50/50'>('65/35');

  const objectsCount = currentProject?.objects?.length || 1;
  const variablesCount = currentProject?.variables?.length || 0;
  const scenesCount = currentProject?.scenes?.length || 1;

  // Split-pane divider mouse dragging logic
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const windowWidth = window.innerWidth;
      const newWidth = windowWidth - e.clientX;
      // Min 320px for chat panel, workspace retains at least 420px
      const minW = 320;
      const maxW = Math.max(windowWidth - 420, 360);
      const clampedWidth = Math.min(Math.max(newWidth, minW), maxW);
      setChatWidth(clampedWidth);

      // Trigger EntryJS canvas resizing
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      try {
        localStorage.setItem('viventry_chat_width', String(chatWidth));
      } catch {
        // ignore
      }
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, chatWidth]);

  // Double-click to toggle between 65/35 and 50/50 reset
  const handleDividerDoubleClick = useCallback(() => {
    const windowWidth = window.innerWidth;
    if (lastWidthRatioRef.current === '65/35') {
      const halfWidth = Math.round(windowWidth * 0.5);
      setChatWidth(halfWidth);
      lastWidthRatioRef.current = '50/50';
    } else {
      const defaultWidth = Math.round(windowWidth * 0.35);
      setChatWidth(defaultWidth);
      lastWidthRatioRef.current = '65/35';
    }
    setTimeout(() => {
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    }, 50);
  }, []);

  // Keyboard shortcut: Ctrl+J / Cmd+J to toggle AI Chat Sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'j' || e.key === 'J')) {
        e.preventDefault();
        setSidebarOpen(!sidebarOpen);
        setTimeout(() => {
          const entry = (window as any).Entry;
          if (entry && entry.dispatchEvent) {
            entry.dispatchEvent('windowResized');
          }
        }, 50);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sidebarOpen, setSidebarOpen]);

  // Calculate current split ratio display
  const splitRatioDisplay =
    typeof window !== 'undefined' && window.innerWidth > 0
      ? `${Math.round(((window.innerWidth - chatWidth) / window.innerWidth) * 100)}% / ${Math.round((chatWidth / window.innerWidth) * 100)}%`
      : '65% / 35%';

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans select-none">
      {/* Main Split Layout */}
      <div className="flex-1 flex w-full h-[calc(100vh-28px)] overflow-hidden relative">
        {/* Left: EntryJS Workspace */}
        <div className="flex-1 h-full min-w-0 relative flex flex-col overflow-hidden">
          <ErrorBoundary>
            <EntryWorkspace />
          </ErrorBoundary>
        </div>

        {/* AI Sidebar Toggle Floating Pill when Collapsed */}
        {!sidebarOpen && (
          <button
            onClick={() => {
              setSidebarOpen(true);
              setTimeout(() => {
                const entry = (window as any).Entry;
                if (entry && entry.dispatchEvent) {
                  entry.dispatchEvent('windowResized');
                }
              }, 50);
            }}
            className="absolute top-4 right-4 z-40 flex items-center gap-2 px-3.5 py-2 rounded-full bg-slate-900/90 hover:bg-slate-800 text-white text-xs font-semibold shadow-2xl shadow-indigo-500/25 transition-all border border-indigo-400/30 hover:border-indigo-400/60 active:scale-95 group backdrop-blur-xl"
            title="AI 바이브코딩 패널 열기 (Ctrl+J)"
          >
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-500"></span>
            </span>
            <Sparkles className="w-3.5 h-3.5 text-indigo-400 group-hover:scale-110 transition-transform" />
            <span>AI 패널 열기</span>
            <kbd className="text-[10px] font-mono bg-black/30 text-indigo-200 px-1.5 py-0.5 rounded border border-indigo-400/20">
              Ctrl+J
            </kbd>
            <ChevronLeft className="w-3.5 h-3.5 text-slate-400 group-hover:text-white transition-colors" />
          </button>
        )}

        {/* Draggable Split-Pane Divider */}
        {sidebarOpen && (
          <div
            onMouseDown={handleMouseDown}
            onDoubleClick={handleDividerDoubleClick}
            className={`relative w-2 group cursor-col-resize select-none flex items-center justify-center transition-colors z-30 flex-shrink-0 ${
              isDragging ? 'bg-indigo-600/50' : 'hover:bg-indigo-600/30 bg-slate-900/60'
            }`}
            title="드래그하여 크기 조절 / 더블클릭하여 65:35 또는 50:50 분할 전환"
          >
            {/* Center Hairline */}
            <div
              className={`w-px h-full transition-colors ${
                isDragging ? 'bg-indigo-400' : 'bg-white/10 group-hover:bg-indigo-400/80'
              }`}
            />

            {/* Grab Handle Pill */}
            <div className="absolute top-1/2 -translate-y-1/2 w-3.5 h-14 rounded-full bg-slate-800/95 border border-white/10 group-hover:border-indigo-500/60 shadow-lg flex flex-col items-center justify-center gap-1 opacity-70 group-hover:opacity-100 transition-all pointer-events-none">
              <GripVertical className="w-2.5 h-2.5 text-slate-400 group-hover:text-indigo-300" />
            </div>

            {/* Collapse Button on Hover */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                setSidebarOpen(false);
                setTimeout(() => {
                  const entry = (window as any).Entry;
                  if (entry && entry.dispatchEvent) {
                    entry.dispatchEvent('windowResized');
                  }
                }, 50);
              }}
              className="absolute top-4 -left-2.5 w-6 h-6 rounded-full bg-slate-800/95 border border-white/10 hover:border-indigo-500/60 text-slate-400 hover:text-white flex items-center justify-center shadow-md hover:bg-slate-700 opacity-0 group-hover:opacity-100 transition-all cursor-pointer pointer-events-auto"
              title="사이드 패널 닫기"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Right: AI Chat Panel */}
        {sidebarOpen && (
          <div
            style={{ width: `${chatWidth}px` }}
            className="h-full flex-shrink-0 relative flex flex-col z-20 shadow-2xl transition-all duration-75"
          >
            <ErrorBoundary>
              <ChatPanel />
            </ErrorBoundary>
          </div>
        )}
      </div>

      {/* Entry Official & Custom Asset Popup Manager Modal */}
      <AssetManagerModal />

      {/* Bottom Status Bar (Cursor/Linear Style) */}
      <footer className="h-7 bg-slate-950/95 border-t border-white/10 px-3.5 flex items-center justify-between text-[11px] text-slate-400 flex-shrink-0 select-none backdrop-blur-md">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                isEntryReady
                  ? isRunning
                    ? 'bg-rose-400 animate-ping'
                    : 'bg-emerald-400 shadow-sm shadow-emerald-400/50'
                  : 'bg-amber-400 animate-pulse'
              }`}
            />
            <span className="font-medium text-slate-300">
              {isEntryReady
                ? isRunning
                  ? '실행 중 (Running)'
                  : '대기 중 (Ready)'
                : '엔진 연결 중...'}
            </span>
          </div>

          <div className="h-3 w-px bg-white/10" />

          <div className="flex items-center gap-1">
            <Layers className="w-3 h-3 text-indigo-400" />
            <span>장면 {scenesCount}개</span>
          </div>

          <div className="flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-purple-400" />
            <span>오브젝트 {objectsCount}개</span>
          </div>

          <div className="flex items-center gap-1">
            <Variable className="w-3 h-3 text-emerald-400" />
            <span>변수 {variablesCount}개</span>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <span className="text-[10px] text-slate-500 font-mono hidden sm:inline">
            화면 분할: {sidebarOpen ? splitRatioDisplay : '100%'}
          </span>
          <div className="flex items-center gap-1 text-emerald-400/90 font-medium">
            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
            <span>AST 실시간 동기화</span>
          </div>
          <span className="text-slate-600 font-mono text-[10px]">EntryJS 4.0.23</span>
        </div>
      </footer>
    </div>
  );
};

export default App;
