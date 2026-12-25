import { useContext, useMemo, useState } from 'react';
import type { Keypoint } from '@/types';
import { formatTime } from '@/utils/time';

import { SeekContext } from '@/components/Course/Player';

interface KeypointsProps {
  keypoints: Keypoint[];
  currentSec?: number;
  onSeek?: (t: number) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
  style?: React.CSSProperties;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  hideCollapse?: boolean;
  parseDone?: boolean;
}

const CATEGORY_LABEL: Record<string, string> = {
  concept: '概念', formula: '公式', example: '例题', exam_point: '考点',
};

const CATEGORY_STYLE: Record<string, string> = {
  concept: 'bg-blue-50 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
  formula: 'bg-purple-50 text-purple-600 dark:bg-purple-900/40 dark:text-purple-300',
  example: 'bg-green-50 text-green-600 dark:bg-green-900/40 dark:text-green-300',
  exam_point: 'bg-orange-50 text-orange-600 dark:bg-orange-900/40 dark:text-orange-300',
};

export default function Keypoints({ keypoints, currentSec, onSeek, onRegenerate, regenerating, style, collapsed: collapsedProp, onCollapsedChange, hideCollapse, parseDone }: KeypointsProps) {
  const seek = useContext(SeekContext) ?? onSeek;
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = collapsedProp ?? internalCollapsed;
  const toggleCollapsed = () => {
    const next = !collapsed;
    if (onCollapsedChange) onCollapsedChange(next);
    else setInternalCollapsed(next);
  };
  // 接口按 timestamp_sec 升序返回，取最后一条「已经开始讲」的即当前重点
  const activeId = useMemo(() => {
    if (currentSec === undefined) return null;
    let id: number | null = null;
    for (const k of keypoints) {
      if (k.timestamp_sec <= currentSec) id = k.id;
    }
    return id;
  }, [keypoints, currentSec]);

  return (
    <div
      className={`flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0 ${collapsed ? 'shrink-0' : ''}`}
      style={collapsed ? undefined : style}
    >
      <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700 shrink-0">
        {hideCollapse ? (
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">重点列表</span>
            {keypoints.length > 0 && <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>}
          </div>
        ) : (
          <button
            onClick={toggleCollapsed}
            className="flex items-center gap-2"
          >
            <span className="text-sm font-medium">重点列表</span>
            {keypoints.length > 0 && <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>}
          </button>
        )}
        <div className="flex items-center gap-3">
          {(keypoints.length > 0 || parseDone) && onRegenerate && (
            <button
              onClick={onRegenerate}
              disabled={regenerating}
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-40"
              title="重新生成重点列表"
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
          {!hideCollapse && (
            <button
              onClick={toggleCollapsed}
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
          )}
        </div>
      </div>
      {!collapsed && (
        <div className="flex-1 overflow-y-auto min-h-0 overlay-scroll overlay-scroll-lg">
          {keypoints.length === 0 ? (
            <div className="h-full flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm">
              {parseDone ? '解析未返回有效内容' : '解析完成后自动生成'}
            </div>
          ) : (
            keypoints.map((k) => (
              <div
                key={k.id}
                onClick={() => seek?.(k.timestamp_sec)}
                className={`cursor-pointer py-2 px-4 border-b dark:border-gray-700 last:border-0 hover:bg-gray-50 dark:hover:bg-gray-700/50 ${
                  k.id === activeId ? 'bg-primary-50 dark:bg-primary-900/40' : ''
                }`}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      seek?.(k.timestamp_sec);
                    }}
                    title={`跳转到 ${formatTime(k.timestamp_sec)}`}
                    aria-label={`跳转到 ${formatTime(k.timestamp_sec)}`}
                    className="text-xs text-primary-600 dark:text-primary-400 font-medium rounded px-0.5 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
                  >
                    {formatTime(k.timestamp_sec)}
                  </button>
                  {k.category && (
                    <span className={`text-xs px-1.5 py-0.5 rounded ${CATEGORY_STYLE[k.category] || 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>
                      {CATEGORY_LABEL[k.category] || k.category}
                    </span>
                  )}
                  <span className="font-medium text-gray-800 dark:text-gray-100">{k.title}</span>
                </div>
                {k.summary && <div className="text-sm text-gray-600 dark:text-gray-300 mt-1">{k.summary}</div>}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
