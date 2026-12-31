import { useState } from 'react';
import type { Summary } from '@/types';
import { SpinnerIcon, RegenerateIcon, ChevronDownIcon, SummaryIcon } from '@/components/Icons';

interface SummaryProps {
  summary: Summary;
  onRegenerate?: () => void;
  regenerating?: boolean;
  style?: React.CSSProperties;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  hideCollapse?: boolean;
  onAddToChat?: (text: string) => void;
}

export default function SummaryView({ summary, onRegenerate, regenerating, style, collapsed: collapsedProp, onCollapsedChange, hideCollapse, onAddToChat }: SummaryProps) {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = collapsedProp ?? internalCollapsed;
  const toggleCollapsed = () => {
    const next = !collapsed;
    if (onCollapsedChange) onCollapsedChange(next);
    else setInternalCollapsed(next);
  };
  let chapters: any[] = [];
  let details: any[] = [];
  let hints: any[] = [];
  try { chapters = JSON.parse(summary.chapter_points || '[]'); } catch { /* 容错 */ }
  try { details = JSON.parse(summary.key_details || '[]'); } catch { /* 容错 */ }
  try { hints = JSON.parse(summary.review_hints || '[]'); } catch { /* 容错 */ }

  const formatSummaryText = () => {
    const parts: string[] = [];
    if (summary.overview) parts.push(`【课程概览】\n${summary.overview}`);
    if (chapters.length > 0) {
      const chapterText = chapters.map((c) => {
        const chapterTitle = c.chapter ?? c;
        const points = Array.isArray(c.points) ? c.points.map((p: string) => `  - ${p}`).join('\n') : '';
        return `${chapterTitle}${points ? '\n' + points : ''}`;
      }).join('\n');
      parts.push(`【章节要点】\n${chapterText}`);
    }
    if (details.length > 0) {
      const detailText = details.map((d) => {
        if (typeof d === 'string') return d;
        return `${d.title ?? ''}${d.detail ? '\n' + d.detail : ''}`;
      }).join('\n');
      parts.push(`【重点详解】\n${detailText}`);
    }
    if (hints.length > 0) {
      const hintText = hints.map((h) => typeof h === 'string' ? h : h.text ?? JSON.stringify(h)).join('\n');
      parts.push(`【复习提示】\n${hintText}`);
    }
    return parts.join('\n\n');
  };

  return (
    <div
      className={`flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 min-h-0 overflow-hidden ${collapsed ? 'shrink-0' : ''}`}
      style={collapsed ? undefined : style}
    >
      <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700 shrink-0">
        {hideCollapse ? (
          <div className="flex items-center gap-2">
            <SummaryIcon size={16} className="text-primary-600 dark:text-primary-400" /><span className="text-sm font-semibold">课程总结</span>
            <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
            <span className="text-[11px] text-gray-400 dark:text-gray-500">右键可添加到AI问答</span>
          </div>
        ) : (
          <button
            onClick={toggleCollapsed}
            className="flex items-center gap-2"
          >
            <SummaryIcon size={16} className="text-primary-600 dark:text-primary-400" /><span className="text-sm font-semibold">课程总结</span>
            <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
            <span className="text-[11px] text-gray-400 dark:text-gray-500">右键可添加到AI问答</span>
          </button>
        )}
        <div className="flex items-center gap-3">
          {summary && onRegenerate && (
            <button
              onClick={onRegenerate}
              disabled={regenerating}
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-40"
              title="重新生成课程总结"
            >
              {regenerating ? (
                <SpinnerIcon size={14} className="animate-spin" />
              ) : (
                <RegenerateIcon size={14} />
              )}
            </button>
          )}
          {!hideCollapse && (
            <button
              onClick={toggleCollapsed}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
            >
              <ChevronDownIcon size={16} className={`transition-transform ${collapsed ? '' : 'rotate-180'}`} />
            </button>
          )}
        </div>
      </div>
      {!collapsed && (
        <div
          className="p-4 space-y-4 overflow-y-auto flex-1 min-h-0 overlay-scroll overlay-scroll-lg"
          onContextMenu={(e) => {
            e.preventDefault();
            const selectedText = window.getSelection()?.toString().trim();
            if (selectedText) {
              onAddToChat?.(selectedText);
            } else {
              onAddToChat?.(formatSummaryText());
            }
          }}
        >
          {summary.overview && (
            <section>
              <h3 className="font-semibold text-base mb-1">课程概览</h3>
              <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{summary.overview}</p>
            </section>
          )}
          {chapters.length > 0 && (
            <section>
              <h3 className="font-semibold text-base mb-1">章节要点</h3>
              <div className="space-y-2">
                {chapters.map((c, i) => (
                  <div key={i}>
                    <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">{c.chapter ?? c}</div>
                    {Array.isArray(c.points) && c.points.length > 0 && (
                      <ul className="text-sm list-disc pl-5 mt-0.5 space-y-0.5 text-gray-600 dark:text-gray-300">
                        {c.points.map((p: string, j: number) => <li key={j}>{p}</li>)}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
          {details.length > 0 && (
            <section>
              <h3 className="font-semibold text-base mb-2">重点详解</h3>
              <div className="space-y-3">
                {details.map((d, i) => (
                  <div key={i} className="border-l-2 border-gray-200 dark:border-gray-700 pl-3">
                    {typeof d === 'string' ? (
                      <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{d}</p>
                    ) : (
                      <>
                        {d.title && <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">{d.title}</div>}
                        {d.detail && <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed mt-0.5">{d.detail}</p>}
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
          {hints.length > 0 && (
            <section>
              <h3 className="font-semibold text-base mb-1">复习提示</h3>
              <ul className="text-sm list-disc pl-5 space-y-1 text-gray-700 dark:text-gray-300">
                {hints.map((h, i) => <li key={i}>{typeof h === 'string' ? h : h.text ?? JSON.stringify(h)}</li>)}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}