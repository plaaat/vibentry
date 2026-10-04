import React, { useEffect, useRef } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  Code,
  FileCode,
  Download,
  Upload,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import { syncEngine } from '../lib/syncEngine';
import { exportEntFile, importEntFile } from '../lib/fileManager';

// Module-scoped singleton host to prevent re-initialization crashes
let entryHostDiv: HTMLDivElement | null = null;
let isEntryInitialized = false;

export const EntryWorkspace: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    isEntryReady,
    isRunning,
    workspaceMode,
    setEntryReady,
    setIsRunning,
    setWorkspaceMode,
    currentProject,
  } = useEntryStore();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    if (!entryHostDiv) {
      entryHostDiv = document.createElement('div');
      entryHostDiv.id = 'entry-host-container';
      entryHostDiv.style.width = '100%';
      entryHostDiv.style.height = '100%';
      entryHostDiv.style.position = 'relative';
    }

    container.appendChild(entryHostDiv);

    if (!isEntryInitialized) {
      const initEntry = () => {
        const entry = (window as any).Entry;
        if (!entry || typeof entry.init !== 'function') {
          setTimeout(initEntry, 100);
          return;
        }

        try {
          (window as any).PUBLIC_PATH_FOR_ENTRYJS = '/entryjs/dist/';

          const initOptions = {
            libDir: '/entryjs',
            entryDir: '',
            baseUrl: window.location.origin,
            type: 'workspace',
            textCodingEnable: true,
          };

          entry.creationChangedEvent = new entry.Event(window);
          entry.init(entryHostDiv, initOptions);
          entry.loadProject();

          isEntryInitialized = true;
          setEntryReady(true);

          syncEngine.initListeners();
          syncEngine.syncFromGUI();

          // Force initial layout calculation
          setTimeout(() => {
            if (entry.dispatchEvent) {
              entry.dispatchEvent('windowResized');
            }
          }, 300);
        } catch (err) {
          console.error('Failed to initialize EntryJS:', err);
          useEntryStore.getState().addConsoleError({
            message: `Entry.init 실패: ${err}`,
          });
        }
      };

      initEntry();
    } else {
      // Re-attaching existing instance
      setEntryReady(true);
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    }

    // Handle container resize
    const resizeObserver = new ResizeObserver(() => {
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      if (entryHostDiv && entryHostDiv.parentElement === container) {
        container.removeChild(entryHostDiv);
      }
    };
  }, [setEntryReady]);

  // Run / Stop toggle
  const handleToggleRun = () => {
    const entry = (window as any).Entry;
    if (!entry || !entry.engine) return;

    if (entry.engine.isState('run')) {
      entry.engine.toggleStop();
      setIsRunning(false);
    } else {
      entry.engine.toggleRun();
      setIsRunning(true);
    }
  };

  // Reset project execution
  const handleResetRun = () => {
    const entry = (window as any).Entry;
    if (!entry || !entry.engine) return;

    if (!entry.engine.isState('stop')) {
      entry.engine.toggleStop();
      setIsRunning(false);
    }

    // Reload currently stored project AST to reset positions & variables
    if (currentProject) {
      syncEngine.applyFullProject(currentProject);
    }
  };

  // Workspace Mode toggle (Block / Python)
  const handleToggleMode = (mode: 'block' | 'python') => {
    const entry = (window as any).Entry;
    if (!entry) return;

    const workspace = entry.getMainWS ? entry.getMainWS() : null;
    if (!workspace) return;

    const option: any = {};
    if (mode === 'block') {
      option.boardType = entry.Workspace.MODE_BOARD;
      option.textType = -1;
    } else {
      option.boardType = entry.Workspace.MODE_VIMBOARD;
      option.textType = entry.Vim ? entry.Vim.TEXT_TYPE_PY : 1;
      option.runType = entry.Vim ? entry.Vim.WORKSPACE_MODE : 1;
    }

    try {
      workspace.setMode(option);
      setWorkspaceMode(mode);
    } catch (e) {
      console.warn('Mode change failed:', e);
    }
  };

  // File Upload
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const result = await importEntFile(buffer);
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `📁 '${file.name}' 프로젝트가 성공적으로 로드되었습니다! (에셋 ${result.assetsCount}개)`,
      });
    } catch (err: any) {
      alert(`프로젝트 불러오기 실패: ${err.message || err}`);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // File Export (.ent download)
  const handleExport = async () => {
    try {
      const projName = currentProject?.name || 'viventry_project';
      await exportEntFile(projName);
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `💾 '${projName}.ent' 파일로 다운로드가 완료되었습니다.`,
      });
    } catch (err: any) {
      alert(`프로젝트 내보내기 실패: ${err.message || err}`);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-slate-950 overflow-hidden">
      {/* Top Workspace Toolbar */}
      <header className="h-12 bg-slate-900 border-b border-slate-800 px-4 flex items-center justify-between flex-shrink-0 z-10 select-none">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-emerald-500 animate-pulse shadow-sm shadow-emerald-500/50" />
            <h1 className="text-sm font-semibold tracking-wide text-slate-100 flex items-center gap-1.5">
              <span>VIVENTRY</span>
              <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                IDE
              </span>
            </h1>
          </div>

          <div className="h-4 w-px bg-slate-700 mx-1" />

          {/* Run / Stop Controls */}
          <div className="flex items-center gap-1 bg-slate-800/80 p-1 rounded-lg border border-slate-700/60">
            <button
              onClick={handleToggleRun}
              disabled={!isEntryReady}
              className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-all ${
                isRunning
                  ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-sm shadow-rose-600/30'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm shadow-emerald-600/30'
              } disabled:opacity-40 disabled:cursor-not-allowed`}
              title={isRunning ? '프로젝트 정지' : '프로젝트 실행'}
            >
              {isRunning ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>정지</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>시작하기</span>
                </>
              )}
            </button>

            <button
              onClick={handleResetRun}
              disabled={!isEntryReady}
              className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-700/60 transition-colors disabled:opacity-40"
              title="처음 상태로 리셋"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Block / Python Mode switch */}
          <div className="flex items-center bg-slate-800/80 p-0.5 rounded-lg border border-slate-700/60">
            <button
              onClick={() => handleToggleMode('block')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                workspaceMode === 'block'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Code className="w-3.5 h-3.5" />
              <span>블록</span>
            </button>
            <button
              onClick={() => handleToggleMode('python')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                workspaceMode === 'python'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileCode className="w-3.5 h-3.5" />
              <span>엔트리파이선</span>
            </button>
          </div>
        </div>

        {/* Right action tools: .ent File Import/Export */}
        <div className="flex items-center gap-2">
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept=".ent"
            className="hidden"
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 transition-colors"
            title=".ent 프로젝트 파일 불러오기"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>.ent 열기</span>
          </button>

          <button
            onClick={handleExport}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 transition-colors"
            title="현재 프로젝트를 .ent 파일로 내보내기"
          >
            <Download className="w-3.5 h-3.5" />
            <span>.ent 저장</span>
          </button>
        </div>
      </header>

      {/* Main Entry Container Area */}
      <div className="flex-1 w-full h-full relative overflow-hidden bg-slate-900">
        {!isEntryReady && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur-sm text-slate-300 gap-3">
            <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-mono tracking-wider">EntryJS 워크스페이스 엔진 로딩 중...</p>
          </div>
        )}
        <div
          ref={containerRef}
          className="w-full h-full entry-workspace-container"
          style={{ width: '100%', height: '100%' }}
        />
      </div>
    </div>
  );
};
