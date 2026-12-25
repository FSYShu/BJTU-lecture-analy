import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { syncCourses } from '@/api/courses';
import { HomeSkeleton } from '@/components/Skeleton';
import { ErrorBanner } from '@/components/StatusViews';
import UploadVideoModal from '@/components/Modal/UploadVideoModal';
import Sidebar from '@/components/Course/Sidebar';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';



import { useAuthStore } from '@/store/auth';
import { useCourseListStore } from '@/store/courseListData';
import { useCourseCacheStore, loadCurrentSec } from '@/store/courseCache';
import { useNowPlayingStore } from '@/store/nowPlaying';
import { useCourseUIStore } from '@/store/courseUI';



function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function greetingByHour(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}


const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_SHORT = ['日', '一', '二', '三', '四', '五', '六'];

const PERIOD_ROWS = [
  { label: '第1节', short: '1', startHour: 8 },
  { label: '第2节', short: '2', startHour: 10 },
  { label: '第3节', short: '3', startHour: 14 },
  { label: '第4节', short: '4', startHour: 16 },
  { label: '第5节', short: '5', startHour: 19 },
  { label: '第6节', short: '6', startHour: 21 },
];

// 课程表 grid 最小宽度：保证7列+标题列可读，超出时横向滚动
const SCHEDULE_MIN_WIDTH = 720;
// 标题列宽度：xl 以上 64px（显示"第1节"），以下 48px（显示"1"）
const TITLE_COL_WIDE = 64;
const TITLE_COL_NARROW = 48;

// 缩放时可见宽度：标题列 + 5个星期列 ≈ 528
// 缩放目标：让这6列刚好填满容器，其余2列通过滚动查看
const VISIBLE_COLS_WIDTH = 528;
// 横幅内容不被挤压的最小宽度，低于此值时无极缩放
const BANNER_MIN_WIDTH = 358;


function replaySortKey(r: { teach_time_str?: string | null; class_begin_time?: string | null; course_between?: string | null }): string {
  // 日期部分：从 teach_time_str 提取数字，如 "20261223"
  const dateDigits = (r.teach_time_str ?? '').replace(/\D/g, '');
  // 时间部分：优先用 class_begin_time，其次从 course_between 提取开始时间
  let timeDigits = '';
  if (r.class_begin_time) {
    timeDigits = r.class_begin_time.replace(/\D/g, '').slice(0, 4);
  } else if (r.course_between) {
    const m = r.course_between.match(/(\d{2}):(\d{2})/);
    if (m) timeDigits = m[1] + m[2];
  }
  return dateDigits.padEnd(8, '0') + timeDigits.padEnd(4, '0');
}

function parseWeekday(teachTimeStr?: string | null): number | null {
  if (!teachTimeStr) return null;
  const digits = teachTimeStr.replace(/\D/g, '');
  if (digits.length < 8) return null;
  const y = parseInt(digits.slice(0, 4));
  const m = parseInt(digits.slice(4, 6)) - 1;
  const d = parseInt(digits.slice(6, 8));
  const date = new Date(y, m, d);
  return date.getDay();
}

function parsePeriod(classBeginTime?: string | null, courseBetween?: string | null): number | null {
  let hour: number | null = null;
  if (classBeginTime) {
    const m = classBeginTime.match(/(\d{2}):(\d{2})/);
    if (m) hour = parseInt(m[1]);
  }
  if (hour === null && courseBetween) {
    const m = courseBetween.match(/(\d{2}):(\d{2})-\d{2}:\d{2}/);
    if (m) hour = parseInt(m[1]);
  }
  if (hour === null) return null;
  for (let i = 0; i < PERIOD_ROWS.length; i++) {
    if (hour >= PERIOD_ROWS[i].startHour && hour < (PERIOD_ROWS[i + 1]?.startHour ?? 24)) {
      return i;
    }
  }
  return null;
}

interface ScheduleCell {
  weekday: number;
  period: number;
  key: string;
  title: string;
  teacherName: string;
  classRoom: string;
  hasResult: boolean | undefined;
}

export default function Home() {
  const user = useAuthStore((s) => s.user);
  const { courses, allReplays, replayCounts, parsedCounts, loaded, loading, load, refresh } = useCourseListStore();
  const nowPlaying = useNowPlayingStore();
  const [error] = useState('');
  const isNarrow = useIsNarrowScreen();

  const [windowWidth, setWindowWidth] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1024);

  useEffect(() => {
    const handler = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', handler);
    return () => window.removeEventListener('resize', handler);
  }, []);

  const { sidebarExpanded: globalSidebarExpanded, setSidebarExpanded } = useCourseUIStore();
  const sidebarExpanded = globalSidebarExpanded ?? !isNarrow;
  const sidebarMargin = isNarrow ? 0 : (sidebarExpanded ? 336 : 0);
  const scheduleAvailableWidth = windowWidth - sidebarMargin - 48;
  const scheduleZoom = Math.max(0.5, Math.min(1, scheduleAvailableWidth / VISIBLE_COLS_WIDTH));
  const titleColWidth = windowWidth >= 1280 ? TITLE_COL_WIDE : TITLE_COL_NARROW;
  const contentMinWidth = SCHEDULE_MIN_WIDTH - titleColWidth;
  const bannerAvailableWidth = windowWidth - sidebarMargin - 48;
  const bannerZoom = Math.max(0.5, Math.min(1, bannerAvailableWidth / BANNER_MIN_WIDTH));
  const bannerLayoutVertical = bannerAvailableWidth < 600;
  const [statsIndex, setStatsIndex] = useState(0);
  const statsCarousel = bannerAvailableWidth < 450;

  const syncLockRef = useRef(false);
  const scheduleGridRef = useRef<HTMLDivElement>(null);
  const scheduleScrollRef = useRef<HTMLDivElement>(null);
  const [cellH, setCellH] = useState(80);

  useEffect(() => {

    if (!user) return;
    const doSync = !sessionStorage.getItem('coursesSynced');
    if (doSync && !syncLockRef.current) {
      syncLockRef.current = true;
      // 先同步课程（批量获取+存DB），完成后再 refresh 读 DB
      syncCourses()
        .then(() => {
          sessionStorage.setItem('coursesSynced', '1');
          return refresh();
        })
        .catch(() => {
          // 同步失败时仍尝试从 DB 加载已有数据

          load();
        })
        .finally(() => {
          syncLockRef.current = false;
        });
    } else {
      // 已同步过：refresh 确保回放列表最新最全
      refresh();
    }
  }, [load, refresh, user]);

  const totalReplays = useMemo(
    () => Object.values(replayCounts).reduce((sum, n) => sum + n, 0),
    [replayCounts],
  );

  const totalParsed = useMemo(
    () => Object.values(parsedCounts).reduce((sum, n) => sum + n, 0),
    [parsedCounts],
  );

  // 统计行轮播：课程数始终显示，回放和已解析交替
  useEffect(() => {
    if (!statsCarousel) { setStatsIndex(0); return; }
    setStatsIndex(0);
    const hasReplays = Object.keys(replayCounts).length > 0;
    const hasParsed = totalParsed > 0;
    if (!hasReplays || !hasParsed) return;
    const timer = setInterval(() => {
      setStatsIndex((i) => (i === 0 ? 1 : 0));
    }, 3000);
    return () => clearInterval(timer);
  }, [statsCarousel, replayCounts, totalParsed]);

  const scheduleCells = useMemo<ScheduleCell[]>(() => {
    const cells: ScheduleCell[] = [];
    for (const r of allReplays) {
      const weekday = parseWeekday(r.teach_time_str);
      const period = parsePeriod(r.class_begin_time, r.course_between);
      if (weekday !== null && period !== null) {
        cells.push({
          weekday, period,
          key: r.key,
          title: r.course.title,
          teacherName: r.course.teacher_name || '',
          classRoom: r.class_room || '',
          hasResult: r.has_result,
        });
      }
    }
    const seen = new Map<string, ScheduleCell>();
    for (const cell of cells) {
      const k = `${cell.weekday}-${cell.period}`;
      const existing = seen.get(k);
      if (!existing) seen.set(k, cell);
    }
    return Array.from(seen.values()).sort((a, b) => a.period - b.period || a.weekday - b.weekday);
  }, [allReplays]);

  const todayWeekday = new Date().getDay();

  // 窄屏横向滚动时，将当前日期列居中（仅周三/周四/周五需要，因为它们在 displayWeekdays 中间位置）
  useEffect(() => {
    if (!loaded || scheduleCells.length === 0) return;
    const scrollEl = scheduleScrollRef.current;
    if (!scrollEl) return;
    // 只有产生横向滚动时才需要居中
    if (scrollEl.scrollWidth <= scrollEl.clientWidth) return;
    // 只有周三(3)/周四(4)/周五(5)需要居中，其他日期在首尾默认可见
    if (![3, 4, 5].includes(todayWeekday)) return;

    const colCount = displayWeekdays.length;
    const colWidth = scrollEl.scrollWidth / colCount;
    const colIdx = displayWeekdays.indexOf(todayWeekday);
    const colCenter = colIdx * colWidth + colWidth / 2;
    scrollEl.scrollLeft = colCenter - scrollEl.clientWidth / 2;
  }, [loaded, scheduleCells, todayWeekday]);

  useLayoutEffect(() => {
    const grid = scheduleGridRef.current;

    if (!grid || !loaded || scheduleCells.length === 0) return;

    const measure = () => {
      const cells = grid.querySelectorAll<HTMLElement>('[data-schedule-cell]');
      if (cells.length === 0) return;
      let maxH = 80;
      cells.forEach((cell) => {
        const prevH = cell.style.height;
        const prevA = cell.style.alignSelf;
        cell.style.height = 'auto';
        cell.style.alignSelf = 'start';
        const h = cell.offsetHeight;
        cell.style.height = prevH;
        cell.style.alignSelf = prevA;
        if (h > maxH) maxH = h;
      });
      setCellH((cur) => (cur !== maxH ? maxH : cur));

    };

    measure();

    const ro = new ResizeObserver(() => measure());
    ro.observe(grid);
    return () => ro.disconnect();
  }, [scheduleCells, loaded]);

  const recentReplays = useMemo(() => {
    return [...allReplays]
      .filter((r) => r.course.source !== 'upload')
      .sort((a, b) => replaySortKey(b).localeCompare(replaySortKey(a)))
      .slice(0, 5);
  }, [allReplays]);

  // 从课程详情缓存中读取最近访问的课程（按 fetchedAt 降序）
  const recentCourseCache = useMemo(() => {
    const cache = useCourseCacheStore.getState().cache;
    return Object.entries(cache)
      .filter(([, v]) => v.course && v.replays.length > 0)
      .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
      .slice(0, 3)
      .map(([key, v]) => ({
        key,
        title: v.course!.title,
        replayId: v.selectedReplayId,
        replayTitle: v.replays.find((r) => r.id === v.selectedReplayId)?.teach_time_str ?? '',
        currentSec: loadCurrentSec(key),
      }));
  }, [useCourseCacheStore.getState().cache]);

  if (!user) return <HomeSkeleton animated={false} isNarrow={isNarrow} />;
  if (loading && !loaded) return <HomeSkeleton isNarrow={isNarrow} />;
  if (!loaded) return <HomeSkeleton isNarrow={isNarrow} />;
  if (error) return <ErrorBanner message={error} />;

  const greeting = user?.user_id || '同学';
  const latestReplay = recentReplays[0];
  const subtitle = recentCourseCache.length > 0
    ? `上次在看：${recentCourseCache[0].title}${recentCourseCache[0].replayTitle ? ` - ${recentCourseCache[0].replayTitle}` : ''}`
    : latestReplay
      ? `上次更新：${latestReplay.course.title}`
      : '开始探索你的课程回放吧';


  const activePeriodRows = PERIOD_ROWS
    .map((row, i) => ({ label: row.label, short: row.short, startHour: row.startHour, originalIdx: i }));
  const displayWeekdays = [1, 2, 3, 4, 5, 6, 0];

  return (
    <div className="relative h-full overflow-hidden">
      <Sidebar
        expanded={sidebarExpanded}
        onExpandedChange={setSidebarExpanded}
        showReplays={false}
      />
      <div className="overlay-scroll h-full overflow-y-auto p-6 space-y-6 transition-transform duration-300" style={{ transform: isNarrow ? 'translateX(0)' : (sidebarExpanded ? 'translateX(21rem)' : 'translateX(0)'), width: isNarrow ? '100%' : (sidebarExpanded ? 'calc(100% - 21rem)' : '100%') }}>
        {/* 欢迎横幅 */}
        <div style={{ zoom: bannerZoom }} className="relative rounded-2xl overflow-hidden bg-gradient-to-br from-primary-500 via-primary-600 to-primary-700 p-8">

          <svg className="absolute inset-0 w-full h-full opacity-[0.07]" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke="white" strokeWidth="0.5" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#grid)" />
          </svg>

          <div className={`relative flex ${bannerLayoutVertical ? 'flex-col gap-4' : 'items-center justify-between'}`}>
            <div className="min-w-0">
              <h2 className="text-3xl font-bold text-white">{greetingByHour()}，{greeting}</h2>
              <p className="text-base text-white/70 mt-1">{todayStr()}</p>
              <div className="flex flex-wrap items-center mt-2 text-white/90 gap-4">
                {statsCarousel ? (
                  <>
                    <span className="flex items-center gap-2 text-base shrink-0">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                      </svg>
                      {courses.length} 门课程
                    </span>
                    {Object.keys(replayCounts).length > 0 && totalParsed > 0 && (
                      <>
                        <span className="text-white/30 shrink-0">|</span>
                        <span key={statsIndex} style={{ animation: 'statsFadeIn 0.4s ease-out' }} className="flex items-center gap-2 text-base shrink-0">
                          {statsIndex === 0 && (
                            <>
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="2" y="4" width="20" height="16" rx="2" />
                                <path d="M10 9l5 3-5 3z" />
                              </svg>
                              {totalReplays} 节回放
                            </>
                          )}
                          {statsIndex === 1 && (
                            <>
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                              {totalParsed} 节已解析
                            </>
                          )}
                        </span>
                      </>
                    )}
                    {Object.keys(replayCounts).length > 0 && totalParsed === 0 && (
                      <>
                        <span className="text-white/30 shrink-0">|</span>
                        <span className="flex items-center gap-2 text-base shrink-0">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="4" width="20" height="16" rx="2" />
                            <path d="M10 9l5 3-5 3z" />
                          </svg>
                          {totalReplays} 节回放
                        </span>
                      </>
                    )}
                    {Object.keys(replayCounts).length === 0 && totalParsed > 0 && (
                      <>
                        <span className="text-white/30 shrink-0">|</span>
                        <span className="flex items-center gap-2 text-base shrink-0">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                          {totalParsed} 节已解析
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <span className="flex items-center gap-2 text-base shrink-0">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                      </svg>
                      {courses.length} 门课程
                    </span>
                    {Object.keys(replayCounts).length > 0 && (
                      <>
                        <span className="text-white/30 shrink-0">|</span>
                        <span className="flex items-center gap-2 text-base shrink-0">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="4" width="20" height="16" rx="2" />
                            <path d="M10 9l5 3-5 3z" />
                          </svg>
                          {totalReplays} 节回放
                        </span>
                      </>
                    )}
                    {totalParsed > 0 && (
                      <>
                        <span className="text-white/30 shrink-0">|</span>
                        <span className="flex items-center gap-2 text-base shrink-0">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                          {totalParsed} 节已解析
                        </span>
                      </>
                    )}
                  </>
                )}
              </div>
              <p className="text-base text-white/80 mt-2 truncate">{subtitle}</p>
            </div>
            <div className={`flex gap-8 ${bannerLayoutVertical ? 'flex-row w-full justify-center' : 'flex-col shrink-0 max-w-[16rem]'}`}>
              <UploadVideoModal />
              {nowPlaying.courseKey ? (
                <Link
                  to={`/courses/${nowPlaying.courseKey}${nowPlaying.replayId ? `?replay=${nowPlaying.replayId}` : ''}`}
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-white/20 hover:bg-white/30 backdrop-blur-sm text-white text-base font-medium transition-all hover:scale-105"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                  继续学习
                </Link>
              ) : recentCourseCache.length > 0 ? (
                <Link
                  to={`/courses/${recentCourseCache[0].key}${recentCourseCache[0].replayId ? `?replay=${recentCourseCache[0].replayId}` : ''}`}
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-white/20 hover:bg-white/30 backdrop-blur-sm text-white text-base font-medium transition-all hover:scale-105"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                  继续学习
                </Link>
              ) : latestReplay ? (
                <Link
                  to={`/courses/${latestReplay.key}`}
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-white/20 hover:bg-white/30 backdrop-blur-sm text-white text-base font-medium transition-all hover:scale-105"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                   <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                  开始学习
                </Link>
              ) : null}
            </div>
          </div>
        </div>

        {/* 课程表 */}
        {!loaded ? (
          <div>
            <h3 className="text-lg font-semibold mb-3">课程表</h3>
            <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-hidden">
              <div style={{ zoom: scheduleZoom }}>
                <div className="flex">
                  <div className="shrink-0 border-r border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-725" style={{ width: titleColWidth }}>
                    <div className="p-2 text-base border-b border-gray-200 dark:border-gray-700 min-h-[2.5rem]" />
                    {PERIOD_ROWS.map((row, i) => (
                      <div key={row.label}>
                        {i > 0 && (i === 2 || i === 4) && (
                          <div className="h-5 border-b border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-775" />
                        )}
                        <div className="p-2 text-base text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center font-bold bg-gray-50 dark:bg-gray-775">
                          <span className="hidden xl:inline">{row.label}</span>
                          <span className="xl:hidden">{row.short}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="flex-1 overflow-x-auto overlay-scroll">
                    <div className="grid" style={{ gridTemplateColumns: `repeat(${displayWeekdays.length}, 1fr)`, minWidth: contentMinWidth }}>
                      {displayWeekdays.map((wd) => (
                        <div key={wd} className="p-2 text-center text-base font-bold border-b border-l border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700">
                          <span className="hidden lg:inline">{WEEKDAYS[wd]}</span>
                          <span className="lg:hidden">{WEEKDAYS_SHORT[wd]}</span>
                        </div>
                      ))}
                      {PERIOD_ROWS.flatMap((row, i) => {
                        const items: React.ReactNode[] = [];
                        if (i > 0 && (i === 2 || i === 4)) {
                          items.push(
                            ...displayWeekdays.map((wd) => (
                              <div key={`${row.label}-spacer-${wd}`} className="h-5 border-b border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-775" />
                            ))
                          );
                        }
                        for (const wd of displayWeekdays) {
                          items.push(
                            <div key={`${row.label}-${wd}`} className="border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 h-[96px] animate-pulse bg-gray-50 dark:bg-gray-700/30" />
                          );
                        }
                        return items;
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : scheduleCells.length > 0 ? (
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-500">
                  <rect x="3" y="4" width="18" height="18" rx="2" />
                  <path d="M16 2v4M8 2v4M3 10h18" />
                </svg>
                <h3 className="text-lg font-semibold">课程表</h3>
              </div>
              <span className="text-sm text-gray-400 dark:text-gray-500">今日 {scheduleCells.filter((c) => c.weekday === todayWeekday).length} 节课</span>
            </div>
            <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-hidden">
              <div style={{ zoom: scheduleZoom }}>
                <div className="flex">
                  <div className="shrink-0 border-r border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-725" style={{ width: titleColWidth }}>
                    <div className="p-2 text-base border-b border-gray-200 dark:border-gray-700 min-h-[2.5rem]" />
                    {activePeriodRows.map((row, mapIdx) => (
                      <div key={row.label}>
                        {mapIdx > 0 && (row.originalIdx === 2 || row.originalIdx === 4) && (
                          <div className="h-5 border-b border-gray-100 dark:border-gray-700/50 bg-gray-50 dark:bg-gray-775" />
                        )}
                        <div className="p-2 text-base text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center font-bold bg-gray-50 dark:bg-gray-775" style={{ height: cellH }}>
                          <span className="hidden xl:inline">{row.label}</span>
                          <span className="xl:hidden">{row.short}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div ref={scheduleScrollRef} className="flex-1 overflow-x-auto overlay-scroll overlay-scroll-rounded-xl">
                    <div ref={scheduleGridRef} className="grid" style={{ gridTemplateColumns: `repeat(${displayWeekdays.length}, 1fr)`, minWidth: contentMinWidth }}>
                      {displayWeekdays.map((wd) => (
                        <div
                          key={wd}
                          className={`p-2 text-center text-base font-bold border-b border-l border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-725 ${
                            wd === todayWeekday
                              ? 'text-primary-700 dark:text-primary-300 bg-primary-200 dark:bg-primary-600/40'
                              : 'text-gray-700 dark:text-gray-200'
                          }`}
                        >
                          <span className="hidden lg:inline">{WEEKDAYS[wd]}</span>
                          <span className="lg:hidden">{WEEKDAYS_SHORT[wd]}</span>
                        </div>
                      ))}
                      {activePeriodRows.flatMap((row, mapIdx) => {
                        const items: React.ReactNode[] = [];
                        if (mapIdx > 0 && (row.originalIdx === 2 || row.originalIdx === 4)) {
                          items.push(
                            ...displayWeekdays.map((wd) => (
                              <div key={`${row.label}-spacer-${wd}`} className={`h-5 border-b border-gray-100 dark:border-gray-700/50 ${
                                wd === todayWeekday ? 'bg-primary-100/50 dark:bg-primary-800/30' : 'bg-gray-50 dark:bg-gray-775'
                              }`} />
                            ))
                          );
                        }
                        for (const wd of displayWeekdays) {
                          const cell = scheduleCells.find((c) => c.weekday === wd && c.period === row.originalIdx);
                          if (!cell) {
                            items.push(
                              <div
                                key={`${row.label}-${wd}`}
                                data-schedule-cell
                                className={`border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 ${
                                  wd === todayWeekday ? 'bg-primary-50 dark:bg-primary-900/20' : ''
                                }`}
                                style={{ height: cellH }}
                              />
                            );
                          } else {
                            items.push(
                              <Link
                                key={`${row.label}-${wd}`}
                                to={`/courses/${cell.key}`}
                                data-schedule-cell
                                className={`group relative border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 p-2 flex flex-col gap-1 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors overflow-hidden ${
                                  wd === todayWeekday ? 'bg-primary-50 dark:bg-primary-900/20' : ''
                                }`}
                                style={{ height: cellH }}
                              >
                                <div className="text-base font-medium text-gray-800 dark:text-gray-100">
                                  {cell.title}
                                </div>
                                {cell.teacherName && (
                                  <div className="text-xs text-gray-500 dark:text-gray-400">
                                    {cell.teacherName}
                                  </div>
                                )}
                                <div className="text-sm text-gray-400 dark:text-gray-500">
                                  {cell.classRoom}
                                </div>
                                {cell.hasResult && (
                                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-success-500" title="已解析" />
                                )}
                              </Link>
                            );
                          }
                        }
                        return items;
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}


      </div>
    </div>
  );
}
