import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Transcript } from '@/types';
import { formatTime } from '@/utils/time';
import { SeekContext } from '@/components/Course/Player';
import { client } from '@/api/client';

type SubtitleFormat = 'srt' | 'vtt' | 'ass';

interface SubtitleProps {
  transcripts: Transcript[];
  currentSec: number;
  onSeek?: (t: number) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
  lectureId?: number;
  showExportModal?: boolean;
  onExportModalChange?: (v: boolean) => void;
}

export default function Subtitle({ transcripts, currentSec, onSeek, onRegenerate, regenerating, lectureId, showExportModal: showExportModalProp, onExportModalChange }: SubtitleProps) {
  const seek = useContext(SeekContext) ?? onSeek;
  const active = transcripts.find((t) => currentSec >= t.start_sec && currentSec <= t.end_sec);
  const activeRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(true);

  // 导出弹窗状态
  const [internalShowExportModal, setInternalShowExportModal] = useState(false);
  const showExportModal = showExportModalProp ?? internalShowExportModal;
  const setShowExportModal = (v: boolean) => {
    if (onExportModalChange) onExportModalChange(v);
    else setInternalShowExportModal(v);
  };
  const [exportFormat, setExportFormat] = useState<SubtitleFormat>('srt');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [exporting, setExporting] = useState(false);


  // 默认全选：transcripts 变化时重置选中状态
  useEffect(() => {
    setSelectedIds(new Set(transcripts.map((t) => t.id)));
  }, [transcripts]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [active?.id]);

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
      if (prev.size === transcripts.length) return new Set();
      return new Set(transcripts.map((t) => t.id));
    });
  };

  const handleExport = async () => {
    if (selectedIds.size === 0 || !lectureId) return;
    setExporting(true);
    try {
      const idsParam = selectedIds.size === transcripts.length
        ? undefined
        : Array.from(selectedIds).join(',');
      const params: Record<string, string> = { format: exportFormat };
      if (idsParam) params.ids = idsParam;

      const resp = await client.get(`/lectures/${lectureId}/export_subtitle`, {
        params,
        responseType: 'blob',
      });
      const blob = resp.data as Blob;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const cd = resp.headers['content-disposition'] || '';
      const utf8Match = cd.match(/filename\*=UTF-8''([^;]+)/);
      const asciiMatch = cd.match(/filename="([^"]+)"/);
      a.download = utf8Match ? decodeURIComponent(utf8Match[1]) : (asciiMatch ? asciiMatch[1] : `subtitle_${lectureId}.${exportFormat}`);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setShowExportModal(false);
    } finally {
      setExporting(false);
    }
  };

  const allSelected = selectedIds.size === transcripts.length;

  return (
    <>
      <div className="shrink-0 border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden">
        <div className="flex items-center justify-between w-full px-4 py-2 border-b dark:border-gray-700">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-2"
          >
            <span className="text-sm font-medium">字幕</span>
            {transcripts.length > 0 && <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>}
          </button>
          <div className="flex items-center gap-3">
            {transcripts.length > 0 && onRegenerate && (
              <button
                onClick={onRegenerate}
                disabled={regenerating}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-40"
                title="重新生成字幕"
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
            {transcripts.length > 0 && lectureId && (
              <button
                onClick={() => setShowExportModal(true)}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                title="导出字幕"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            )}
            <button
              onClick={() => setCollapsed((c) => !c)}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
            >
              <svg
                width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                strokeLinecap="round" strokeLinejoin="round"
                className={`transition-transform ${collapsed ? '' : 'rotate-180'}`}
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
          </div>
        </div>
        {!collapsed && (
          <div className="h-32 overflow-y-auto p-2 overlay-scroll overlay-scroll-lg">
            {transcripts.length === 0 ? (
              <div className="h-full flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm">解析完成后自动生成</div>
            ) : (
              transcripts.map((t) => (
                <div
                  key={t.id}
                  ref={t.id === active?.id ? activeRef : undefined}
                  onClick={() => seek?.(t.start_sec)}
                  className={`cursor-pointer px-2 py-1 rounded ${t.id === active?.id ? 'bg-primary-100 dark:bg-primary-900/40' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">{formatTime(t.start_sec)}</span>
                    <span className="min-w-0">{t.text}</span>
                  </div>
                </div>
              ))
            )}
          </div>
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
                <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">导出字幕</h3>
                <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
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

            {/* 字幕列表 */}
            <div className="flex-1 overflow-y-auto px-4 py-2 overlay-scroll overlay-scroll-lg">
              {transcripts.map((t) => (
                <label
                  key={t.id}
                  className="flex items-start gap-2 cursor-pointer px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(t.id)}
                    onChange={() => toggleItem(t.id)}
                    className="mt-0.5 shrink-0 w-4 h-4 accent-primary-600 dark:accent-primary-400 cursor-pointer"
                  />
                  <div className="flex items-baseline gap-2 text-sm min-w-0">
                    <span className="text-gray-500 dark:text-gray-400 text-xs shrink-0">{formatTime(t.start_sec)}</span>
                    <span className="min-w-0">{t.text}</span>
                  </div>
                </label>
              ))}
            </div>

            {/* 底部：全选 + 格式选择 + 导出按钮 */}
            <div
              className="export-footer px-3 py-3 border-t border-gray-200 dark:border-gray-700 flex flex-wrap items-center justify-between gap-4"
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
                  已选 {selectedIds.size}/{transcripts.length}
                </span>
              </div>
              <div
                className="export-right flex items-center gap-3 flex-wrap ml-auto"
              >
                <span className="text-sm text-gray-500 dark:text-gray-400 pl-3 shrink-0">格式选择</span>
                <div className="flex gap-2 shrink-0">
                  {(['srt', 'vtt', 'ass'] as SubtitleFormat[]).map((fmt) => (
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
                <button
                  onClick={handleExport}
                  disabled={selectedIds.size === 0 || exporting}
                  className="export-button px-4 py-2 text-sm rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 ml-auto"
                >
                  {exporting ? '导出中...' : `导出 ${selectedIds.size} 条字幕`}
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
