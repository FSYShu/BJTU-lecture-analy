import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CoursewarePage } from '@/types';
import { formatTime } from '@/utils/time';
import { Empty } from '@/components/StatusViews';
import { SeekContext } from '@/components/Course/Player';



type CoursewareFormat = 'pptx' | 'pdf';

interface CoursewareProps {
  pages: CoursewarePage[];
  currentSec?: number;
  lectureId?: number;
  onRegenerate?: () => void;
  regenerating?: boolean;
  style?: React.CSSProperties;
  isFullscreen?: boolean;
  onFullscreenChange?: (v: boolean) => void;
  showExportModal?: boolean;
  onExportModalChange?: (v: boolean) => void;
}

export default function Courseware({ pages, currentSec, lectureId, onRegenerate, regenerating, style, isFullscreen: isFullscreenProp, onFullscreenChange, showExportModal: showExportModalProp, onExportModalChange }: CoursewareProps) {
  const seek = useContext(SeekContext);
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const [internalIsFullscreen, setInternalIsFullscreen] = useState(false);
  const isFullscreen = isFullscreenProp ?? internalIsFullscreen;
  const setIsFullscreen = (v: boolean) => {
    if (onFullscreenChange) onFullscreenChange(v);
    else setInternalIsFullscreen(v);
  };
  const wheelLockRef = useRef(false);

  const previewRef = useRef<HTMLDivElement>(null);
  const fullscreenPreviewRef = useRef<HTMLDivElement>(null);
  const fullscreenOverlayRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fullscreenListRef = useRef<HTMLDivElement>(null);

  // 导出弹窗状态
  const [internalShowExportModal, setInternalShowExportModal] = useState(false);
  const showExportModal = showExportModalProp ?? internalShowExportModal;
  const setShowExportModal = (v: boolean) => {
    if (onExportModalChange) onExportModalChange(v);
    else setInternalShowExportModal(v);
  };
  const [exportFormat, setExportFormat] = useState<CoursewareFormat>('pdf');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  // 默认全选
  useEffect(() => {
    setSelectedIds(new Set(pages.map((p) => p.id)));
  }, [pages]);

  const activePageNo = useMemo(() => {
    if (currentSec === undefined) return null;
    let pageNo: number | null = null;
    for (const p of pages) {
      if (p.start_sec <= currentSec) pageNo = p.page_no;
    }
    return pageNo;
  }, [pages, currentSec]);

  const STORAGE_BASE = import.meta.env.VITE_STORAGE_BASE || '/storage';

  const currentPageNo = selectedPage ?? activePageNo ?? pages[0]?.page_no;
  const currentIdx = pages.findIndex((p) => p.page_no === currentPageNo);

  const handleRegenerate = () => {
    if (!lectureId || regenerating) return;
    onRegenerate?.();
  };

  const toggleItem = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds((prev) => {
      if (prev.size === pages.length) return new Set();
      return new Set(pages.map((p) => p.id));
    });
  };

  const handleExport = async () => {
    if (selectedIds.size === 0 || !lectureId) return;
    setExporting(true);
    try {
      const idsParam = selectedIds.size === pages.length
        ? undefined
        : Array.from(selectedIds).join(',');
      const params: Record<string, string> = { format: exportFormat };
      if (idsParam) params.ids = idsParam;

      // 用 fetch 替代 axios，通过 Vite 代理（相对路径，同源）。
      // axios 的 responseType:'blob' 在 Vite 代理转发大响应时会收到 204/0字节。
      const query = new URLSearchParams(params).toString();
      const fetchUrl = `/api/v1/lectures/${lectureId}/export_courseware?${query}`;
      const token = localStorage.getItem('token');

      const fetchResp = await fetch(fetchUrl, {
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Requested-With': 'XMLHttpRequest',
        },
      });

      if (!fetchResp.ok) {
        alert(`导出失败：HTTP ${fetchResp.status} ${fetchResp.statusText}`);
        return;
      }

      const blob = await fetchResp.blob();

      if (!blob || blob.size === 0) {
        alert('导出失败：收到空文件');
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      // PDF 用 X-Filename 头传递文件名（无 Content-Disposition，防止 IDM 拦截）
      const xFilename = fetchResp.headers.get('x-filename') || '';
      const cd = fetchResp.headers.get('content-disposition') || '';
      if (xFilename) {
        a.download = decodeURIComponent(xFilename);
      } else {
        const match = cd.match(/filename\*=UTF-8''([^;]+)/);
        if (match) {
          a.download = decodeURIComponent(match[1]);
        } else {
          const fallback = cd.match(/filename="([^"]+)"/);
          a.download = fallback ? fallback[1] : `courseware_${lectureId}.${exportFormat}`;
        }
      }
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setShowExportModal(false);
    } catch (err: any) {
      alert(`导出失败：${err?.message || '未知错误'}`);
    } finally {
      setExporting(false);
    }
  };

  const handlePreview = async () => {
    if (selectedIds.size === 0 || !lectureId) return;
    setPreviewing(true);
    try {
      const idsParam = selectedIds.size === pages.length
        ? undefined
        : Array.from(selectedIds).join(',');
      const params: Record<string, string> = { format: exportFormat };
      if (idsParam) params.ids = idsParam;

      params.origin = window.location.origin;
      const query = new URLSearchParams(params).toString();
      const token = localStorage.getItem('token');
      // 后端端点直接返回 HTML 页面（含 iframe），window.open 打开新标签页
      // token 通过 query 参数传递（window.open 无法设置 Authorization 头）
      const previewUrl = `/api/v1/lectures/${lectureId}/preview_courseware?${query}${token ? `&token=${token}` : ''}`;
      window.open(previewUrl, '_blank');
    } catch (err: any) {
      alert(`预览失败：${err?.message || '未知错误'}`);
    } finally {
      setPreviewing(false);
    }
  };

  const allSelected = selectedIds.size === pages.length;

  useEffect(() => {
    const makeOnWheel = (blockAtBoundary: boolean) => (e: WheelEvent) => {
      const idx = pages.findIndex((p) => p.page_no === (selectedPage ?? activePageNo ?? pages[0]?.page_no));
      if ((e.deltaY < 0 && idx <= 0) || (e.deltaY > 0 && idx >= pages.length - 1)) {
        if (blockAtBoundary) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (wheelLockRef.current) return;
      wheelLockRef.current = true;
      setTimeout(() => { wheelLockRef.current = false; }, 350);

      if (e.deltaY > 0 && idx < pages.length - 1) {
        setSelectedPage(pages[idx + 1].page_no);
      } else if (e.deltaY < 0 && idx > 0) {
        setSelectedPage(pages[idx - 1].page_no);
      }
    };

    // 判断 listRef 是否处于窄屏模式（非 @xl: 即非绝对定位）
    const isListNarrow = () => {
      if (!listRef.current) return false;
      return window.getComputedStyle(listRef.current).position !== 'absolute';
    };

    // 窄屏模式下 listRef 的 wheel 事件：滚动切换选中页
    const listWheelHandler = (e: WheelEvent) => {
      if (!isListNarrow()) return;
      makeOnWheel(true)(e);
    };

    // 窄屏模式下 listRef 的触摸滑动切换
    let touchStartY = 0;
    const onTouchStart = (e: TouchEvent) => {
      if (!isListNarrow()) return;
      touchStartY = e.touches[0].clientY;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!isListNarrow()) return;
      e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!isListNarrow()) return;
      const deltaY = touchStartY - e.changedTouches[0].clientY;
      if (Math.abs(deltaY) < 30) return;
      if (wheelLockRef.current) return;
      wheelLockRef.current = true;
      setTimeout(() => { wheelLockRef.current = false; }, 350);

      const idx = pages.findIndex((p) => p.page_no === (selectedPage ?? activePageNo ?? pages[0]?.page_no));
      if (deltaY > 0 && idx < pages.length - 1) {
        setSelectedPage(pages[idx + 1].page_no);
      } else if (deltaY < 0 && idx > 0) {
        setSelectedPage(pages[idx - 1].page_no);
      }
    };

    const handlers: { el: HTMLDivElement; fn: (e: WheelEvent) => void }[] = [];
    if (previewRef.current) handlers.push({ el: previewRef.current, fn: makeOnWheel(false) });
    if (fullscreenPreviewRef.current) handlers.push({ el: fullscreenPreviewRef.current, fn: makeOnWheel(true) });
    handlers.forEach(({ el, fn }) => el.addEventListener('wheel', fn, { passive: false }));

    const listEl = listRef.current;
    if (listEl) {
      listEl.addEventListener('wheel', listWheelHandler, { passive: false });
      listEl.addEventListener('touchstart', onTouchStart, { passive: true });
      listEl.addEventListener('touchmove', onTouchMove, { passive: false });
      listEl.addEventListener('touchend', onTouchEnd, { passive: true });
    }

    return () => {
      handlers.forEach(({ el, fn }) => el.removeEventListener('wheel', fn));
      if (listEl) {
        listEl.removeEventListener('wheel', listWheelHandler);
        listEl.removeEventListener('touchstart', onTouchStart);
        listEl.removeEventListener('touchmove', onTouchMove);
        listEl.removeEventListener('touchend', onTouchEnd);
      }
    };
  }, [pages, selectedPage, activePageNo, isFullscreen]);

  // 全屏弹窗：阻止背景滚动 — scroll 事件捕获阶段重置弹窗外元素的 scrollTop
  useEffect(() => {
    if (!isFullscreen) return;
    const overlay = fullscreenOverlayRef.current;

    const onScrollCapture = (e: Event) => {
      const t = e.target as HTMLElement;
      if (!t) return;
      if (overlay && overlay.contains(t)) return;
      if (t.scrollTop > 0) {
        t.scrollTop = 0;
      }
    };

    document.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScrollCapture, { capture: true });
  }, [isFullscreen]);


  useEffect(() => {
    const lists = [listRef.current, fullscreenListRef.current].filter(Boolean) as HTMLDivElement[];

    const scrollToCurrent = (smooth: boolean) => {
      lists.forEach((list) => {
        const idx = pages.findIndex((p) => p.page_no === currentPageNo);
        if (idx < 0) return;
        const btn = list.children[idx] as HTMLElement | undefined;
        if (!btn) return;

        const listRect = list.getBoundingClientRect();
        const btnRect = btn.getBoundingClientRect();

        // 已完全在可视范围内则不滚动
        if (btnRect.top >= listRect.top && btnRect.bottom <= listRect.bottom) return;

        // 计算目标 scrollTop：滚动到最近边界对齐
        let target: number;
        if (btnRect.top < listRect.top) {
          target = list.scrollTop + (btnRect.top - listRect.top);
        } else {
          target = list.scrollTop + (btnRect.bottom - listRect.bottom);
        }

        if (!smooth) {
          list.scrollTop = target;
          return;
        }

        const start = list.scrollTop;
        const distance = target - start;
        if (Math.abs(distance) < 1) return;
        const duration = 300;
        const startTime = performance.now();
        const step = (now: number) => {
          const t = Math.min((now - startTime) / duration, 1);
          list.scrollTop = start + distance * (1 - Math.pow(1 - t, 3));
          if (t < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    };

    scrollToCurrent(true);

    // 列表宽度变化时（拖拽 splitRatio、窗口缩放等），即时定位选中项
    const observer = new ResizeObserver(() => {
      scrollToCurrent(false);
    });
    lists.forEach((list) => observer.observe(list));

    return () => observer.disconnect();
  }, [currentPageNo, pages]);

  if (pages.length === 0) {
    return (
      <div className="courseware-card border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800">
        <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700">
          <span className="text-sm font-medium">课件</span>
          <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">Beta</span>
          <span className="text-[10px] text-green-600 dark:text-green-300 bg-green-50 dark:bg-green-700/30 px-1 rounded">New</span>
        </div>
        <div className="relative">
          <div className="p-3 @2xl:mr-40">
            <div
              className="w-full rounded border border-gray-200 dark:border-gray-600 bg-gray-100 dark:bg-gray-900 flex items-center justify-center"
              style={{ minHeight: '24rem' }}
            >
              <Empty text="解析完成后自动提取课件页" />
            </div>
            <div className="flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 mt-2">
              <span>第 0 / 0 页</span>
            </div>
          </div>
          <div className="hidden @2xl:block absolute top-0 right-0 bottom-0 w-40 border-l border-gray-200 dark:border-gray-700 p-2 flex flex-col gap-2">
            <div className="rounded border border-gray-200 dark:border-gray-600 bg-gray-100 dark:bg-gray-900 h-24" />
            <div className="rounded border border-gray-200 dark:border-gray-600 bg-gray-100 dark:bg-gray-900 h-24" />
          </div>
        </div>
      </div>
    );
  }

  const previewPage = pages[currentIdx] ?? pages[0];

  return (
    <>
      <div className="courseware-card flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 min-h-0 overflow-hidden" style={style}>
        <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700 shrink-0">
          <span className="text-sm font-medium">课件</span>
          <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">Beta</span>
          <span className="text-[10px] text-green-600 dark:text-green-300 bg-green-50 dark:bg-green-700/30 px-1 rounded">New</span>
          <div className="flex items-center gap-3 ml-auto">
            {lectureId && (
              <button
                type="button"
                onClick={handleRegenerate}
                disabled={regenerating}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-40"
                title="重新生成课件页"
              >
                {regenerating ? (
                  <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                  </svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 2v6h-6" />
                    <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
                    <path d="M3 22v-6h6" />
                    <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
                  </svg>
                )}
              </button>
            )}
            {pages.length > 0 && lectureId && (
              <button
                type="button"
                onClick={() => setShowExportModal(true)}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                title="预览和导出课件"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 3h7v7" />
                  <path d="M10 14L21 3" />
                  <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsFullscreen(true)}
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
              title="扩展显示"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            </button>
          </div>
        </div>

        <div className="relative flex-1 min-h-0 flex flex-col @2xl:flex-row">
          <div
            ref={previewRef}
            className="hidden @2xl:flex flex-1 min-h-0 min-w-0 flex-col items-center justify-center p-3 overflow-y-hidden @2xl:mr-40"
          >
            {previewPage && (
              <img
                src={`${STORAGE_BASE}/${previewPage.image_path}`}
                alt={`课件页 ${previewPage.page_no}`}
                className="w-full rounded border border-gray-200 dark:border-gray-600 object-contain"
                loading="lazy"
              />
            )}
            <div className="flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 mt-2">
              <span>第 {previewPage?.page_no} / {pages.length} 页</span>
              {previewPage?.start_sec !== undefined && (
                <button
                  type="button"
                  onClick={() => seek?.(previewPage.start_sec)}
                  className="text-primary-600 dark:text-primary-400 hover:underline"
                >
                  {formatTime(previewPage.start_sec)}
                </button>
              )}
            </div>
          </div>

          <div ref={listRef} className="flex-1 min-h-[calc(56.25cqw_+_16px)] @2xl:min-h-0 @2xl:h-auto @2xl:shrink-0 border-t @2xl:border-t-0 @2xl:border-l border-gray-200 dark:border-gray-700 p-2 @2xl:pr-3 flex flex-col @2xl:absolute @2xl:top-0 @2xl:right-0 @2xl:bottom-0 @2xl:w-40 gap-2 overflow-y-auto overlay-scroll overlay-scroll-lg">
            {pages.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPage(p.page_no)}
                className={`shrink-0 relative rounded border overflow-hidden transition-all w-full @2xl:h-auto ${
                  p.page_no === currentPageNo
                    ? 'border-primary-500 ring-1 ring-primary-300'
                    : 'border-gray-200 dark:border-gray-600 hover:border-gray-400'
                }`}
                title={`第 ${p.page_no} 页 · ${formatTime(p.start_sec)}`}
              >
                <img
                  src={`${STORAGE_BASE}/${p.image_path}`}
                  alt={`第 ${p.page_no} 页`}
                  className="w-full aspect-[16/9] @2xl:aspect-auto @2xl:max-h-none @2xl:h-auto object-contain bg-gray-100 dark:bg-gray-900"
                  loading="lazy"
                />
                <span className="hidden @2xl:block absolute bottom-0 left-0 right-0 bg-black/50 text-white text-[9px] text-center leading-3">
                  {p.page_no}
                </span>
              </button>
                  ))}
                </div>

                <div className="@2xl:hidden flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 py-2 shrink-0 border-t border-gray-200 dark:border-gray-700">
                  <span>第 {previewPage?.page_no} / {pages.length} 页</span>
                  {previewPage?.start_sec !== undefined && (
                    <button
                      type="button"
                      onClick={() => seek?.(previewPage.start_sec)}
                      className="text-primary-600 dark:text-primary-400 hover:underline"
                    >
                      {formatTime(previewPage.start_sec)}
                    </button>
                  )}
                </div>
              </div>


        {isFullscreen && createPortal(
          <div ref={fullscreenOverlayRef} className="fixed inset-0 z-[100] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setIsFullscreen(false)}>
            <div className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[90vw] h-[80vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">课件页</h3>
                  <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">Beta</span>
                </div>
                <button
                  onClick={() => setIsFullscreen(false)}
                  className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                  title="关闭"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="courseware-card relative flex-1 min-h-0 flex flex-col @3xl:flex-row overflow-hidden">
                <div ref={fullscreenPreviewRef} className="hidden @3xl:flex flex-1 min-h-0 min-w-0 flex-col items-center justify-center px-6 py-4 overflow-hidden @3xl:mr-64">
                  {previewPage && (
                    <img
                      src={`${STORAGE_BASE}/${previewPage.image_path}`}
                      alt={`课件页 ${previewPage.page_no}`}
                      className="max-w-full max-h-full rounded border border-gray-200 dark:border-gray-600 object-contain"
                      loading="lazy"
                    />
                  )}
                  <div className="flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 mt-2 shrink-0">
                    <span>第 {previewPage?.page_no} / {pages.length} 页</span>
                    {previewPage?.start_sec !== undefined && (
                      <button
                        type="button"
                        onClick={() => seek?.(previewPage.start_sec)}
                        className="text-primary-600 dark:text-primary-400 hover:underline"
                      >
                        {formatTime(previewPage.start_sec)}
                      </button>
                    )}
                  </div>
                </div>
                <div ref={fullscreenListRef} className="flex-1 min-h-0 @3xl:h-auto @3xl:shrink-0 border-t @3xl:border-t-0 @3xl:border-l border-gray-200 dark:border-gray-700 p-2 @3xl:pr-3 flex flex-col @3xl:absolute @3xl:top-0 @3xl:right-0 @3xl:bottom-0 @3xl:w-64 gap-2 overflow-y-auto overlay-scroll overlay-scroll-lg">
                  {pages.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPage(p.page_no)}
                      className={`shrink-0 relative rounded border overflow-hidden transition-all w-full aspect-[16/9] @3xl:h-auto @3xl:aspect-auto ${
                        p.page_no === currentPageNo
                          ? 'border-primary-500 ring-1 ring-primary-300'
                          : 'border-gray-200 dark:border-gray-600 hover:border-gray-400'
                      }`}
                      title={`第 ${p.page_no} 页 · ${formatTime(p.start_sec)}`}
                    >
                      <img
                        src={`${STORAGE_BASE}/${p.image_path}`}
                        alt={`第 ${p.page_no} 页`}
                        className="w-full aspect-[16/9] @3xl:h-auto @3xl:aspect-auto object-contain bg-gray-100 dark:bg-gray-900"
                        loading="lazy"
                      />
<span className="hidden @3xl:block absolute bottom-0 left-0 right-0 bg-black/50 text-white text-[9px] text-center leading-3">
                        {p.page_no}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="@3xl:hidden flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 py-2 shrink-0 border-t border-gray-200 dark:border-gray-700">
                  <span>第 {previewPage?.page_no} / {pages.length} 页</span>
                  {previewPage?.start_sec !== undefined && (
                    <button
                      type="button"
                      onClick={() => seek?.(previewPage.start_sec)}
                      className="text-primary-600 dark:text-primary-400 hover:underline"
                    >
                      {formatTime(previewPage.start_sec)}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>

      {showExportModal && createPortal(
        <div
          className="fixed inset-0 z-[100] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowExportModal(false)}
        >
          <div
            className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[90vw] h-[80vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 标题栏 */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">预览和导出课件</h3>
                <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">Beta</span>
              </div>
              <button
                onClick={() => setShowExportModal(false)}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                title="关闭"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* 课件页网格 */}
            <div className="flex-1 overflow-y-auto px-4 py-3 overlay-scroll overlay-scroll-lg">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-5">
                {pages.map((p) => (
                  <label
                    key={p.id}
                    className={`relative cursor-pointer rounded-lg border-2 overflow-hidden transition-all ${
                      selectedIds.has(p.id)
                        ? 'border-primary-500 ring-2 ring-primary-300'
                        : 'border-gray-300 dark:border-gray-500 hover:border-gray-400'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.has(p.id)}
                      onChange={() => toggleItem(p.id)}
                      className="absolute top-1.5 left-1.5 z-10 w-4 h-4 accent-primary-600 dark:accent-primary-400 cursor-pointer"
                    />
                    <img
                      src={`${STORAGE_BASE}/${p.image_path}`}
                      alt={`第 ${p.page_no} 页`}
                      className="w-full aspect-[16/10] object-contain bg-gray-100 dark:bg-gray-900"
                      loading="lazy"
                    />
                    <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-sm font-medium text-center py-0.5">
                      第 {p.page_no} 页
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div
              className="courseware-export-footer px-3 py-3 border-t border-gray-200 dark:border-gray-700 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="flex items-center gap-2 pl-3 shrink-0">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="w-4 h-4 accent-primary-600 dark:accent-primary-400 cursor-pointer"
                />
                <button
                  onClick={toggleAll}
                  className="text-sm text-primary-600 dark:text-primary-400 hover:underline"
                >
                  {allSelected ? '取消全选' : '全选'}
                </button>
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  已选 {selectedIds.size}/{pages.length}
                </span>
              </div>
              <div className="courseware-export-right flex items-center gap-3 shrink-0">
                <span className="text-sm text-gray-500 dark:text-gray-400 pl-3 shrink-0">格式选择</span>
                <div className="flex gap-2 shrink-0">
                  {(['pptx', 'pdf'] as CoursewareFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      onClick={() => setExportFormat(fmt)}
                      className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                        exportFormat === fmt
                          ? 'bg-primary-100 dark:bg-primary-900/40 text-primary-600 dark:text-primary-400'
                          : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                      }`}
                    >
                      {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              <div className="courseware-export-actions flex gap-2 shrink-0 ml-auto">
                <button
                  onClick={handlePreview}
                  disabled={selectedIds.size === 0 || previewing}
                  className="px-4 py-2 text-sm rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  {previewing ? '准备预览...' : '在线预览'}
                </button>
                <button
                  onClick={handleExport}
                  disabled={selectedIds.size === 0 || exporting}
                  className="px-4 py-2 text-sm rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  {exporting ? '导出中...' : `导出 ${selectedIds.size} 页课件`}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}