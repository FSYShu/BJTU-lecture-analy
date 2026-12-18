import { useContext, useEffect, useRef, useState } from 'react';
import type { Transcript } from '@/types';
import { formatTime } from '@/utils/time';
import { SeekContext } from '@/components/Player';

interface SubtitleProps {
  transcripts: Transcript[];
  currentSec: number;
  onSeek?: (t: number) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
}

export default function Subtitle({ transcripts, currentSec, onSeek, onRegenerate, regenerating }: SubtitleProps) {
  const seek = useContext(SeekContext) ?? onSeek;
  const active = transcripts.find((t) => currentSec >= t.start_sec && currentSec <= t.end_sec);
  const activeRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(true);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [active?.id]);

  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden">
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
        <div className="h-32 overflow-y-auto p-2">
          {transcripts.length === 0 ? (
            <div className="text-gray-400 dark:text-gray-500 text-sm text-center py-8">解析完成后自动生成</div>
          ) : (
            transcripts.map((t) => (
              <div
                key={t.id}
                ref={t.id === active?.id ? activeRef : undefined}
                onClick={() => seek?.(t.start_sec)}
                className={`cursor-pointer px-2 py-1 rounded ${t.id === active?.id ? 'bg-primary-100 dark:bg-primary-900/40' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}`}
              >
                <span className="text-xs text-gray-500 dark:text-gray-400">{formatTime(t.start_sec)}</span>
                <span className="ml-2">{t.text}</span>

              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
