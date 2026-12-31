import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import MarkdownIt from 'markdown-it';
import { streamChat, type ChatMessage, type ChatContent } from '@/api/chat';
import { CloseIcon, SendIcon, ChatIcon, SpinnerIcon, ImageIcon } from '@/components/Icons';

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  typographer: true,
});

interface ChatModalProps {
  open: boolean;
  onClose: () => void;
  bounds: { left: number; top: number; right: number; bottom: number };
  courseKey: string;
}

const MIN_WIDTH_DESKTOP = 360;
const MIN_WIDTH_MOBILE = 300;
const MIN_HEIGHT = 360;
const EDGE = 4;
const STORAGE_PREFIX = 'chat_conversations_';


type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
}

function genId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function makeTitle(messages: ChatMessage[]): string {
  for (const msg of messages) {
    if (msg.role === 'user') {
      const text = typeof msg.content === 'string'
        ? msg.content
        : (msg.content as Array<{ type: string; text?: string }>)
            ?.filter((c) => c.type === 'text')
            .map((c) => c.text || '')
            .join('') || '';
      if (text.trim()) return text.trim().slice(0, 20);
    }
  }
  return '新对话';
}

function loadConversations(courseKey: string): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + courseKey);
    if (raw) return JSON.parse(raw) as Conversation[];
  } catch {
    // ignore
  }
  return [];
}

export default function ChatModal({ open, onClose, bounds, courseKey }: ChatModalProps) {
  const [conversations, setConversations] = useState<Conversation[]>(() => loadConversations(courseKey));
  const [activeConvId, setActiveConvId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [enableThinking, setEnableThinking] = useState(false);
  const [enableSearch, setEnableSearch] = useState(true);

  // 浮动面板位置和大小
  const isNarrow = bounds.right - bounds.left < 480;
  const defaultW = isNarrow ? bounds.right - bounds.left : 450;
  const defaultH = isNarrow ? 420 : 520;
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ w: defaultW, h: defaultH });
  const [initialized, setInitialized] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 拖拽状态
  const dragState = useRef<{
    type: 'move' | 'resize' | null;
    dir: ResizeDir | null;
    startX: number;
    startY: number;
    startPosX: number;
    startPosY: number;
    startW: number;
    startH: number;
  }>({ type: null, dir: null, startX: 0, startY: 0, startPosX: 0, startPosY: 0, startW: 0, startH: 0 });

  // 初始化：如果没有对话，创建一个；如果有，选中第一个
  useEffect(() => {
    if (open && conversations.length === 0) {
      const conv: Conversation = { id: genId(), title: '新对话', messages: [], createdAt: Date.now() };
      setConversations([conv]);
      setActiveConvId(conv.id);
      setMessages([]);
    } else if (open && !activeConvId && conversations.length > 0) {
      setActiveConvId(conversations[0].id);
      setMessages(conversations[0].messages);
    }
  }, [open, conversations, activeConvId]);

  // 弹窗首次打开时定位到右下角
  useEffect(() => {
    if (open && !initialized) {
      const w = isNarrow ? Math.min(defaultW, bounds.right - bounds.left - 20) : defaultW;
      const h = isNarrow ? defaultH : defaultH;
      setSize({ w, h });
      const x = Math.max(bounds.left, bounds.right - w);
      const y = Math.max(bounds.top, bounds.bottom - h);
      setPos({ x, y });
      setInitialized(true);
    }
    if (!open) {
      setInitialized(false);
      setSidebarOpen(false);
    }
  }, [open, initialized, bounds, isNarrow, defaultW, defaultH]);

  // 窗口/bounds 变化时约束面板位置和大小不出界
  useEffect(() => {
    if (!initialized) return;
    const maxW = bounds.right - bounds.left;
    const maxH = bounds.bottom - bounds.top;
    if (isNarrow) {
      // 移动端：面板宽度始终跟随 bounds 宽度，位置撑满左侧
      const newH = Math.min(size.h, maxH);
      setSize({ w: maxW, h: newH });
      setPos({ x: bounds.left, y: Math.max(bounds.top, Math.min(pos.y, bounds.bottom - newH)) });
    } else {
      const newW = Math.min(size.w, maxW);
      const newH = Math.min(size.h, maxH);
      setSize({ w: newW, h: newH });
      setPos({
        x: Math.max(bounds.left, Math.min(pos.x, bounds.right - newW)),
        y: Math.max(bounds.top, Math.min(pos.y, bounds.bottom - newH)),
      });
    }
  }, [bounds, initialized, isNarrow]);

  // 自动滚动到底部
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // 持久化对话列表到 localStorage
  useEffect(() => {
    try {
      // 同步当前 messages 到 conversations
      if (activeConvId) {
        setConversations((prev) => {
          const updated = prev.map((c) =>
            c.id === activeConvId
              ? { ...c, messages, title: c.title === '新对话' && messages.length > 0 ? makeTitle(messages) : c.title }
              : c
          );
          localStorage.setItem(STORAGE_PREFIX + courseKey, JSON.stringify(updated));
          return updated;
        });
      }
    } catch {
      // ignore
    }
  }, [messages, activeConvId, courseKey]);

  // 弹窗打开时聚焦输入框
  useEffect(() => {
    if (open) {
      setError('');
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open]);

  // 组件卸载或弹窗关闭时中断正在进行的请求
  useEffect(() => {
    if (!open && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setStreaming(false);
    }
  }, [open]);

  // 约束位置和大小在 bounds 内
  const clampPos = useCallback((x: number, y: number, w: number, h: number) => {
    const clampedW = Math.min(w, bounds.right - bounds.left);
    const clampedH = Math.min(h, bounds.bottom - bounds.top);
    const clampedX = Math.max(bounds.left, Math.min(x, bounds.right - clampedW));
    const clampedY = Math.max(bounds.top, Math.min(y, bounds.bottom - clampedH));
    return { x: clampedX, y: clampedY, w: clampedW, h: clampedH };
  }, [bounds]);

  // 拖拽/缩放核心逻辑（mouse + touch 统一）
  const startDrag = useCallback((clientX: number, clientY: number, type: 'move' | 'resize', dir?: ResizeDir) => {
    dragState.current = {
      type,
      dir: dir ?? null,
      startX: clientX,
      startY: clientY,
      startPosX: pos.x,
      startPosY: pos.y,
      startW: size.w,
      startH: size.h,
    };
  }, [pos, size]);

  const onDragMove = useCallback((clientX: number, clientY: number) => {
    const ds = dragState.current;
    if (!ds.type) return;
    const dx = clientX - ds.startX;
    const dy = clientY - ds.startY;

    if (ds.type === 'move') {
      const clamped = clampPos(ds.startPosX + dx, ds.startPosY + dy, size.w, size.h);
      setPos({ x: clamped.x, y: clamped.y });
      return;
    }

    if (!ds.dir) return;
    let newX = ds.startPosX;
    let newY = ds.startPosY;
    let newW = ds.startW;
    let newH = ds.startH;

    if (ds.dir.includes('e')) {
      newW = ds.startW + dx;
    } else if (ds.dir.includes('w')) {
      newW = ds.startW - dx;
      newX = ds.startPosX + dx;
    }

    if (ds.dir.includes('s')) {
      newH = ds.startH + dy;
    } else if (ds.dir.includes('n')) {
      newH = ds.startH - dy;
      newY = ds.startPosY + dy;
    }

    const minW = isNarrow ? MIN_WIDTH_MOBILE : MIN_WIDTH_DESKTOP;
    if (newW < minW) {
      if (ds.dir.includes('w')) {
        newX = ds.startPosX + (ds.startW - minW);
      }
      newW = minW;
    }
    if (newH < MIN_HEIGHT) {
      if (ds.dir.includes('n')) {
        newY = ds.startPosY + (ds.startH - MIN_HEIGHT);
      }
      newH = MIN_HEIGHT;
    }

    // bounds 约束：碰到边界时保持对面边不动
    if (newY < bounds.top) {
      if (ds.dir.includes('n')) {
        newH = ds.startPosY + ds.startH - bounds.top;
        newY = bounds.top;
      } else {
        newY = bounds.top;
      }
    }
    if (newY + newH > bounds.bottom) {
      if (ds.dir.includes('s')) {
        newH = bounds.bottom - newY;
      } else {
        newY = bounds.bottom - newH;
      }
    }
    if (newX < bounds.left) {
      if (ds.dir.includes('w')) {
        newW = ds.startPosX + ds.startW - bounds.left;
        newX = bounds.left;
      } else {
        newX = bounds.left;
      }
    }
    if (newX + newW > bounds.right) {
      if (ds.dir.includes('e')) {
        newW = bounds.right - newX;
      } else {
        newX = bounds.right - newW;
      }
    }

    setPos({ x: newX, y: newY });
    setSize({ w: newW, h: newH });
  }, [clampPos, size.w, size.h, bounds, isNarrow]);

  const endDrag = useCallback(() => {
    dragState.current.type = null;
    dragState.current.dir = null;
  }, []);

  // Mouse 拖拽
  const handleMouseDown = useCallback((e: React.MouseEvent, type: 'move' | 'resize', dir?: ResizeDir) => {
    e.preventDefault();
    e.stopPropagation();
    startDrag(e.clientX, e.clientY, type, dir);

    const onMove = (ev: MouseEvent) => onDragMove(ev.clientX, ev.clientY);
    const onUp = () => {
      endDrag();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    const cursorMap: Record<string, string> = {
      move: 'move',
      n: 'ns-resize', s: 'ns-resize',
      e: 'ew-resize', w: 'ew-resize',
      ne: 'nesw-resize', sw: 'nesw-resize',
      nw: 'nwse-resize', se: 'nwse-resize',
    };
    document.body.style.cursor = type === 'move' ? 'move' : (dir ? cursorMap[dir] : 'default');
    document.body.style.userSelect = 'none';
  }, [startDrag, onDragMove, endDrag]);

  // Touch 拖拽（移动端）
  const handleTouchStart = useCallback((e: React.TouchEvent, type: 'move' | 'resize', dir?: ResizeDir) => {
    e.preventDefault();
    e.stopPropagation();
    const t = e.touches[0];
    startDrag(t.clientX, t.clientY, type, dir);

    const onMove = (ev: TouchEvent) => {
      const tt = ev.touches[0];
      onDragMove(tt.clientX, tt.clientY);
    };
    const onEnd = () => {
      endDrag();
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
    };

    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
  }, [startDrag, onDragMove, endDrag]);

  // 图片压缩：限制最大边 1024px，JPEG 0.8 质量
  const compressImage = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const maxEdge = 1024;
          let { width, height } = img;
          if (width > maxEdge || height > maxEdge) {
            const scale = maxEdge / Math.max(width, height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) { reject(new Error('canvas error')); return; }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = reject;
        img.src = e.target?.result as string;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }, []);

  const handleImageSelect = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const newImages: string[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const dataUrl = await compressImage(file);
        newImages.push(dataUrl);
      } catch {
        // skip failed images
      }
    }
    setPendingImages((prev) => [...prev, ...newImages]);
  }, [compressImage]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      handleImageSelect(imageFiles as unknown as FileList);
    }
  }, [handleImageSelect]);

  const removePendingImage = useCallback((idx: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  // 新建对话
  const handleNewConversation = useCallback(() => {
    if (streaming) {
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
    }
    const conv: Conversation = { id: genId(), title: '新对话', messages: [], createdAt: Date.now() };
    setConversations((prev) => [conv, ...prev]);
    setActiveConvId(conv.id);
    setMessages([]);
    setInput('');
    setPendingImages([]);
    setError('');
    setSidebarOpen(false);
  }, [streaming]);

  // 删除对话
  const handleDeleteConversation = useCallback((convId: string) => {
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== convId);
      if (filtered.length === 0) {
        const newConv: Conversation = { id: genId(), title: '新对话', messages: [], createdAt: Date.now() };
        setActiveConvId(newConv.id);
        setMessages([]);
        try {
          localStorage.setItem(STORAGE_PREFIX + courseKey, JSON.stringify([newConv]));
        } catch { /* ignore */ }
        return [newConv];
      }
      if (convId === activeConvId) {
        setActiveConvId(filtered[0].id);
        setMessages(filtered[0].messages);
      }
      try {
        localStorage.setItem(STORAGE_PREFIX + courseKey, JSON.stringify(filtered));
      } catch { /* ignore */ }
      return filtered;
    });
  }, [activeConvId, courseKey]);

  // 切换对话
  const handleSwitchConversation = useCallback((convId: string) => {
    if (streaming) {
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
    }
    const conv = conversations.find((c) => c.id === convId);
    if (conv) {
      setActiveConvId(convId);
      setMessages(conv.messages);
      setError('');
      setSidebarOpen(false);
    }
  }, [conversations, streaming]);

  const handleSend = useCallback(async () => {
    const trimmed = input.trim();
    if ((!trimmed && pendingImages.length === 0) || streaming) return;

    setError('');

    let userContent: ChatContent;
    if (pendingImages.length > 0) {
      userContent = [
        ...(trimmed ? [{ type: 'text' as const, text: trimmed }] : []),
        ...pendingImages.map((url) => ({
          type: 'image_url' as const,
          image_url: { url },
        })),
      ];
    } else {
      userContent = trimmed;
    }

    const userMsg: ChatMessage = { role: 'user', content: userContent };
    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setInput('');
    setPendingImages([]);
    setStreaming(true);

    const assistantIdx = newMessages.length;
    setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

    const controller = new AbortController();
    abortRef.current = controller;

    await streamChat(
      newMessages,
      {
        onToken: (content) => {
          setMessages((prev) => {
            const updated = [...prev];
            if (updated[assistantIdx]) {
              updated[assistantIdx] = {
                ...updated[assistantIdx],
                content: updated[assistantIdx].content + content,
              };
            }
            return updated;
          });
        },
        onError: (message) => {
          setError(message);
          setMessages((prev) => {
            if (prev[assistantIdx]?.content === '') {
              return prev.slice(0, assistantIdx);
            }
            return prev;
          });
        },
        onDone: () => {
          setStreaming(false);
          abortRef.current = null;
        },
      },
      controller.signal,
      { enableThinking, enableSearch },
    );
  }, [input, messages, streaming, enableThinking, enableSearch]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };


  if (!open) return null;

  // 缩放手柄位置和尺寸
  const handleStyles: Record<ResizeDir, React.CSSProperties> = {
    n: { position: 'absolute', top: -EDGE, left: 0, width: '100%', height: EDGE, cursor: 'ns-resize' },
    s: { position: 'absolute', bottom: -EDGE, left: 0, width: '100%', height: EDGE, cursor: 'ns-resize' },
    e: { position: 'absolute', right: -EDGE, top: 0, width: EDGE, height: '100%', cursor: 'ew-resize' },
    w: { position: 'absolute', left: -EDGE, top: 0, width: EDGE, height: '100%', cursor: 'ew-resize' },
    ne: { position: 'absolute', top: -EDGE, right: -EDGE, width: EDGE * 2, height: EDGE * 2, cursor: 'nesw-resize' },
    nw: { position: 'absolute', top: -EDGE, left: -EDGE, width: EDGE * 2, height: EDGE * 2, cursor: 'nwse-resize' },
    se: { position: 'absolute', bottom: -EDGE, right: -EDGE, width: EDGE * 2, height: EDGE * 2, cursor: 'nwse-resize' },
    sw: { position: 'absolute', bottom: -EDGE, left: -EDGE, width: EDGE * 2, height: EDGE * 2, cursor: 'nesw-resize' },
  };

  return createPortal(
    <div
      className="fixed z-[200]"
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
    >
      {/* 缩放手柄 */}
      {(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as ResizeDir[]).map((dir) => (
        <div
          key={dir}
          style={handleStyles[dir]}
          onMouseDown={(e) => handleMouseDown(e, 'resize', dir)}
          onTouchStart={(e) => handleTouchStart(e, 'resize', dir)}
        />
      ))}

      {/* 面板本体 */}
      <div className="w-full h-full bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 flex flex-col overflow-hidden">

        {/* 标题栏 */}
        <div
          className="flex items-center justify-between px-4 py-2.5 border-b border-gray-200 dark:border-gray-700 cursor-move select-none touch-none"
          onMouseDown={(e) => handleMouseDown(e, 'move')}
          onTouchStart={(e) => handleTouchStart(e, 'move')}
        >
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSidebarOpen((v) => !v)}
              className="flex items-center justify-center w-6 h-6 rounded text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title="对话列表"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <ChatIcon size={16} className="text-primary-600 dark:text-primary-400" />
            <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-100">
              AI 问答
            </h3>
            <span className="text-[10px] text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-800/40 px-1 rounded">Beta</span>
            <span className="text-[10px] text-green-600 dark:text-green-300 bg-green-50 dark:bg-green-700/30 px-1 rounded">New</span>

          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleNewConversation}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300 hover:bg-primary-100 dark:hover:bg-primary-900/50 transition-colors"
              title="新对话"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              新对话
            </button>
            <button
              onClick={onClose}
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
              title="关闭"
            >
              <CloseIcon size={18} />
            </button>
          </div>
        </div>

        {/* 对话列表 overlay + 消息区域 */}
        <div className="flex-1 flex overflow-hidden relative">
          {/* 对话列表 overlay - 遮罩 */}
          {sidebarOpen && (
            <div
              className="absolute inset-0 bg-black/10 backdrop-blur-sm z-10"
              onClick={() => setSidebarOpen(false)}
            />
          )}
          {/* 对话列表 overlay - 列表本体 */}
          <div
            className="absolute top-0 left-0 h-full w-[220px] z-20 bg-gray-50 dark:bg-gray-800 border-r border-gray-200 dark:border-gray-700 flex flex-col overflow-hidden transition-transform duration-300"
            style={{ transform: sidebarOpen ? 'translateX(0)' : 'translateX(-100%)' }}
          >
            <div className="flex-1 overflow-y-auto overlay-scroll px-1.5 py-2 space-y-1">
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  onClick={() => handleSwitchConversation(conv.id)}
                  className={`group flex items-center justify-between px-2.5 py-2 rounded-md cursor-pointer transition-colors ${
                    conv.id === activeConvId
                      ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300'
                      : 'hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  <span className="text-sm truncate flex-1">{conv.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteConversation(conv.id);
                    }}
                    className="shrink-0 ml-1 w-5 h-5 flex items-center justify-center rounded text-gray-400 hover:text-danger-600 dark:hover:text-danger-400 opacity-0 group-hover:opacity-100 transition-opacity"
                    title="删除对话"
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 消息列表 */}
          <div
            ref={scrollRef}
            className="flex-1 overflow-y-auto overlay-scroll p-3 space-y-2.5"
          >
            {messages.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-2">
                <ChatIcon size={40} className="text-gray-300 dark:text-gray-600" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                    向 AI 提问
                  </p>
                  <p className="text-xs text-gray-400 dark:text-gray-500">
                    可以问课程概念、解题思路、复习建议等
                  </p>
                </div>
              </div>
            )}

            {messages.map((msg, idx) => {
              const isContentArray = Array.isArray(msg.content);
              const textParts: string = isContentArray
                ? (msg.content as Array<{ type: string; text?: string }>)
                    .filter((c) => c.type === 'text')
                    .map((c) => c.text || '')
                    .join('')
                : (msg.content as string);
              const imageParts: string[] = isContentArray
                ? (msg.content as Array<{ type: string; image_url?: { url: string } }>)
                    .filter((c) => c.type === 'image_url')
                    .map((c) => c.image_url?.url || '')
                : [];

              return (
                <div
                  key={idx}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[80%] px-3 py-2 rounded-lg text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-primary-600 text-white'
                        : 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-100'
                    }`}
                  >
                    {imageParts.length > 0 && (
                      <div className={`flex flex-wrap gap-1 ${textParts ? 'mb-1' : ''}`}>
                        {imageParts.map((url, imgIdx) => (
                          <img
                            key={imgIdx}
                            src={url}
                            alt="用户上传"
                            className="max-w-[160px] max-h-[160px] rounded-md object-cover"
                          />
                        ))}
                      </div>
                    )}
                    {msg.role === 'assistant' && textParts ? (
                      <div
                        className="chat-markdown"
                        dangerouslySetInnerHTML={{ __html: md.render(textParts) }}
                      />
                    ) : textParts ? (
                      textParts
                    ) : !imageParts.length && msg.role === 'assistant' && streaming ? (
                      <span className="inline-flex items-center gap-1 text-gray-400">
                        <SpinnerIcon size={14} className="animate-spin" />
                      </span>
                    ) : ''}
                  </div>
                </div>
              );
            })}

            {error && (
              <div className="text-xs text-danger-600 dark:text-danger-400 text-center px-3 py-2 rounded-lg bg-danger-50 dark:bg-danger-900/20">
                {error}
              </div>
            )}
          </div>
        </div>

        {/* 输入区域 */}
        <div className="border-t border-gray-200 dark:border-gray-700 p-2.5">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setEnableThinking((v) => !v)}
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                  enableThinking
                    ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400'
                }`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18h6" />
                  <path d="M10 22h4" />
                  <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />
                </svg>
                思考
              </button>
              <button
                onClick={() => setEnableSearch((v) => !v)}
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                  enableSearch
                    ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400'
                }`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="2" y1="12" x2="22" y2="12" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
                联网搜索
              </button>
            </div>
            <span className="text-xs text-gray-400 dark:text-gray-500">
              Qwen/Qwen3.5-4B
            </span>
          </div>
          {pendingImages.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {pendingImages.map((url, idx) => (
                <div key={idx} className="relative">
                  <img
                    src={url}
                    alt="待发送"
                    className="w-16 h-16 rounded-md object-cover border border-gray-200 dark:border-gray-600"
                  />
                  <button
                    onClick={() => removePendingImage(idx)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 flex items-center justify-center rounded-full bg-gray-600 dark:bg-gray-400 text-white text-xs hover:bg-danger-600 transition-colors"
                    title="移除图片"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-2 items-end">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                handleImageSelect(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="shrink-0 flex items-center justify-center w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
              title="上传图片"
            >
              <ImageIcon size={18} />
            </button>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="输入问题，Enter 发送"
              rows={1}
              className="flex-1 resize-none px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm focus:outline-none focus:border-primary-500 dark:focus:border-primary-400 transition-colors max-h-28"
              style={{ minHeight: '2.25rem' }}
            />
            <button
              onClick={handleSend}
              disabled={(!input.trim() && pendingImages.length === 0) || streaming}
              className="shrink-0 flex items-center justify-center w-9 h-9 rounded-lg bg-primary-600 dark:bg-primary-500 text-white hover:bg-primary-700 dark:hover:bg-primary-600 disabled:opacity-50 transition-colors"
              title="发送"
            >
              {streaming ? (
                <SpinnerIcon size={14} className="animate-spin" />
              ) : (
                <SendIcon size={14} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}