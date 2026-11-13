import React, { useState, useMemo, useRef, useEffect, useId } from 'react';
import {
  X,
  Search,
  Sparkles,
  Upload,
  PlusCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Volume2,
  Play,
  Pause,
  Type,
  Paintbrush,
  FolderOpen,
  Blocks,
  Table as TableIcon,
  RotateCcw,
  Eraser,
  Square,
  Circle,
  Minus,
  CheckCircle2,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import type { EntryPicture, EntrySound } from '../types/entry';
import {
  OFFICIAL_CATEGORIES,
  loadOfficialSpriteCatalog,
  searchOfficialCatalog,
  convertOfficialSpriteToPictures,
  getOfficialSpriteThumbUrl,
  type EntryOfficialSprite,
} from '../lib/entryOfficialCatalog';
import {
  BUILT_IN_SPRITES,
  BUILT_IN_SOUNDS,
  EXPANSION_BLOCK_CATALOG,
  AI_UTILIZE_BLOCK_CATALOG,
  BUILT_IN_DATA_TABLES,
  type BuiltInSpriteItem,
  type BuiltInSoundItem,
  type DataTablePreset,
} from '../data/builtInAssets';
import { popupManager } from '../lib/popupManager';
import { syncEngine } from '../lib/syncEngine';

type MainTab = 'library' | 'textbox' | 'drawing' | 'upload' | 'expansion' | 'table';
type LibrarySubFilter = 'all' | 'sprites' | 'pictures' | 'sounds';

// Prevent duplicate modal rendering if both App.tsx and EntryWorkspace.tsx render this component
const activeModalInstances = new Set<string>();

export const AssetManagerModal: React.FC = () => {
  const instanceId = useId();
  const {
    isObjectLibraryOpen,
    activeModalType,
    closeAssetModal,
    setObjectLibraryOpen,
    selectedObjectId,
  } = useEntryStore();

  useEffect(() => {
    activeModalInstances.add(instanceId);
    return () => {
      activeModalInstances.delete(instanceId);
    };
  }, [instanceId]);

  // Main navigation tab
  const [activeTab, setActiveTab] = useState<MainTab>('library');
  const [librarySubFilter, setLibrarySubFilter] = useState<LibrarySubFilter>('all');

  // Official & Built-in Library State
  const [officialSprites, setOfficialSprites] = useState<EntryOfficialSprite[]>([]);
  const [isLoadingOfficial, setIsLoadingOfficial] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 24;

  // Selected item
  const [selectedOfficialSprite, setSelectedOfficialSprite] = useState<EntryOfficialSprite | null>(null);
  const [selectedBuiltInSprite, setSelectedBuiltInSprite] = useState<BuiltInSpriteItem | null>(null);
  const [selectedSound, setSelectedSound] = useState<BuiltInSoundItem | null>(null);
  const [selectedCostumeIndex, setSelectedCostumeIndex] = useState(0);

  // Audio preview
  const [playingSoundId, setPlayingSoundId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Common object settings
  const [objName, setObjName] = useState('엔트리봇');
  const [posX, setPosX] = useState(0);
  const [posY, setPosY] = useState(0);

  // TextBox State
  const [textBoxContent, setTextBoxContent] = useState('안녕, 엔트리!');
  const [textColor, setTextColor] = useState('#1e293b');
  const [bgColor, setBgColor] = useState('transparent');
  const [fontSize, setFontSize] = useState(24);
  const [isLineBreak, setIsLineBreak] = useState(false);

  // Direct Drawing Canvas State
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawingTool, setDrawingTool] = useState<'pen' | 'eraser' | 'line' | 'rect' | 'circle'>('pen');
  const [brushColor, setBrushColor] = useState('#3b82f6');
  const [brushSize, setBrushSize] = useState(4);
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawStartPos, setDrawStartPos] = useState<{ x: number; y: number } | null>(null);
  const [canvasSnapshot, setCanvasSnapshot] = useState<ImageData | null>(null);

  // Custom File Upload State
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedPreview, setUploadedPreview] = useState<string | null>(null);
  const [uploadedMediaType, setUploadedMediaType] = useState<'image' | 'audio' | null>(null);
  const [uploadedDimension, setUploadedDimension] = useState<{ width: number; height: number } | null>(null);
  const [uploadedDuration, setUploadedDuration] = useState<number | null>(null);
  const [uploadedName, setUploadedName] = useState('');
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Expansion & AI Blocks State
  const [expansionFilter, setExpansionFilter] = useState<'all' | 'expansion' | 'aiUtilize'>('all');
  const [activeBlocksState, setActiveBlocksState] = useState<Record<string, boolean>>({});

  // Data Table State
  const [selectedTablePreset, setSelectedTablePreset] = useState<DataTablePreset>(BUILT_IN_DATA_TABLES[0]);

  // Adjust active tab based on activeModalType
  useEffect(() => {
    if (!activeModalType) return;
    queueMicrotask(() => {
      setSelectedCategory('all');
      setSearchQuery('');
      setPage(1);
      if (activeModalType === 'sprite') {
        setActiveTab('library');
        setLibrarySubFilter('all');
      } else if (activeModalType === 'picture') {
        setActiveTab('library');
        setLibrarySubFilter('pictures');
      } else if (activeModalType === 'sound') {
        setActiveTab('library');
        setLibrarySubFilter('sounds');
      } else if (activeModalType === 'expansion') {
        setActiveTab('expansion');
        setExpansionFilter('expansion');
      } else if (activeModalType === 'aiUtilize') {
        setActiveTab('expansion');
        setExpansionFilter('aiUtilize');
      } else if (activeModalType === 'table') {
        setActiveTab('table');
      }
    });
  }, [activeModalType]);

  // Reset category and search when opening via toolbar button (+ 오브젝트 추가)
  useEffect(() => {
    if (isObjectLibraryOpen) {
      queueMicrotask(() => {
        setSelectedCategory('all');
        setSearchQuery('');
        setPage(1);
      });
    }
  }, [isObjectLibraryOpen]);

  // Load official catalog
  useEffect(() => {
    if (!isObjectLibraryOpen && !activeModalType) return;
    let isMounted = true;
    queueMicrotask(() => {
      if (isMounted) setIsLoadingOfficial(true);
    });
    loadOfficialSpriteCatalog()
      .then((sprites) => {
        if (isMounted) {
          setOfficialSprites(sprites);
          setIsLoadingOfficial(false);
        }
      })
      .catch((err) => {
        console.error('Failed to load official catalog:', err);
        if (isMounted) setIsLoadingOfficial(false);
      });
    return () => {
      isMounted = false;
    };
  }, [isObjectLibraryOpen, activeModalType]);

  // Update active blocks map
  useEffect(() => {
    if (activeTab !== 'expansion') return;
    const nextState: Record<string, boolean> = {};
    for (const item of EXPANSION_BLOCK_CATALOG) {
      nextState[item.name] = popupManager.isExpansionActive(item.name);
    }
    for (const item of AI_UTILIZE_BLOCK_CATALOG) {
      nextState[item.name] = popupManager.isAIUtilizeActive(item.name);
    }
    queueMicrotask(() => {
      setActiveBlocksState(nextState);
    });
  }, [activeTab]);

  // Handle modal close
  const handleClose = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      setPlayingSoundId(null);
    }
    popupManager.closePopup();
    closeAssetModal();
    setObjectLibraryOpen(false);
    setSelectedCategory('all');
    setSearchQuery('');
    setPage(1);
    setSelectedOfficialSprite(null);
    setSelectedBuiltInSprite(null);
    setSelectedSound(null);
  };

  // Sound Preview Player
  const togglePlaySound = (sound: BuiltInSoundItem) => {
    if (playingSoundId === sound.id) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setPlayingSoundId(null);
      return;
    }

    if (audioRef.current) {
      audioRef.current.pause();
    }

    const audio = new Audio(sound.fileurl);
    audioRef.current = audio;
    setPlayingSoundId(sound.id);
    audio.onended = () => setPlayingSoundId(null);
    audio.onerror = () => setPlayingSoundId(null);
    audio.play().catch(() => setPlayingSoundId(null));
  };

  // Filtered official & built-in library sprites
  const filteredOfficialSprites = useMemo(() => {
    let list = officialSprites;
    if (searchQuery.trim()) {
      if (selectedCategory && selectedCategory !== 'all') {
        const catList = list.filter((s) => s.category?.main === selectedCategory);
        const catResults = searchOfficialCatalog(catList, searchQuery.trim());
        if (catResults.length > 0) return catResults;
      }
      return searchOfficialCatalog(list, searchQuery.trim());
    }
    if (selectedCategory && selectedCategory !== 'all') {
      return list.filter((s) => s.category?.main === selectedCategory);
    }
    return list;
  }, [officialSprites, selectedCategory, searchQuery]);

  const filteredBuiltInSprites = useMemo(() => {
    let list = BUILT_IN_SPRITES;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      if (selectedCategory && selectedCategory !== 'all') {
        const catResults = list.filter((s) => s.category === selectedCategory && s.name.toLowerCase().includes(q));
        if (catResults.length > 0) return catResults;
      }
      return list.filter((s) => s.name.toLowerCase().includes(q));
    }
    if (selectedCategory && selectedCategory !== 'all') {
      return list.filter((s) => s.category === selectedCategory);
    }
    return list;
  }, [selectedCategory, searchQuery]);

  const filteredSounds = useMemo(() => {
    let list = BUILT_IN_SOUNDS;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter((s) => s.name.toLowerCase().includes(q));
    }
    return list;
  }, [searchQuery]);

  // Paginated official sprites
  const totalPages = Math.ceil(filteredOfficialSprites.length / pageSize) || 1;
  const currentOfficialPageItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredOfficialSprites.slice(start, start + pageSize);
  }, [filteredOfficialSprites, page]);

  // Select sprite or item
  const handleSelectOfficialSprite = (sprite: EntryOfficialSprite) => {
    setSelectedOfficialSprite(sprite);
    setSelectedBuiltInSprite(null);
    setSelectedSound(null);
    setSelectedCostumeIndex(0);
    setObjName(sprite.name);
  };

  const handleSelectBuiltInSprite = (sprite: BuiltInSpriteItem) => {
    setSelectedBuiltInSprite(sprite);
    setSelectedOfficialSprite(null);
    setSelectedSound(null);
    setSelectedCostumeIndex(0);
    setObjName(sprite.name);
  };

  const handleSelectSound = (sound: BuiltInSoundItem) => {
    setSelectedSound(sound);
    setSelectedBuiltInSprite(null);
    setSelectedOfficialSprite(null);
    setObjName(sound.name);
    togglePlaySound(sound);
  };

  // Canvas drawing handlers
  useEffect(() => {
    if (activeTab !== 'drawing') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Fill initial transparent / white background
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }, [activeTab]);

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    setIsDrawing(true);
    setDrawStartPos({ x, y });
    setCanvasSnapshot(ctx.getImageData(0, 0, canvas.width, canvas.height));

    if (drawingTool === 'pen' || drawingTool === 'eraser') {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.strokeStyle = drawingTool === 'eraser' ? '#0f172a' : brushColor;
      ctx.lineWidth = brushSize;
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing || !drawStartPos) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (drawingTool === 'pen' || drawingTool === 'eraser') {
      ctx.lineTo(x, y);
      ctx.stroke();
    } else if (canvasSnapshot) {
      // Shape preview: restore snapshot first
      ctx.putImageData(canvasSnapshot, 0, 0);
      ctx.beginPath();
      ctx.strokeStyle = brushColor;
      ctx.lineWidth = brushSize;

      if (drawingTool === 'line') {
        ctx.moveTo(drawStartPos.x, drawStartPos.y);
        ctx.lineTo(x, y);
        ctx.stroke();
      } else if (drawingTool === 'rect') {
        ctx.strokeRect(
          drawStartPos.x,
          drawStartPos.y,
          x - drawStartPos.x,
          y - drawStartPos.y
        );
      } else if (drawingTool === 'circle') {
        const radius = Math.sqrt(
          Math.pow(x - drawStartPos.x, 2) + Math.pow(y - drawStartPos.y, 2)
        );
        ctx.arc(drawStartPos.x, drawStartPos.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  };

  const handleCanvasMouseUp = () => {
    setIsDrawing(false);
    setDrawStartPos(null);
    setCanvasSnapshot(null);
  };

  const handleClearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  // File Upload Handlers
  const processUploadedFile = (file: File) => {
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|svg|webp|gif)$/i.test(file.name);
    const isAudio = file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/i.test(file.name);

    if (!isImage && !isAudio) {
      alert('지원되지 않는 파일 형식입니다. 이미지(PNG, JPG, SVG) 또는 오디오(MP3, WAV) 파일을 선택해주세요.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setUploadedFile(file);
      setUploadedPreview(dataUrl);
      setUploadedName(file.name.replace(/\.[^/.]+$/, ''));
      setObjName(file.name.replace(/\.[^/.]+$/, ''));

      if (isImage) {
        setUploadedMediaType('image');
        const img = new Image();
        img.onload = () => {
          setUploadedDimension({
            width: Math.max(20, Math.min(img.naturalWidth || 150, 960)),
            height: Math.max(20, Math.min(img.naturalHeight || 150, 540)),
          });
        };
        img.src = dataUrl;
      } else if (isAudio) {
        setUploadedMediaType('audio');
        const aud = new Audio(dataUrl);
        aud.onloadedmetadata = () => {
          setUploadedDuration(Number(aud.duration.toFixed(2)) || 1.0);
        };
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDropFile = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processUploadedFile(file);
  };

  // Toggle Expansion or AI Utilize block
  const handleToggleBlock = (item: { name: string; category: 'expansion' | 'aiUtilize' }) => {
    const isActive = !!activeBlocksState[item.name];
    if (item.category === 'expansion') {
      if (isActive) {
        popupManager.removeExpansionBlocks([item.name]);
      } else {
        popupManager.addExpansionBlocks([item.name]);
      }
    } else {
      if (isActive) {
        popupManager.removeAIUtilizeBlocks([item.name]);
      } else {
        popupManager.addAIUtilizeBlocks([item.name]);
      }
    }
    setActiveBlocksState((prev) => ({ ...prev, [item.name]: !isActive }));
  };

  // Main Action: Inject Asset into Entry
  const handleConfirmAdd = () => {
    // 1. Library Tab
    if (activeTab === 'library') {
      // Adding a sound
      if (selectedSound) {
        const res = popupManager.addSound(selectedSound);
        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🎵 효과음 **'${selectedSound.name}'** 이(가) 오브젝트에 추가되었습니다!`,
          });
        } else {
          alert(res.error || '소리 추가 실패');
        }
        return;
      }

      // Adding a costume (Picture mode)
      if (activeModalType === 'picture') {
        let picToAdd: EntryPicture | null = null;
        if (selectedBuiltInSprite) {
          picToAdd = selectedBuiltInSprite.pictures[selectedCostumeIndex] || selectedBuiltInSprite.pictures[0];
        } else if (selectedOfficialSprite) {
          const pics = convertOfficialSpriteToPictures(selectedOfficialSprite, selectedObjectId || 'obj');
          picToAdd = pics[selectedCostumeIndex] || pics[0];
        }

        if (!picToAdd) {
          alert('추가할 모양을 선택해주세요.');
          return;
        }

        const res = popupManager.addPicture(picToAdd);
        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🎨 새 모양 **'${picToAdd.name}'** 이(가) 현재 오브젝트에 추가되었습니다!`,
          });
        } else {
          alert(res.error || '모양 추가 실패');
        }
        return;
      }

      // Adding a sprite (Official or Built-in)
      if (selectedBuiltInSprite) {
        const name = objName.trim() || selectedBuiltInSprite.name;
        const res = syncEngine.addObject({
          name,
          pictures: selectedBuiltInSprite.pictures,
          isBackground: selectedBuiltInSprite.isBackground,
          x: selectedBuiltInSprite.isBackground ? 0 : Number(posX) || 0,
          y: selectedBuiltInSprite.isBackground ? 0 : Number(posY) || 0,
        });

        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🌟 내장 에셋 **'${name}'** 이(가) 무대에 추가되었습니다!`,
          });
          handleClose();
        } else {
          alert(res.error || '오브젝트 추가 실패');
        }
        return;
      }

      if (selectedOfficialSprite) {
        const name = objName.trim() || selectedOfficialSprite.name;
        const objectId = `obj_${Date.now().toString(36)}`;
        const pictures = convertOfficialSpriteToPictures(selectedOfficialSprite, objectId);
        const isBackground = selectedOfficialSprite.category?.main === 'background';

        const res = syncEngine.addObject({
          name,
          officialSpriteId: selectedOfficialSprite.id,
          officialSpriteName: selectedOfficialSprite.name,
          pictures,
          isBackground,
          x: isBackground ? 0 : Number(posX) || 0,
          y: isBackground ? 0 : Number(posY) || 0,
        });

        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🌟 엔트리 공식 에셋 **'${name}'** (모양 ${pictures.length}개)이(가) 무대에 추가되었습니다!`,
          });
          handleClose();
        } else {
          alert(res.error || '오브젝트 추가 실패');
        }
        return;
      }

      alert('추가할 스프라이트나 에셋을 선택해주세요.');
      return;
    }

    // 2. TextBox Tab
    if (activeTab === 'textbox') {
      const finalName = objName.trim() || '글상자';
      const res = popupManager.addTextBox(textBoxContent || finalName, {
        name: finalName,
        x: Number(posX) || 0,
        y: Number(posY) || 0,
        colour: textColor,
        bgColor: bgColor,
        font: `${fontSize}px NanumGothic`,
        lineBreak: isLineBreak,
      });

      if (res.success) {
        useEntryStore.getState().addMessage({
          role: 'system',
          content: `📝 글상자 **'${finalName}'** 오브젝트가 무대에 추가되었습니다!`,
        });
      } else {
        alert(res.error || '글상자 추가 실패');
      }
      return;
    }

    // 3. Direct Drawing Tab
    if (activeTab === 'drawing') {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dataUrl = canvas.toDataURL('image/png');
      const finalName = objName.trim() || '직접 그린 그림';

      const pic: EntryPicture = {
        id: `draw_${Date.now().toString(36)}`,
        name: finalName,
        fileurl: dataUrl,
        thumbUrl: dataUrl,
        imageType: 'png',
        dimension: { width: canvas.width, height: canvas.height },
      };

      if (activeModalType === 'picture') {
        const res = popupManager.addPicture(pic);
        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🎨 직접 그린 모양 **'${finalName}'** 이(가) 오브젝트에 추가되었습니다!`,
          });
        }
      } else {
        const res = syncEngine.addObject({
          name: finalName,
          pictures: [pic],
          x: Number(posX) || 0,
          y: Number(posY) || 0,
        });
        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🖌️ 직접 그린 오브젝트 **'${finalName}'** 이(가) 무대에 추가되었습니다!`,
          });
          handleClose();
        }
      }
      return;
    }

    // 4. File Upload Tab
    if (activeTab === 'upload') {
      if (!uploadedFile || !uploadedPreview) {
        alert('업로드할 파일을 먼저 선택해주세요.');
        return;
      }

      const finalName = uploadedName.trim() || '업로드 에셋';

      if (uploadedMediaType === 'audio') {
        const snd: EntrySound = {
          id: `up_snd_${Date.now().toString(36)}`,
          name: finalName,
          fileurl: uploadedPreview,
          duration: uploadedDuration || 1.0,
          ext: `.${uploadedFile.name.split('.').pop() || 'mp3'}`,
        };
        const res = popupManager.addSound(snd);
        if (res.success) {
          useEntryStore.getState().addMessage({
            role: 'system',
            content: `🎵 업로드한 오디오 **'${finalName}'** 이(가) 오브젝트에 추가되었습니다!`,
          });
        }
      } else {
        const isSvg = uploadedFile.type === 'image/svg+xml' || uploadedFile.name.toLowerCase().endsWith('.svg');
        const pic: EntryPicture = {
          id: `up_pic_${Date.now().toString(36)}`,
          name: finalName,
          fileurl: uploadedPreview,
          thumbUrl: uploadedPreview,
          imageType: isSvg ? 'svg' : 'png',
          dimension: uploadedDimension || { width: 120, height: 120 },
        };

        if (activeModalType === 'picture') {
          const res = popupManager.addPicture(pic);
          if (res.success) {
            useEntryStore.getState().addMessage({
              role: 'system',
              content: `📁 업로드한 모양 **'${finalName}'** 이(가) 오브젝트에 추가되었습니다!`,
            });
          }
        } else {
          const res = syncEngine.addObject({
            name: finalName,
            pictures: [pic],
            x: Number(posX) || 0,
            y: Number(posY) || 0,
          });
          if (res.success) {
            useEntryStore.getState().addMessage({
              role: 'system',
              content: `📁 업로드한 이미지 오브젝트 **'${finalName}'** 이(가) 무대에 추가되었습니다!`,
            });
            handleClose();
          }
        }
      }
      return;
    }

    // 5. Data Table Tab
    if (activeTab === 'table') {
      const res = popupManager.addDataTable(selectedTablePreset);
      if (res.success) {
        useEntryStore.getState().addMessage({
          role: 'system',
          content: `📊 데이터 테이블 **'${selectedTablePreset.name}'** 이(가) 프로젝트에 추가되었습니다!`,
        });
      }
      return;
    }

    // 6. Expansion Tab
    handleClose();
  };

  // Only render one active modal instance if multiple components mount
  const isFirstInstance = Array.from(activeModalInstances)[0] === instanceId;
  if (!isFirstInstance) return null;

  const isOpen = isObjectLibraryOpen || activeModalType !== null;
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-200"
      onClick={handleClose}
    >
      <div
        className="relative flex flex-col w-full max-w-6xl h-[88vh] bg-slate-900/95 border border-white/10 rounded-2xl shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-slate-900/60 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-gradient-to-tr from-blue-600/30 to-sky-400/30 border border-blue-500/20 text-sky-400">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                오브젝트 보관함
                <span className="text-xs font-normal px-2 py-0.5 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400">
                  에셋 매니저
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                2,146+ 엔트리 공식 에셋, 글상자, 직접 그리기, 파일 업로드, 확장 및 AI 블록
              </p>
            </div>
          </div>

          {/* Tab Navigation Pill Bar */}
          <div className="flex items-center p-1 bg-slate-800/80 border border-white/5 rounded-xl">
            <button
              onClick={() => setActiveTab('library')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'library'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>라이브러리 (공식 에셋)</span>
            </button>
            <button
              onClick={() => setActiveTab('textbox')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'textbox'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Type className="w-3.5 h-3.5" />
              <span>글상자</span>
            </button>
            <button
              onClick={() => setActiveTab('drawing')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'drawing'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Paintbrush className="w-3.5 h-3.5" />
              <span>직접 그리기</span>
            </button>
            <button
              onClick={() => setActiveTab('upload')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'upload'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>파일 업로드</span>
            </button>
            <button
              onClick={() => setActiveTab('expansion')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'expansion'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Blocks className="w-3.5 h-3.5" />
              <span>확장 & AI</span>
            </button>
            <button
              onClick={() => setActiveTab('table')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                activeTab === 'table'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/25'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <TableIcon className="w-3.5 h-3.5" />
              <span>데이터 테이블</span>
            </button>
          </div>

          <button
            onClick={handleClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab 1: Library (Official + Built-in Sprites / Sounds) */}
        {activeTab === 'library' && (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Top Filter and Search Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-b border-white/5 bg-slate-900/40">
              {/* Sub-type filters: all / sprites / pictures / sounds */}
              <div className="flex items-center gap-1.5 p-1 bg-slate-800/60 rounded-xl border border-white/5">
                <button
                  onClick={() => setLibrarySubFilter('all')}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors ${
                    librarySubFilter === 'all' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  전체
                </button>
                <button
                  onClick={() => setLibrarySubFilter('sprites')}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors ${
                    librarySubFilter === 'sprites' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  스프라이트
                </button>
                <button
                  onClick={() => setLibrarySubFilter('pictures')}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors ${
                    librarySubFilter === 'pictures' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  모양
                </button>
                <button
                  onClick={() => setLibrarySubFilter('sounds')}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors ${
                    librarySubFilter === 'sounds' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  소리 ({BUILT_IN_SOUNDS.length})
                </button>
              </div>

              {/* Search input with required placeholder */}
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="엔트리 공식 에셋 검색 (예: 비행기, 강아지, 엔트리봇)..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  className="w-full pl-9 pr-4 py-1.5 bg-slate-800/80 border border-white/10 rounded-xl text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500/50 focus:ring-1 focus:ring-blue-500/50"
                />
              </div>

              {/* Search result count */}
              <div className="text-xs text-slate-400">
                <span>검색 결과: </span>
                <span className="font-semibold text-sky-400">
                  {filteredBuiltInSprites.length + filteredOfficialSprites.length + (librarySubFilter === 'sounds' ? filteredSounds.length : 0)}개
                </span>
              </div>
            </div>

            {/* Category horizontal scrolling bar */}
            {librarySubFilter !== 'sounds' && (
              <div className="flex items-center gap-1.5 px-6 py-2.5 border-b border-white/5 overflow-x-auto no-scrollbar bg-slate-900/20">
                {OFFICIAL_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => {
                      setSelectedCategory(cat.id);
                      setPage(1);
                    }}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      selectedCategory === cat.id
                        ? 'bg-blue-600/20 border border-blue-500/40 text-blue-400'
                        : 'bg-slate-800/40 border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    <span>{cat.emoji}</span>
                    <span>{cat.label.split(' ')[0]}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Main Asset Grid */}
            <div className="flex-1 overflow-y-auto p-6">
              {/* Sound list view */}
              {librarySubFilter === 'sounds' ? (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                  {filteredSounds.map((sound) => {
                    const isSelected = selectedSound?.id === sound.id;
                    const isPlaying = playingSoundId === sound.id;
                    return (
                      <div
                        key={sound.id}
                        onClick={() => handleSelectSound(sound)}
                        className={`group relative flex items-center justify-between p-3 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600/20 border-blue-500 shadow-lg shadow-blue-500/10'
                            : 'bg-slate-800/40 border-white/5 hover:bg-slate-800/80 hover:border-white/10'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              togglePlaySound(sound);
                            }}
                            className={`p-2.5 rounded-lg transition-transform active:scale-95 ${
                              isPlaying ? 'bg-sky-500 text-white' : 'bg-slate-700 text-slate-200 group-hover:bg-blue-600 group-hover:text-white'
                            }`}
                          >
                            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                          </button>
                          <div>
                            <span className="text-sm font-medium text-slate-200 block">{sound.name}</span>
                            <span className="text-xs text-slate-500">{sound.duration}s · WAV</span>
                          </div>
                        </div>
                        {isSelected && <Check className="w-4 h-4 text-sky-400" />}
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* Sprites & Pictures Grid */
                <div className="space-y-6">
                  {/* Built-in Offline Fast Sprites */}
                  {filteredBuiltInSprites.length > 0 && (
                    <div>
                      <div className="flex items-center gap-2 mb-3">
                        <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                          추천 내장 에셋 (오프라인 SVG)
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          즉시 로딩
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-3">
                        {filteredBuiltInSprites.map((sprite) => {
                          const isSelected = selectedBuiltInSprite?.id === sprite.id;
                          const thumb = sprite.pictures[0]?.fileurl;
                          return (
                            <div
                              key={sprite.id}
                              onClick={() => handleSelectBuiltInSprite(sprite)}
                              className={`group relative flex flex-col items-center p-3 rounded-xl border transition-all cursor-pointer ${
                                isSelected
                                  ? 'bg-blue-600/20 border-blue-500 ring-2 ring-blue-500/30'
                                  : 'bg-slate-800/40 border-white/5 hover:bg-slate-800/80 hover:border-white/10'
                              }`}
                            >
                              <div className="relative w-16 h-16 flex items-center justify-center mb-2">
                                <img
                                  src={thumb}
                                  alt={sprite.name}
                                  className="max-w-full max-h-full object-contain filter drop-shadow group-hover:scale-105 transition-transform"
                                />
                                {sprite.pictures.length > 1 && (
                                  <span className="absolute bottom-0 right-0 px-1.5 py-0.2 rounded text-[10px] font-bold bg-slate-900/80 text-sky-400 border border-white/10">
                                    {sprite.pictures.length}
                                  </span>
                                )}
                              </div>
                              <span className="text-xs font-medium text-slate-300 text-center truncate w-full">
                                {sprite.name}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Official Entry Catalog Sprites */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                          공식 엔트리 에셋
                        </span>
                        <span className="text-xs text-slate-500">
                          ({filteredOfficialSprites.length}개 중 {(page - 1) * pageSize + 1}-
                          {Math.min(page * pageSize, filteredOfficialSprites.length)})
                        </span>
                      </div>

                      {/* Pagination Controls */}
                      {totalPages > 1 && (
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            disabled={page <= 1}
                            className="p-1 rounded bg-slate-800 border border-white/5 text-slate-400 disabled:opacity-30 hover:text-white"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <span className="text-xs text-slate-400">
                            {page} / {totalPages}
                          </span>
                          <button
                            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                            disabled={page >= totalPages}
                            className="p-1 rounded bg-slate-800 border border-white/5 text-slate-400 disabled:opacity-30 hover:text-white"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {isLoadingOfficial ? (
                      <div className="flex flex-col items-center justify-center py-16 text-slate-500">
                        <Sparkles className="w-8 h-8 animate-spin text-blue-500 mb-3" />
                        <span className="text-sm">엔트리 공식 에셋 카탈로그를 불러오는 중...</span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-3">
                        {currentOfficialPageItems.map((sprite) => {
                          const isSelected = selectedOfficialSprite?.id === sprite.id;
                          const pic = sprite.pictures[0];
                          const thumbUrl = pic ? getOfficialSpriteThumbUrl(pic.filename) : '';
                          return (
                            <div
                              key={sprite.id}
                              onClick={() => handleSelectOfficialSprite(sprite)}
                              className={`group relative flex flex-col items-center p-3 rounded-xl border transition-all cursor-pointer ${
                                isSelected
                                  ? 'bg-blue-600/20 border-blue-500 ring-2 ring-blue-500/30'
                                  : 'bg-slate-800/40 border-white/5 hover:bg-slate-800/80 hover:border-white/10'
                              }`}
                            >
                              <div className="relative w-16 h-16 flex items-center justify-center mb-2">
                                <img
                                  src={thumbUrl}
                                  alt={sprite.name}
                                  loading="lazy"
                                  className="max-w-full max-h-full object-contain filter drop-shadow group-hover:scale-105 transition-transform"
                                />
                                {sprite.pictures.length > 1 && (
                                  <span className="absolute bottom-0 right-0 px-1.5 py-0.2 rounded text-[10px] font-bold bg-slate-900/80 text-sky-400 border border-white/10">
                                    {sprite.pictures.length}
                                  </span>
                                )}
                              </div>
                              <span className="text-xs font-medium text-slate-300 text-center truncate w-full">
                                {sprite.name}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Costume selector row when multiple costumes exist */}
            {((selectedOfficialSprite && selectedOfficialSprite.pictures.length > 1) ||
              (selectedBuiltInSprite && selectedBuiltInSprite.pictures.length > 1)) && (
              <div className="px-6 py-2 border-t border-white/5 bg-slate-900/60 flex items-center gap-3 overflow-x-auto">
                <span className="text-xs text-slate-400 whitespace-nowrap">모양 선택:</span>
                {(selectedOfficialSprite
                  ? convertOfficialSpriteToPictures(selectedOfficialSprite, 'temp')
                  : selectedBuiltInSprite?.pictures || []
                ).map((pic, idx) => (
                  <button
                    key={pic.id || idx}
                    onClick={() => setSelectedCostumeIndex(idx)}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      selectedCostumeIndex === idx
                        ? 'bg-blue-600/30 border-blue-500 text-blue-400'
                        : 'bg-slate-800 border-white/5 text-slate-400 hover:text-white'
                    }`}
                  >
                    <img src={pic.thumbUrl || pic.fileurl} alt="" className="w-4 h-4 object-contain" />
                    <span>{pic.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: TextBox Generator */}
        {activeTab === 'textbox' && (
          <div className="flex-1 flex flex-col md:flex-row p-6 gap-6 overflow-y-auto">
            {/* Left Controls */}
            <div className="flex-1 flex flex-col gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-1.5">텍스트 내용</label>
                <textarea
                  rows={3}
                  value={textBoxContent}
                  onChange={(e) => setTextBoxContent(e.target.value)}
                  className="w-full p-3 bg-slate-800/80 border border-white/10 rounded-xl text-slate-200 text-sm focus:outline-none focus:border-blue-500"
                  placeholder="무대에 표시할 글자를 입력하세요..."
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1.5">글자 크기 ({fontSize}px)</label>
                  <input
                    type="range"
                    min={12}
                    max={72}
                    value={fontSize}
                    onChange={(e) => setFontSize(Number(e.target.value))}
                    className="w-full accent-blue-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1.5">줄바꿈 허용</label>
                  <button
                    onClick={() => setIsLineBreak(!isLineBreak)}
                    className={`px-3 py-1.5 rounded-xl border text-xs font-medium w-full transition-colors ${
                      isLineBreak ? 'bg-blue-600/20 border-blue-500 text-blue-400' : 'bg-slate-800 border-white/5 text-slate-400'
                    }`}
                  >
                    {isLineBreak ? '여러 줄 입력' : '한 줄 입력'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1.5">글자 색상</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={textColor}
                      onChange={(e) => setTextColor(e.target.value)}
                      className="w-9 h-9 rounded-lg bg-transparent cursor-pointer border border-white/10"
                    />
                    <input
                      type="text"
                      value={textColor}
                      onChange={(e) => setTextColor(e.target.value)}
                      className="flex-1 px-3 py-1.5 bg-slate-800 border border-white/10 rounded-xl text-xs text-slate-300"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1.5">배경 색상</label>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setBgColor('transparent')}
                      className={`px-3 py-2 rounded-xl text-xs border ${
                        bgColor === 'transparent' ? 'bg-blue-600/20 border-blue-500 text-blue-400' : 'bg-slate-800 border-white/5 text-slate-400'
                      }`}
                    >
                      투명
                    </button>
                    <input
                      type="color"
                      value={bgColor === 'transparent' ? '#ffffff' : bgColor}
                      onChange={(e) => setBgColor(e.target.value)}
                      className="w-9 h-9 rounded-lg bg-transparent cursor-pointer border border-white/10"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right Live Preview */}
            <div className="flex-1 flex flex-col items-center justify-center p-8 bg-slate-950/60 rounded-2xl border border-white/10">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-4">미리보기</span>
              <div
                className="p-6 rounded-xl max-w-full overflow-hidden text-center transition-all shadow-lg"
                style={{
                  fontSize: `${fontSize}px`,
                  color: textColor,
                  backgroundColor: bgColor,
                  whiteSpace: isLineBreak ? 'pre-wrap' : 'nowrap',
                }}
              >
                {textBoxContent || '글상자 미리보기'}
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Direct Drawing Pad */}
        {activeTab === 'drawing' && (
          <div className="flex-1 flex flex-col md:flex-row p-6 gap-6 overflow-y-auto">
            {/* Toolbar */}
            <div className="w-full md:w-64 flex flex-col gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-2">그리기 도구</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setDrawingTool('pen')}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      drawingTool === 'pen' ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 border-white/5 text-slate-300'
                    }`}
                  >
                    <Paintbrush className="w-4 h-4" /> 펜
                  </button>
                  <button
                    onClick={() => setDrawingTool('eraser')}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      drawingTool === 'eraser' ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 border-white/5 text-slate-300'
                    }`}
                  >
                    <Eraser className="w-4 h-4" /> 지우개
                  </button>
                  <button
                    onClick={() => setDrawingTool('line')}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      drawingTool === 'line' ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 border-white/5 text-slate-300'
                    }`}
                  >
                    <Minus className="w-4 h-4" /> 직선
                  </button>
                  <button
                    onClick={() => setDrawingTool('rect')}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      drawingTool === 'rect' ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 border-white/5 text-slate-300'
                    }`}
                  >
                    <Square className="w-4 h-4" /> 사각형
                  </button>
                  <button
                    onClick={() => setDrawingTool('circle')}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      drawingTool === 'circle' ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 border-white/5 text-slate-300'
                    }`}
                  >
                    <Circle className="w-4 h-4" /> 원
                  </button>
                  <button
                    onClick={handleClearCanvas}
                    className="flex items-center gap-2 p-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 text-xs font-medium hover:bg-rose-500/20"
                  >
                    <RotateCcw className="w-4 h-4" /> 전체 지우기
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-1.5">선 굵기 ({brushSize}px)</label>
                <input
                  type="range"
                  min={1}
                  max={40}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-full accent-blue-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-1.5">색상 팔레트</label>
                <div className="flex flex-wrap gap-2 mb-2">
                  {['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ffffff', '#000000'].map((c) => (
                    <button
                      key={c}
                      onClick={() => setBrushColor(c)}
                      className={`w-7 h-7 rounded-full border-2 transition-transform active:scale-95 ${
                        brushColor === c ? 'border-white scale-110 shadow-lg' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={brushColor}
                    onChange={(e) => setBrushColor(e.target.value)}
                    className="w-8 h-8 rounded-lg bg-transparent cursor-pointer border border-white/10"
                  />
                  <span className="text-xs text-slate-400 font-mono">{brushColor}</span>
                </div>
              </div>
            </div>

            {/* Canvas Area */}
            <div className="flex-1 flex flex-col items-center justify-center p-4 bg-slate-950/80 rounded-2xl border border-white/10 overflow-hidden">
              <canvas
                ref={canvasRef}
                width={500}
                height={380}
                onMouseDown={handleCanvasMouseDown}
                onMouseMove={handleCanvasMouseMove}
                onMouseUp={handleCanvasMouseUp}
                onMouseLeave={handleCanvasMouseUp}
                className="bg-slate-900 border border-white/10 rounded-xl cursor-crosshair shadow-2xl"
              />
              <span className="text-[11px] text-slate-500 mt-2">
                마우스로 그림을 자유롭게 그리고 무대에 즉시 추가할 수 있습니다.
              </span>
            </div>
          </div>
        )}

        {/* Tab 4: File Upload (Image / Audio) */}
        {activeTab === 'upload' && (
          <div className="flex-1 flex flex-col items-center justify-center p-8 overflow-y-auto">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif,audio/mp3,audio/wav,audio/ogg"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) processUploadedFile(file);
              }}
            />

            {!uploadedPreview ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOver(true);
                }}
                onDragLeave={() => setIsDraggingOver(false)}
                onDrop={handleDropFile}
                onClick={() => fileInputRef.current?.click()}
                className={`flex flex-col items-center justify-center w-full max-w-xl p-12 rounded-2xl border-2 border-dashed transition-all cursor-pointer ${
                  isDraggingOver
                    ? 'border-blue-500 bg-blue-500/10 scale-102'
                    : 'border-white/10 bg-slate-800/40 hover:bg-slate-800/80 hover:border-white/20'
                }`}
              >
                <div className="p-4 rounded-full bg-blue-500/10 text-blue-400 mb-4">
                  <Upload className="w-10 h-10" />
                </div>
                <h3 className="text-base font-semibold text-white mb-1">
                  클릭하거나 파일을 드래그하여 업로드하세요
                </h3>
                <p className="text-xs text-slate-400 mb-4">
                  지원 형식: 이미지 (PNG, JPG, SVG, WebP, GIF) · 오디오 (MP3, WAV, OGG)
                </p>
                <span className="px-3 py-1.5 rounded-xl bg-blue-600 text-xs font-medium text-white shadow-lg shadow-blue-500/20">
                  내 컴퓨터에서 파일 찾기
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center p-6 bg-slate-800/60 rounded-2xl border border-white/10 max-w-md w-full">
                <div className="relative w-48 h-48 flex items-center justify-center p-4 bg-slate-900 rounded-xl border border-white/5 mb-4">
                  {uploadedMediaType === 'image' ? (
                    <img src={uploadedPreview} alt="Preview" className="max-w-full max-h-full object-contain" />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-sky-400">
                      <Volume2 className="w-16 h-16 animate-pulse" />
                      <audio controls src={uploadedPreview} className="w-40 mt-2" />
                    </div>
                  )}
                </div>

                <div className="w-full space-y-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-400 block mb-1">에셋 이름</label>
                    <input
                      type="text"
                      value={uploadedName}
                      onChange={(e) => {
                        setUploadedName(e.target.value);
                        setObjName(e.target.value);
                      }}
                      className="w-full px-3 py-1.5 bg-slate-900 border border-white/10 rounded-xl text-sm text-slate-200"
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-400 bg-slate-900/60 p-2.5 rounded-xl">
                    <span>
                      {uploadedMediaType === 'image'
                        ? `해상도: ${uploadedDimension?.width || 0} × ${uploadedDimension?.height || 0} px`
                        : `재생 시간: ${uploadedDuration || 0} 초`}
                    </span>
                    <button
                      onClick={() => {
                        setUploadedFile(null);
                        setUploadedPreview(null);
                        setUploadedMediaType(null);
                      }}
                      className="text-rose-400 hover:text-rose-300 font-medium"
                    >
                      다시 선택
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 5: Expansion & AI Utilize Block Cards */}
        {activeTab === 'expansion' && (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Filter buttons */}
            <div className="flex items-center gap-2 px-6 py-3 border-b border-white/5 bg-slate-900/40">
              <button
                onClick={() => setExpansionFilter('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                  expansionFilter === 'all' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                전체 블록
              </button>
              <button
                onClick={() => setExpansionFilter('expansion')}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                  expansionFilter === 'expansion' ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                확장 블록 ({EXPANSION_BLOCK_CATALOG.length})
              </button>
              <button
                onClick={() => setExpansionFilter('aiUtilize')}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                  expansionFilter === 'aiUtilize' ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                인공지능 블록 ({AI_UTILIZE_BLOCK_CATALOG.length})
              </button>
            </div>

            {/* Cards Grid */}
            <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[
                ...(expansionFilter !== 'aiUtilize' ? EXPANSION_BLOCK_CATALOG : []),
                ...(expansionFilter !== 'expansion' ? AI_UTILIZE_BLOCK_CATALOG : []),
              ].map((item) => {
                const isActive = !!activeBlocksState[item.name];
                return (
                  <div
                    key={item.id}
                    className={`flex flex-col justify-between p-5 rounded-2xl border transition-all ${
                      isActive
                        ? 'bg-emerald-950/20 border-emerald-500/50 shadow-lg shadow-emerald-500/5 ring-1 ring-emerald-500/30'
                        : 'bg-slate-800/40 border-white/5 hover:bg-slate-800/70 hover:border-white/10'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                            item.category === 'expansion'
                              ? 'bg-purple-500/10 border-purple-500/30 text-purple-400'
                              : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400'
                          }`}
                        >
                          {item.badge}
                        </span>
                        {isActive && (
                          <span className="flex items-center gap-1 text-[11px] text-emerald-400 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> 사용 중
                          </span>
                        )}
                      </div>

                      <h4 className="text-base font-bold text-white mb-1.5">{item.title}</h4>
                      <p className="text-xs text-slate-400 leading-relaxed mb-4">{item.description}</p>
                    </div>

                    <div className="pt-3 border-t border-white/5 flex items-center justify-between">
                      <span className="text-[11px] text-slate-500">{item.blocks.length}개 블록 포함</span>
                      <button
                        onClick={() => handleToggleBlock(item)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                          isActive
                            ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/30 hover:bg-emerald-500'
                            : 'bg-blue-600 text-white shadow-lg shadow-blue-600/20 hover:bg-blue-500'
                        }`}
                      >
                        {isActive ? '해제하기' : '+ 블록 추가'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Tab 6: Data Table Presets */}
        {activeTab === 'table' && (
          <div className="flex-1 flex flex-col md:flex-row p-6 gap-6 overflow-y-auto">
            {/* Left list of presets */}
            <div className="w-full md:w-80 flex flex-col gap-3">
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">추천 데이터 테이블</span>
              {BUILT_IN_DATA_TABLES.map((table) => {
                const isSelected = selectedTablePreset.id === table.id;
                return (
                  <div
                    key={table.id}
                    onClick={() => setSelectedTablePreset(table)}
                    className={`p-4 rounded-xl border cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-blue-600/20 border-blue-500 ring-1 ring-blue-500/30'
                        : 'bg-slate-800/40 border-white/5 hover:bg-slate-800 hover:border-white/10'
                    }`}
                  >
                    <h4 className="text-sm font-bold text-white mb-1">{table.name}</h4>
                    <p className="text-xs text-slate-400 mb-2">{table.description}</p>
                    <span className="text-[11px] text-sky-400">
                      컬럼 {table.fields.length}개 · 행 {table.data.length}개
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Right Table Preview */}
            <div className="flex-1 flex flex-col p-5 bg-slate-950/60 rounded-2xl border border-white/10 overflow-hidden">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-base font-bold text-white">{selectedTablePreset.name}</h3>
                  <p className="text-xs text-slate-400">{selectedTablePreset.description}</p>
                </div>
              </div>

              <div className="flex-1 overflow-auto rounded-xl border border-white/5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-800 text-slate-300 font-semibold sticky top-0">
                    <tr>
                      {selectedTablePreset.fields.map((f, i) => (
                        <th key={i} className="px-4 py-2.5 border-b border-white/10 whitespace-nowrap">
                          {f}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-slate-300">
                    {selectedTablePreset.data.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-900/50">
                        {row.map((val, cIdx) => (
                          <td key={cIdx} className="px-4 py-2 whitespace-nowrap">
                            {val}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Bottom Common Action Bar */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-white/10 bg-slate-900/80 backdrop-blur-md">
          {/* Coordinate & Name inputs */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">이름:</span>
              <input
                type="text"
                value={objName}
                onChange={(e) => setObjName(e.target.value)}
                className="w-32 px-2.5 py-1 bg-slate-800 border border-white/10 rounded-lg text-xs text-slate-200"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">X:</span>
              <input
                type="number"
                value={posX}
                onChange={(e) => setPosX(Number(e.target.value))}
                className="w-16 px-2.5 py-1 bg-slate-800 border border-white/10 rounded-lg text-xs text-slate-200"
              />
              <span className="text-xs text-slate-400">Y:</span>
              <input
                type="number"
                value={posY}
                onChange={(e) => setPosY(Number(e.target.value))}
                className="w-16 px-2.5 py-1 bg-slate-800 border border-white/10 rounded-lg text-xs text-slate-200"
              />
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-3">
            <button
              onClick={handleClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
            >
              취소
            </button>
            <button
              onClick={handleConfirmAdd}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-lg shadow-blue-600/30 transition-all active:scale-98"
            >
              <PlusCircle className="w-4 h-4" />
              <span>무대에 추가하기</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
