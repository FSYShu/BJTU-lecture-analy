import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';import { courseKey } from '@/api/courses';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { useCourseUIStore } from '@/store/courseUI';
import { useNowPlayingStore } from '@/store/nowPlaying';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';
import { replaySortKey } from '@/utils/time';
import type { Replay } from '@/types';

/** 文本溢出时 hover 或选中跑马灯滚动，左右遮罩独立控制 */
function MarqueeText({ children, active }: { children: React.ReactNode; active?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [distance, setDistance] = useState(0);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const inner = innerRef.current;
    if (!container || !inner) return;
    const dist = inner.scrollWidth - container.clientWidth;
    setOverflowing(dist > 1);
    setDistance(-dist);
  }, [children]);

  const scrollClass = overflowing
    ? `sidebar-marquee ${active ? 'sidebar-marquee-active' : ''}`
    : '';
  const maskClass = overflowing
    ? `sidebar-right-mask ${active ? 'sidebar-right-mask-active' : ''}`
    : '';

  return (
    <div
      ref={containerRef}
      className="overflow-hidden flex-1 min-w-0"
    >
      <div className={maskClass}>
        <div className={overflowing ? `sidebar-left-mask ${active ? 'sidebar-left-mask-active' : ''}` : ''}>
          <div
            ref={innerRef}
            className={`inline-block whitespace-nowrap ${overflowing ? 'pr-2' : ''} ${scrollClass}`}
            style={overflowing ? { '--marquee-distance': `${distance}px` } as React.CSSProperties : undefined}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

interface CourseSidebarProps {
  selectedReplayId?: number | null;
  expanded: boolean;
  onExpandedChange: (v: boolean) => void;
  replays?: Replay[];
  showReplays?: boolean;
  courseLoading?: boolean;
}

const ACTIVE_STATUSES = new Set(['queued', 'fetching_metadata', 'extracting_audio', 'asr_running', 'llm_running', 'courseware_running', 'persisting']);

export default function CourseSidebar({ selectedReplayId: selectedReplayIdProp, expanded, onExpandedChange, replays: replaysProp, showReplays = true, courseLoading = false }: CourseSidebarProps) {
  const isNarrow = useIsNarrowScreen();
  const { courseKey: currentKey = '' } = useParams<{ courseKey: string }>();
  const [searchParams] = useSearchParams();
  const urlReplayId = searchParams.get('replay');
  const selectedReplayId = selectedReplayIdProp != null ? String(selectedReplayIdProp) : urlReplayId;
  const activeTasks = useTaskStore((s) => s.activeTasks);
  const scrollRef = useRef<HTMLDivElement>(null);


  const { courses, replayCounts, parsedCounts, replayErrors, latestReplayDate, allReplays, loaded, loading, load, refresh } = useCourseListStore();
  const { searchQuery, sortKey, setSearchQuery, setSortKey } = useCourseUIStore();
  const nowPlaying = useNowPlayingStore();
  const justCollapsedRef = useRef(false);
  const prevActiveCountRef = useRef<number>(0);

  // 侧栏自主加载：确保在任何页面（CourseDetail 等）都能自动拉取课程列表
  useEffect(() => {
    if (!loaded && !loading) {
      load().catch(() => {});
    }
  }, [loaded, loading, load]);

  // 有活跃任务时定期刷新（/replays 已改为读 DB，不访问平台，成本很低）
  useEffect(() => {
    const prevCount = prevActiveCountRef.current;
    prevActiveCountRef.current = activeTasks.length;

    if (activeTasks.length > 0) {
      const timer = window.setInterval(() => {
        refresh();
      }, 3000);
      return () => window.clearInterval(timer);
    }

    // 任务从有到无时，延迟刷新确保后端数据已落库
    if (prevCount > 0 && activeTasks.length === 0) {
      const timer = window.setTimeout(() => {
        refresh();
      }, 2000);
      return () => window.clearTimeout(timer);
    }
  }, [activeTasks.length, refresh]);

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
        const courseReplays = allReplays.filter((r) => r.course.id === c.id);
        // 匹配回放标题（上传视频的回放名称存在 teach_time_str 中）
        if (courseReplays.some((r) => (r.teach_time_str ?? '').toLowerCase().includes(q))) return true;
        if (dateDigits.length > 0) {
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

  const isReplayParsed = (r: Replay): boolean => {
    return !!r.has_full_result && !isReplayQueued(r) && !isReplayParsing(r);
  };

  const isReplayPartialParsed = (r: Replay): boolean => {
    return !!r.has_result && !r.has_full_result && !isReplayQueued(r) && !isReplayParsing(r);
  };

  const q = searchQuery.trim().toLowerCase();
  const isSearch = q.length > 0;
  const dateDigits = q.replace(/\D/g, '');
  const isDateSearch = dateDigits.length > 0;

  return (
    <>
      {isNarrow && expanded && (
        <div
          className="fixed inset-0 bg-black/10 backdrop-blur-sm z-[15]"
          onClick={handleCollapse}
        />
      )}
      <div
        className={`absolute top-0 left-0 h-full transition-transform duration-300 z-20 ${isNarrow ? 'w-[18rem]' : 'w-[21rem]'}`}
        style={{ transform: expanded ? 'translateX(0)' : 'translateX(-100%)' }}
      >
        <div className="h-full flex flex-col border-r border-gray-200 dark:border-gray-700/50 bg-accent-50 dark:bg-gray-825">
          <div className="h-full flex flex-col">
            {isNarrow && (
              <>
                <div className="px-4 py-3 flex flex-col gap-4">
                  <Link to="/" className="flex items-center gap-2">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-600 dark:text-primary-400">
                      <path d="M3 10L12 3L21 10V21a2 2 0 0 1-2 2H15V14H9V23H5a2 2 0 0 1-2-2Z" />
                    </svg>
                    <span className={`text-base font-semibold ${!currentKey ? 'text-primary-600 dark:text-primary-400' : 'text-gray-700 dark:text-gray-200'}`}>主页</span>
                  </Link>
                  {nowPlaying.courseKey && (
                    <Link
                      to={`/courses/${nowPlaying.courseKey}${nowPlaying.replayId ? `?replay=${nowPlaying.replayId}` : ''}`}
                      className="flex items-center gap-2 min-w-0"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-600 dark:text-primary-400 shrink-0">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      <span className={`text-base font-semibold truncate ${currentKey ? 'text-primary-600 dark:text-primary-400' : 'text-gray-700 dark:text-gray-200'}`}>
                        正在播放 - {nowPlaying.courseTitle}
                      </span>
                    </Link>
                  )}
                </div>
                <div className="border-b border-gray-200 dark:border-gray-700/50 mx-4" />
              </>
            )}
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
            <div ref={scrollRef} className="flex-1 overflow-y-auto pl-2 pr-2 pb-3 sidebar-scroll overlay-scroll">
              {!loaded ? (
                <div className="h-full flex flex-col items-center justify-center gap-3">
                  <div className="w-12 h-12 border-[3px] border-primary-200 border-t-primary-600 rounded-full animate-spin" />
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
                    const hasError = !!replayErrors[c.id];
                    const count = replayCounts[c.id];
                    const hasReplays = (count ?? 0) > 0;
                    const courseLabel = c.source === 'upload' ? '' : (c.course_num && c.fz_id ? `${c.course_num}[${c.fz_id}]` : c.course_num || '');
                    const allReplaysForCourse = allReplays.filter((r) => r.course.id === c.id);
                    const courseReplays = allReplaysForCourse.length > 0
                      ? [...allReplaysForCourse].sort((a, b) => replaySortKey(b).localeCompare(replaySortKey(a)))
                      : (isCurrent ? replays : []);
                    const courseTitleMatched = isSearch && (
                      c.title.toLowerCase().includes(q) ||
                      (c.course_num ?? '').toLowerCase().includes(q) ||
                      (c.teacher_name ?? '').toLowerCase().includes(q)
                    );
                    const displayReplays = isSearch && !courseTitleMatched
                      ? courseReplays.filter((r) => {
                          if ((r.teach_time_str ?? '').toLowerCase().includes(q)) return true;
                          if (isDateSearch) {
                            const rawDate = r.teach_time_str || r.class_begin_time || '';
                            return rawDate.replace(/\D/g, '').includes(dateDigits);
                          }
                          return false;
                        })
                      : isDateSearch
                        ? courseReplays.filter((r) => {
                            const rawDate = r.teach_time_str || r.class_begin_time || '';
                            return rawDate.replace(/\D/g, '').includes(dateDigits);
                          })
                        : courseReplays;
                    const showReplayList = showReplays && (isCurrent || isSearch) && displayReplays.length > 0;

                    return (
                      <div key={c.id}>
                        {c.source === "upload" && (
                          <div className="my-1.5 mx-3 border-t border-gray-300 dark:border-gray-600" />
                        )}
                        <Link
                          to={hasReplays || hasError ? `/courses/${key}` : '#'}
                          onClick={(e) => { if (!hasReplays && !hasError) e.preventDefault(); }}
                          className={`relative block px-3 py-3 rounded-xl transition-all group ${
                            isCurrent
                              ? 'bg-primary-50 dark:bg-primary-900/30'
                              : hasReplays || hasError
                                ? 'hover:bg-gray-25 dark:hover:bg-gray-700/40'
                                : 'opacity-50'
                          }`}
                        >
                          {isCurrent && (
                            <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-7 rounded-r-full bg-primary-500 dark:bg-primary-400" />
                          )}
                          <div className="flex items-center gap-2">
                            <span className={`text-base leading-snug line-clamp-1 flex-1 ${
                              isCurrent
                                ? 'text-primary-700 dark:text-primary-300 font-medium'
                                : 'text-gray-700 dark:text-gray-300 group-hover:text-gray-900 dark:group-hover:text-gray-100'
                            }`}>
                              {c.title}
                            </span>
                            {isCurrent && courseLoading && (
                              <svg className="animate-spin shrink-0 text-primary-500 dark:text-primary-400" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                              </svg>
                            )}
                            {replayCounts[c.id] != null && !((isCurrent && courseLoading)) && (
                              <span className={`text-xs shrink-0 ${
                                isCurrent
                                  ? 'text-primary-500 dark:text-primary-400'
                                  : 'text-gray-400 dark:text-gray-500'
                              }`}>
                                {parsedCounts[c.id] ?? 0}/{count}节已解析
                              </span>
                            )}
                          </div>
                          {(courseLabel || c.teacher_name) && (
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
                              {c.teacher_name && (
                                <span className="text-sm text-gray-400 dark:text-gray-500">
                                  {c.teacher_name}
                                </span>
                              )}
                            </div>
                          )}
                        </Link>
                        {showReplayList && (
                          <div className="ml-1 mt-0.5 mb-1 border-l border-gray-200 dark:border-gray-700 pl-2 space-y-0.5">
                            {displayReplays.map((r) => {
                              const rawDate = r.teach_time_str || r.class_begin_time?.split(' ')[0] || '';
                              const digits = rawDate.replace(/\D/g, '');
                              const dateStr = digits.length >= 8
                                ? `${digits.slice(0,4)}-${digits.slice(4,6)}-${digits.slice(6,8)}`
                                : rawDate || '本地视频';
                              const section = r.course_between?.replace(/^\d{4}[-/]?\d{2}[-/]?\d{2}[\s·]*/, '') || '';
                              const isActive = selectedReplayId === String(r.id);
                              const isQueued = isReplayQueued(r);
                              const isParsing = isReplayParsing(r);
                              const isParsed = isReplayParsed(r);
                              const isPartialParsed = isReplayPartialParsed(r);
                              return (
                                <Link
                                  key={r.id}
                                  to={`/courses/${key}?replay=${r.id}`}
                                  onClick={(e) => { if (courseLoading) e.preventDefault(); }}
                                  className={`sidebar-replay-link flex items-center px-2 py-1.5 rounded transition-all ${
                                    courseLoading ? 'opacity-50' : ''
                                  } ${
                                    isActive
                                      ? 'bg-primary-50 dark:bg-primary-900/30 font-medium'
                                      : 'hover:bg-gray-100 dark:hover:bg-gray-700/40'
                                  }`}
                                >
                                  <span className={`text-base shrink-0 pr-1 ${isActive ? 'text-primary-700 dark:text-primary-300' : 'text-gray-700 dark:text-gray-200'}`}>
                                    {dateStr}
                                  </span>
                                  <MarqueeText active={isActive}>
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
                                  </MarqueeText>
                                  {(isQueued || isParsing || isParsed || isPartialParsed) && (
                                    <span className="ml-auto shrink-0 pl-1">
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
                                      {isPartialParsed && (
                                        <span className="text-xs text-success-600 dark:text-success-400 bg-success-100 dark:bg-success-800/40 px-1.5 py-0.5 rounded">
                                          部分解析
                                        </span>
                                      )}
                                      {isParsed && (
                                        <span className="text-xs text-success-600 dark:text-success-400 bg-success-100 dark:bg-success-800/40 px-1.5 py-0.5 rounded">
                                          已解析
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

      {!expanded && !isNarrow && (
        <div
          className="absolute left-full top-0 bottom-0 w-12 z-10"
          onMouseEnter={() => { if (!justCollapsedRef.current) onExpandedChange(true); }}
        />
      )}
      <button
        onClick={expanded ? handleCollapse : () => onExpandedChange(true)}
        className="absolute left-full top-1/2 -translate-y-1/2 group z-20"
        title={expanded ? "收起课程列表" : "展开课程列表"}
      >
        <svg width="24" height="128" viewBox="0 0 24 128" fill="none">
          <path
            d="M0,0 A102,102 0 0 1 0,128 Z"
            className="fill-primary-50 dark:fill-primary-900 group-hover:fill-primary-100 dark:group-hover:fill-primary-800 transition-colors"
          />
          <path
            d="M0,0 A102,102 0 0 1 0,128"
            className="stroke-primary-200 dark:stroke-primary-700"
            strokeWidth="1" fill="none"
          />
          <path
            d="M0,-6 L6,0 L0,6"
            transform={expanded ? "translate(11,64) scale(-1,1)" : "translate(5,64)"}
            className="stroke-primary-600 dark:stroke-primary-400"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none"
          />
        </svg>
      </button>
    </div>
    </>
  );
}