import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { courseKey } from '@/api/courses';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { useCourseUIStore } from '@/store/courseUI';
import type { Replay } from '@/types';

interface CourseSidebarProps {
  selectedReplayId?: number | null;
  expanded: boolean;
  onExpandedChange: (v: boolean) => void;
  replays?: Replay[];
  showReplays?: boolean;
  courseLoading?: boolean;
}

const ACTIVE_STATUSES = new Set(['queued', 'downloading', 'extracting_audio', 'asr_running', 'llm_running', 'persisting']);

export default function CourseSidebar({ selectedReplayId: selectedReplayIdProp, expanded, onExpandedChange, replays: replaysProp, showReplays = true, courseLoading = false }: CourseSidebarProps) {
  const { courseKey: currentKey = '' } = useParams<{ courseKey: string }>();
  const [searchParams] = useSearchParams();
  const urlReplayId = searchParams.get('replay');
  const selectedReplayId = selectedReplayIdProp != null ? String(selectedReplayIdProp) : urlReplayId;
  const activeTasks = useTaskStore((s) => s.activeTasks);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hasScrollbar, setHasScrollbar] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () => setHasScrollbar(el.scrollHeight > el.clientHeight);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded]);

  const { courses, replayCounts, latestReplayDate, allReplays, loaded, loading, load } = useCourseListStore();
  const { searchQuery, sortKey, setSearchQuery, setSortKey } = useCourseUIStore();
  const justCollapsedRef = useRef(false);

  const handleCollapse = () => {
    onExpandedChange(false);
    justCollapsedRef.current = true;
    setTimeout(() => { justCollapsedRef.current = false; }, 400);
  };

  useEffect(() => {
    load();
  }, [load]);

  const replays = replaysProp ?? [];

  const filteredCourses = useMemo(() => {
    let list = [...courses];
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const dateDigits = q.replace(/\D/g, '');
      list = list.filter((c) => {
        const textMatch =
          c.title.toLowerCase().includes(q) ||
          (c.course_num ?? '').toLowerCase().includes(q) ||
          (c.teacher_name ?? '').toLowerCase().includes(q);
        if (textMatch) return true;
        if (dateDigits.length > 0) {
          const courseReplays = allReplays.filter((r) => r.course.id === c.id);
          return courseReplays.some((r) => {
            const rawDate = r.teach_time_str || r.class_begin_time || '';
            return rawDate.replace(/\D/g, '').includes(dateDigits);
          });
        }
        return false;
      });
    }
    if (sortKey === 'recent') {
      list.sort((a, b) => (latestReplayDate[b.id] ?? 0) - (latestReplayDate[a.id] ?? 0));
    } else if (sortKey === 'title') {
      list.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''));
    } else {
      list.sort((a, b) => (replayCounts[b.id] ?? 0) - (replayCounts[a.id] ?? 0));
    }
    return list;
  }, [courses, searchQuery, sortKey, latestReplayDate, replayCounts, allReplays]);

  const isReplayQueued = (r: Replay): boolean => {
    if (!r.lecture_id) return false;
    return activeTasks.some((t) => t.lecture_id === r.lecture_id && t.status === 'queued');
  };

  const isReplayParsing = (r: Replay): boolean => {
    if (!r.lecture_id) return false;
    return activeTasks.some((t) => t.lecture_id === r.lecture_id && ACTIVE_STATUSES.has(t.status) && t.status !== 'queued');
  };

  const dateDigits = searchQuery.trim().replace(/\D/g, '');
  const isDateSearch = dateDigits.length > 0;

  return (
    <div className="shrink-0 h-full relative">
      <div
        className={`h-full flex flex-col transition-all duration-300 overflow-hidden ${
          expanded
            ? 'w-[21rem] border-r border-gray-200 dark:border-gray-700/50 bg-gray-100/50 dark:bg-gray-800/50 backdrop-blur-sm'
            : 'w-0'
        }`}
      >
        <div className="min-w-[21rem] h-full flex flex-col">
          <div className="flex items-center px-4 py-3">
            <div className="flex items-center gap-2">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-500 dark:text-primary-400">
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              </svg>
              <h3 className="text-base font-semibold text-gray-700 dark:text-gray-200">课程列表</h3>
            </div>
          </div>
          <div className="px-3 pb-2 space-y-2">
            <div className="relative">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索课程或日期..."
                className="w-full pl-9 pr-3 py-2 text-base rounded-lg bg-gray-200/60 dark:bg-gray-700/60 border border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-1 focus:ring-primary-400"
              />
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => setSortKey('recent')}
                className={`text-sm px-2.5 py-1 rounded ${sortKey === 'recent' ? 'bg-primary-100 dark:bg-primary-800/50 text-primary-600 dark:text-primary-400' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700/40'}`}
              >
                最近更新
              </button>
              <button
                onClick={() => setSortKey('replays')}
                className={`text-sm px-2.5 py-1 rounded ${sortKey === 'replays' ? 'bg-primary-100 dark:bg-primary-800/50 text-primary-600 dark:text-primary-400' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700/40'}`}
              >
                回放数
              </button>
              <button
                onClick={() => setSortKey('title')}
                className={`text-sm px-2.5 py-1 rounded ${sortKey === 'title' ? 'bg-primary-100 dark:bg-primary-800/50 text-primary-600 dark:text-primary-400' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700/40'}`}
              >
                课程名
              </button>
            </div>
          </div>
          <div ref={scrollRef} className={`flex-1 overflow-y-auto pl-2 pb-3 sidebar-scroll ${hasScrollbar ? '' : 'pr-2'}`}>
            {loading && !loaded ? (
              <div className="h-full flex flex-col items-center justify-center gap-3">
                <div className="w-8 h-8 border-[3px] border-primary-200 border-t-primary-600 rounded-full animate-spin" />
                <span className="text-base text-gray-500 dark:text-gray-400">加载课程列表...</span>
              </div>
            ) : filteredCourses.length === 0 ? (
              <div className="h-full flex items-center justify-center">
                <span className="text-base text-gray-400 dark:text-gray-500">未找到匹配课程</span>
              </div>
            ) : (
              <div className="space-y-1">
                {filteredCourses.map((c) => {
                  const key = courseKey(c);
                  const isCurrent = key === currentKey;
                  const count = replayCounts[c.id] ?? 0;
                  const hasReplays = count > 0;
                  const courseLabel = c.course_num && c.fz_id ? `${c.course_num}[${c.fz_id.slice(-2)}]` : c.course_num || '';
                  const courseReplays = isCurrent ? replays : allReplays.filter((r) => r.course.id === c.id);
                  const displayReplays = isDateSearch
                    ? courseReplays.filter((r) => {
                        const rawDate = r.teach_time_str || r.class_begin_time || '';
                        return rawDate.replace(/\D/g, '').includes(dateDigits);
                      })
                    : courseReplays;
                  const showReplayList = showReplays && (isCurrent || isDateSearch) && displayReplays.length > 0;

                  return (
                    <div key={c.id}>
                      <Link
                        to={hasReplays ? `/courses/${key}` : '#'}
                        onClick={(e) => { if (!hasReplays) e.preventDefault(); }}
                        className={`relative block px-3 py-3 rounded-xl transition-all group ${
                          isCurrent
                            ? 'bg-primary-50 dark:bg-primary-900/30'
                            : hasReplays
                              ? 'hover:bg-gray-25 dark:hover:bg-gray-700/40'
                              : 'opacity-50'
                        }`}
                      >
                        {isCurrent && (
                          <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-7 rounded-r-full bg-primary-500 dark:bg-primary-400" />
                        )}
                        <div className={`text-base leading-snug line-clamp-2 ${
                          isCurrent
                            ? 'text-primary-700 dark:text-primary-300 font-medium'
                            : 'text-gray-700 dark:text-gray-300 group-hover:text-gray-900 dark:group-hover:text-gray-100'
                        }`}>
                          {c.title}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          {courseLabel && (
                            <span className={`text-xs px-2 py-0.5 rounded ${
                              isCurrent
                                ? 'bg-primary-100 dark:bg-primary-800/50 text-primary-600 dark:text-primary-400'
                                : 'bg-gray-100 dark:bg-gray-700/50 text-gray-400 dark:text-gray-500'
                            }`}>
                              {courseLabel}
                            </span>
                          )}
                          <span className="text-sm text-gray-400 dark:text-gray-500">
                            {c.teacher_name || ''}
                          </span>
                          {isCurrent && courseLoading && (
                            <svg className="animate-spin ml-auto text-primary-500 dark:text-primary-400" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                            </svg>
                          )}
                          {replayCounts[c.id] != null && !((isCurrent && courseLoading)) && (
                            <span className={`text-xs ml-auto ${
                              isCurrent
                                ? 'text-primary-500 dark:text-primary-400'
                                : 'text-gray-400 dark:text-gray-500'
                            }`}>
                              {count}节
                            </span>
                          )}
                        </div>
                      </Link>
                      {showReplayList && (
                        <div className="ml-1 mt-0.5 mb-1 border-l border-gray-200 dark:border-gray-700 pl-2 space-y-0.5">
                          {displayReplays.map((r) => {
                            const rawDate = r.teach_time_str || r.class_begin_time?.split(' ')[0] || '';
                            const digits = rawDate.replace(/\D/g, '');
                            const dateStr = digits.length >= 8
                              ? `${digits.slice(0,4)}-${digits.slice(4,6)}-${digits.slice(6,8)}`
                              : rawDate || '—';
                            const section = r.course_between?.replace(/^\d{4}[-/]?\d{2}[-/]?\d{2}[\s·]*/, '') || '';
                            const isActive = selectedReplayId === String(r.id);
                            const isQueued = isReplayQueued(r);
                            const isParsing = isReplayParsing(r);
                            return (
                              <Link
                                key={r.id}
                                to={`/courses/${key}?replay=${r.id}`}
                                className={`block px-2 py-1.5 rounded transition-all ${
                                  isActive
                                    ? 'bg-primary-100 dark:bg-primary-900/40 font-medium'
                                    : 'hover:bg-gray-100 dark:hover:bg-gray-700/40'
                                }`}
                              >
                                <span className={`text-base ${isActive ? 'text-primary-700 dark:text-primary-300' : 'text-gray-700 dark:text-gray-200'}`}>
                                  {dateStr}
                                </span>
                                {section && (
                                  <span className={`ml-1.5 text-sm ${isActive ? 'text-primary-500 dark:text-primary-400' : 'text-gray-400 dark:text-gray-500'}`}>
                                    {section}
                                  </span>
                                )}
                                {r.class_room && (
                                  <span className={`ml-1.5 text-sm ${isActive ? 'text-primary-400 dark:text-primary-500' : 'text-gray-400 dark:text-gray-500'}`}>
                                    {r.class_room}
                                  </span>
                                )}
                                {(isQueued || isParsing) && (
                                  <span className="ml-1.5">
                                    {isQueued && (
                                      <span className="text-xs text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-800/40 px-1.5 py-0.5 rounded">
                                        排队中
                                      </span>
                                    )}
                                    {isParsing && (
                                      <span className="text-xs text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-800/40 px-1.5 py-0.5 rounded">
                                        解析中
                                      </span>
                                    )}
                                  </span>
                                )}
                              </Link>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
      {expanded && (
        <button
          onClick={handleCollapse}
          className="absolute left-full top-1/2 -translate-y-1/2 w-6 h-12 flex items-center justify-center rounded-r-lg bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400 hover:bg-primary-100 dark:hover:bg-primary-900/50 transition-all border border-l-0 border-gray-200 dark:border-gray-700"
          title="收起课程列表"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      )}
      {!expanded && (
        <>
          <div
            className="absolute left-full top-0 bottom-0 w-6 z-10"
            onMouseEnter={() => { if (!justCollapsedRef.current) onExpandedChange(true); }}
          />
          <button
            onClick={() => onExpandedChange(true)}
            className="absolute left-full top-1/2 -translate-y-1/2 w-6 h-12 flex items-center justify-center rounded-r-lg bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400 hover:bg-primary-100 dark:hover:bg-primary-900/50 transition-all border border-l-0 border-gray-200 dark:border-gray-700"
            title="展开课程列表"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        </>
      )}
    </div>
  );
}