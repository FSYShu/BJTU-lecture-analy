import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Transformer } from 'markmap-lib';
import { Markmap } from 'markmap-view';
import type { Mindmap } from '@/types';
import { SeekContext } from '@/components/Course/Player';

interface MindmapProps {
  mindmap: Mindmap;
  onSeek?: (t: number) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
  style?: React.CSSProperties;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  isFullscreen?: boolean;
  onFullscreenChange?: (v: boolean) => void;
  hideCollapse?: boolean;
}

export default function MindmapView({ mindmap, onSeek, onRegenerate, regenerating, style, collapsed: collapsedProp, onCollapsedChange, isFullscreen: isFullscreenProp, onFullscreenChange, hideCollapse }: MindmapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mmRef = useRef<Markmap | null>(null);
  const onSeekRef = useRef(onSeek);
  const seek = useContext(SeekContext) ?? onSeek;
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = collapsedProp ?? internalCollapsed;
  const toggleCollapsed = () => {
    const next = !collapsed;
    if (onCollapsedChange) onCollapsedChange(next);
    else setInternalCollapsed(next);
  };
  const [internalIsFullscreen, setInternalIsFullscreen] = useState(false);
  const isFullscreen = isFullscreenProp ?? internalIsFullscreen;
  const setIsFullscreen = (v: boolean) => {
    if (onFullscreenChange) onFullscreenChange(v);
    else setInternalIsFullscreen(v);
  };


  useEffect(() => {
    onSeekRef.current = seek;
  }, [seek]);

  const md = buildMarkdown(mindmap);

  useEffect(() => {
    if (collapsed || !svgRef.current) return;
    const { root } = new Transformer().transform(md);

    if (!mmRef.current) {
      mmRef.current = Markmap.create(svgRef.current, undefined, root);
      requestAnimationFrame(() => mmRef.current?.fit());
    } else {
      mmRef.current.setData(root);
      requestAnimationFrame(() => mmRef.current?.fit());
    }

    return () => {
      mmRef.current?.destroy();
      mmRef.current = null;
    };
  }, [md, collapsed]);

  // 容器尺寸变化时自动 fit（展开/收起、拖拽调整高度等场景）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (mmRef.current && !collapsed) {
        requestAnimationFrame(() => mmRef.current?.fit());
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapsed]);

  useEffect(() => {
    if (isFullscreen && mmRef.current) {
      requestAnimationFrame(() => {
        mmRef.current?.fit();
      });
    }
  }, [isFullscreen]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      const el = target?.closest?.('[data-t]');
      if (el) {
        const t = parseFloat(el.getAttribute('data-t') || '');
        if (!Number.isNaN(t)) onSeekRef.current?.(t);
      }
    };
    svg.addEventListener('click', onClick);
    return () => svg.removeEventListener('click', onClick);
  }, []);

  return (
    <>
      <div
        className={`flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0 ${collapsed ? 'shrink-0' : ''}`}
        style={collapsed ? undefined : style}
      >
        <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700 shrink-0">
          {hideCollapse ? (
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">思维导图</span>
              <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
            </div>
          ) : (
            <button
              onClick={toggleCollapsed}
              className="flex items-center gap-2"
            >
              <span className="text-sm font-medium">思维导图</span>
              <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
            </button>
          )}
          <div className="flex items-center gap-3">
            {mindmap && onRegenerate && (
              <button
                onClick={onRegenerate}
                disabled={regenerating}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-40"
                title="重新生成思维导图"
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
                onClick={() => setIsFullscreen(true)}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                title="扩展显示"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
                </svg>
            </button>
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
          <div ref={containerRef} className="flex-1 min-h-0">
            <svg ref={svgRef} className="w-full h-full" />
          </div>
        )}
      </div>

      {isFullscreen && createPortal(
        <div className="fixed inset-0 z-[100] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setIsFullscreen(false)}>
          <div className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[90vw] h-[80vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">思维导图</h3>
                <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">AI</span>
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
            <div className="flex-1 overflow-hidden">
              <FullscreenMindmap mindmap={mindmap} seek={seek ?? (() => {})} />
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

function FullscreenMindmap({ mindmap, seek }: { mindmap: Mindmap; seek: (t: number) => void }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const mmRef = useRef<Markmap | null>(null);
  const md = buildMarkdown(mindmap);

  useEffect(() => {
    if (!svgRef.current) return;
    const { root } = new Transformer().transform(md);
    mmRef.current = Markmap.create(svgRef.current, undefined, root);
    requestAnimationFrame(() => mmRef.current?.fit());

    return () => {
      mmRef.current?.destroy();
      mmRef.current = null;
    };
  }, [md]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      const el = target?.closest?.('[data-t]');
      if (el) {
        const t = parseFloat(el.getAttribute('data-t') || '');
        if (!Number.isNaN(t)) seek(t);
      }
    };
    svg.addEventListener('click', onClick);
    return () => svg.removeEventListener('click', onClick);
  }, [seek]);

  return <svg ref={svgRef} className="w-full h-full" />;
}

function buildMarkdown(m: Mindmap): string {
  let nodes: any[] = [];
  try { nodes = JSON.parse(m.nodes); } catch { /* 容错 */ }
  let md = `# ${m.root_topic}\n`;
  for (const mod of nodes) {
    md += `## ${mod.module}\n`;
    for (const kp of mod.knowledge_points || []) {
      const name = String(kp.name ?? '');
      md += kp.timestamp_sec != null
        ? `- <span data-t="${kp.timestamp_sec}">${name}</span>\n`
        : `- ${name}\n`;
    }
  }
  return md;
}
