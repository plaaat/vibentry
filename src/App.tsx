import React, {
  Component,
  type ReactNode,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import {
  EntryWorkspace,
  notifyEntryWorkspaceResize,
} from './components/EntryWorkspace';
import { ChatPanel } from './components/ChatPanel';
import { AssetManagerModal } from './components/AssetManagerModal';
import { useEntryStore } from './store/useEntryStore';
import {
  ChevronRight,
  PanelRightOpen,
  AlertTriangle,
  RotateCcw,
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
        <div className="flex flex-col items-center justify-center h-full w-full bg-zinc-50 text-zinc-900 p-6 text-center">
          <div className="p-3 rounded-xl bg-rose-50 text-rose-600 mb-3 border border-rose-200">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-sm font-semibold mb-1 text-zinc-900">
            컴포넌트 렌더링 중 오류가 발생했습니다
          </h2>
          <p className="text-xs text-rose-600 font-mono mb-4 max-w-md bg-white p-2.5 rounded-lg border border-zinc-200">
            {this.state.error?.message || '알 수 없는 오류'}
          </p>
          <button
            onClick={() => window.location.reload()}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 text-white rounded-lg text-xs font-medium transition-colors"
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
  const { sidebarOpen, setSidebarOpen } = useEntryStore();

  // Chat width state with localStorage persistence and balanced defaults
  const [chatWidth, setChatWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved =
          localStorage.getItem('vibentry_chat_width') ||
          localStorage.getItem('viventry_chat_width');
        if (saved) {
          const parsed = Number(saved);
          if (!isNaN(parsed) && parsed >= 340 && parsed <= 760) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
      return Math.round(Math.min(Math.max(window.innerWidth * 0.34, 380), 500));
    }
    return 420;
  });

  const [isDragging, setIsDragging] = useState(false);
  const lastWidthRatioRef = useRef<'66/34' | '50/50'>('66/34');
  const resizeRafOuterRef = useRef<number | null>(null);
  const resizeRafInnerRef = useRef<number | null>(null);

  const cancelPendingResizeRaf = useCallback(() => {
    if (resizeRafOuterRef.current !== null) {
      cancelAnimationFrame(resizeRafOuterRef.current);
      resizeRafOuterRef.current = null;
    }
    if (resizeRafInnerRef.current !== null) {
      cancelAnimationFrame(resizeRafInnerRef.current);
      resizeRafInnerRef.current = null;
    }
  }, []);

  // Wait two animation frames so React commits and flex container layout width settles
  const scheduleResizeNotify = useCallback(() => {
    cancelPendingResizeRaf();
    resizeRafOuterRef.current = requestAnimationFrame(() => {
      resizeRafOuterRef.current = null;
      resizeRafInnerRef.current = requestAnimationFrame(() => {
        resizeRafInnerRef.current = null;
        notifyEntryWorkspaceResize();
      });
    });
  }, [cancelPendingResizeRaf]);

  useEffect(() => {
    return () => cancelPendingResizeRaf();
  }, [cancelPendingResizeRaf]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const windowWidth = window.innerWidth;
      const newWidth = windowWidth - e.clientX;
      const minW = 340;
      const maxW = Math.max(windowWidth - 520, 380);
      const clampedWidth = Math.min(Math.max(newWidth, minW), maxW);
      setChatWidth(clampedWidth);

      notifyEntryWorkspaceResize();
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      try {
        localStorage.setItem('vibentry_chat_width', String(chatWidth));
      } catch {
        // ignore
      }
      notifyEntryWorkspaceResize();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, chatWidth]);

  // Double-click divider to toggle 66/34 and 50/50 split
  const handleDividerDoubleClick = useCallback(() => {
    const windowWidth = window.innerWidth;
    if (lastWidthRatioRef.current === '66/34') {
      setChatWidth(Math.round(windowWidth * 0.5));
      lastWidthRatioRef.current = '50/50';
    } else {
      setChatWidth(Math.round(Math.min(Math.max(windowWidth * 0.34, 380), 500)));
      lastWidthRatioRef.current = '66/34';
    }
    scheduleResizeNotify();
  }, [scheduleResizeNotify]);

  // Keyboard shortcut: Ctrl+J / Cmd+J to toggle AI Assistant Sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'j' || e.key === 'J')) {
        e.preventDefault();
        setSidebarOpen(!sidebarOpen);
        scheduleResizeNotify();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sidebarOpen, setSidebarOpen, scheduleResizeNotify]);

  return (
    <div className="flex h-screen w-screen bg-zinc-100 text-zinc-900 overflow-hidden font-sans select-none relative">
      {/* Left: EntryJS Studio Workspace */}
      <div className="flex-1 h-full min-w-0 relative flex flex-col overflow-hidden">
        <ErrorBoundary>
          <EntryWorkspace />
        </ErrorBoundary>
      </div>

      {/* Reopen AI Sidebar Button when Collapsed */}
      {!sidebarOpen && (
        <button
          onClick={() => {
            setSidebarOpen(true);
            scheduleResizeNotify();
          }}
          className="absolute top-2 right-3 z-40 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white hover:bg-zinc-50 text-zinc-800 text-xs font-medium shadow-sm border border-zinc-200 transition-colors cursor-pointer"
          title="AI 어시스턴트 열기 (Ctrl+J)"
        >
          <PanelRightOpen className="w-3.5 h-3.5 text-zinc-600" />
          <span>AI 도우미</span>
          <kbd className="text-[10px] font-mono text-zinc-400 bg-zinc-100 px-1 py-0.2 rounded border border-zinc-200">
            Ctrl+J
          </kbd>
        </button>
      )}

      {/* Minimalist Split-Pane Divider */}
      {sidebarOpen && (
        <div
          onMouseDown={handleMouseDown}
          onDoubleClick={handleDividerDoubleClick}
          className={`relative w-1.5 group cursor-col-resize select-none flex items-center justify-center transition-colors z-30 flex-shrink-0 ${
            isDragging ? 'bg-blue-500/20' : 'bg-zinc-200/70 hover:bg-zinc-300/70'
          }`}
          title="드래그하여 크기 조절 (더블클릭으로 분할 비율 전환)"
        >
          <div
            className={`w-px h-full transition-colors ${
              isDragging ? 'bg-blue-500' : 'bg-zinc-200 group-hover:bg-zinc-400'
            }`}
          />

          {/* Subtle Collapse Button on Hover */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              setSidebarOpen(false);
              scheduleResizeNotify();
            }}
            className="absolute top-3 -left-2.5 w-5 h-6 rounded-md bg-white border border-zinc-200 text-zinc-500 hover:text-zinc-900 flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
            title="AI 패널 닫기 (Ctrl+J)"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Right: AI Assistant Panel */}
      {sidebarOpen && (
        <div
          style={{ width: `${chatWidth}px` }}
          className="h-full flex-shrink-0 relative flex flex-col z-20 bg-white"
        >
          <ErrorBoundary>
            <ChatPanel />
          </ErrorBoundary>
        </div>
      )}

      {/* Unified Entry Official & Custom Asset Popup Manager Modal */}
      <AssetManagerModal />
    </div>
  );
};

export default App;
