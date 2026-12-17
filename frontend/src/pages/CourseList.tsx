import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { syncCourses } from '@/api/courses';
import { HomeSkeleton } from '@/components/Loading';
import ErrorBanner from '@/components/ErrorBanner';
import UploadVideoModal from '@/components/UploadVideoModal';
import CourseSidebar from '@/components/CourseSidebar';
import { useAuthStore } from '@/store/auth';
import { useCourseListStore } from '@/store/courseListData';
import { toast } from '@/store/toast';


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

const PERIOD_ROWS = [
  { label: '1-2节', startHour: 8 },
  { label: '3-4节', startHour: 10 },
  { label: '5-6节', startHour: 14 },
  { label: '7-8节', startHour: 16 },
  { label: '9-10节', startHour: 19 },
  { label: '11节', startHour: 21 },
];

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
  classRoom: string;
  hasResult: boolean | undefined;
}

export default function CourseList() {
  const user = useAuthStore((s) => s.user);
  const { courses, allReplays, replayCounts, parsedCounts, loaded, loading, load, refresh } = useCourseListStore();
  const [error] = useState('');
  const [sidebarExpanded, setSidebarExpanded] = useState(true);

  useEffect(() => {
    if (!user) return;
    load();
    const doSync = !sessionStorage.getItem('coursesSynced');
    if (doSync) {
      syncCourses()
        .then(() => {
          sessionStorage.setItem('coursesSynced', '1');
          return refresh();
        })
        .catch(() => toast.error('同步课程失败'));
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

  const recentReplays = useMemo(() => {
    return [...allReplays]
      .sort((a, b) => {
        const ta = a.teach_time_str ?? a.class_begin_time ?? '';
        const tb = b.teach_time_str ?? b.class_begin_time ?? '';
        return tb.localeCompare(ta);
      })
      .slice(0, 5);
  }, [allReplays]);

  if (!user) return <HomeSkeleton animated={false} />;
  if (loading && !loaded) return <HomeSkeleton />;
  if (!loaded) return <HomeSkeleton />;
  if (error) return <ErrorBanner message={error} />;

  const greeting = user?.user_id || '同学';
  const latestReplay = recentReplays[0];
  const subtitle = latestReplay
    ? `上次更新：${latestReplay.course.title}`
    : '开始探索你的课程回放吧';

  const todayWeekday = new Date().getDay();
  const activePeriodRows = PERIOD_ROWS
    .map((row, i) => ({ label: row.label, startHour: row.startHour, originalIdx: i }));
  const displayWeekdays = [1, 2, 3, 4, 5, 6, 0];

  return (
    <div className="flex h-full overflow-hidden">
      <CourseSidebar
        expanded={sidebarExpanded}
        onExpandedChange={setSidebarExpanded}
        showReplays={false}
      />
      <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-6">
        {/* 欢迎横幅 */}
        <div className="relative rounded-2xl overflow-hidden bg-gradient-to-br from-primary-500 via-primary-600 to-primary-700 p-8">
          <div className="absolute inset-0 backdrop-blur-xl bg-white/10 dark:bg-black/10" />
          <svg className="absolute inset-0 w-full h-full opacity-[0.07]" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke="white" strokeWidth="0.5" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#grid)" />
          </svg>
          <div className="absolute -right-8 -top-8 w-40 h-40 rounded-full bg-white/10 blur-2xl" />
          <div className="absolute -left-4 -bottom-4 w-32 h-32 rounded-full bg-white/5 blur-xl" />
          <div className="relative flex items-center justify-between">
            <div className="min-w-0">
              <h2 className="text-3xl font-bold text-white">{greetingByHour()}，{greeting}</h2>
              <p className="text-base text-white/70 mt-1">{todayStr()}</p>
              <p className="text-base text-white/80 mt-2 truncate">{subtitle}</p>
              <div className="flex items-center gap-4 mt-4 text-white/90">
                <span className="flex items-center gap-2 text-base">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                  </svg>
                  {courses.length} 门课程
                </span>
                <span className="text-white/30">|</span>
                <span className="flex items-center gap-2 text-base">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="M10 9l5 3-5 3z" />
                  </svg>
                  {totalReplays} 节回放
                </span>
                {totalParsed > 0 && (
                  <>
                    <span className="text-white/30">|</span>
                    <span className="flex items-center gap-2 text-base">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      {totalParsed} 节已解析
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-3 shrink-0">
              {latestReplay && (
                <Link
                  to={`/courses/${latestReplay.key}`}
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-white/20 hover:bg-white/30 backdrop-blur-sm text-white text-base font-medium transition-all hover:scale-105"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                   <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                  继续学习
                </Link>
              )}
              <UploadVideoModal />
            </div>
          </div>
        </div>

        {/* 课程表 */}
        {!loaded ? (
          <div>
            <h3 className="text-lg font-semibold mb-3">课程表</h3>
            <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-hidden">
              <div className="grid" style={{ gridTemplateColumns: `80px repeat(${displayWeekdays.length}, 1fr)` }}>
                <div className="p-2 text-base text-gray-400 dark:text-gray-500 border-b border-gray-200 dark:border-gray-700" />
                {displayWeekdays.map((wd) => (
                  <div key={wd} className="p-2 text-center text-base font-medium border-b border-l border-gray-200 dark:border-gray-700 text-gray-400 dark:text-gray-500">
                    {WEEKDAYS[wd]}
                  </div>
                ))}
                {PERIOD_ROWS.map((row, i) => (
                  <div key={row.label} className="contents">
                    {i > 0 && (i === 2 || i === 4) && (
                      <div className="h-5 border-b border-gray-200 dark:border-gray-600 col-span-full" />
                    )}
                    <div className="p-2 text-base text-gray-300 dark:text-gray-600 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center font-medium">
                      {row.label}
                    </div>
                    {displayWeekdays.map((wd) => (
                      <div key={wd} className="border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 h-[72px] animate-pulse bg-gray-50 dark:bg-gray-700/30" />
                    ))}
                  </div>
                ))}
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
              <span className="text-xs text-gray-400 dark:text-gray-500">{scheduleCells.length} 个课位</span>
            </div>
            <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-hidden">
              <div className="grid" style={{ gridTemplateColumns: `80px repeat(${displayWeekdays.length}, 1fr)` }}>
                <div className="p-2 text-base text-gray-400 dark:text-gray-500 border-b border-gray-200 dark:border-gray-700" />
                {displayWeekdays.map((wd) => (
                  <div
                    key={wd}
                    className={`p-2 text-center text-base font-medium border-b border-l border-gray-200 dark:border-gray-700 ${
                      wd === todayWeekday
                        ? 'text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/20'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {WEEKDAYS[wd]}
                  </div>
                ))}
                {activePeriodRows.map((row, mapIdx) => (
                  <div key={row.label} className="contents">
                    {mapIdx > 0 && (row.originalIdx === 2 || row.originalIdx === 4) && (
                      <div className="h-5 border-b border-gray-200 dark:border-gray-600 col-span-full" />
                    )}
                    <div className="p-2 text-base text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center font-medium">
                      {row.label}
                    </div>
                    {displayWeekdays.map((wd) => {
                      const cell = scheduleCells.find((c) => c.weekday === wd && c.period === row.originalIdx);
                      if (!cell) {
                        return (
                          <div
                            key={wd}
                            className="border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 h-[80px]"
                          />
                        );
                      }
                      return (
                        <Link
                          key={wd}
                          to={`/courses/${cell.key}`}
                          className="group relative border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 p-2 h-[80px] flex flex-col gap-1 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors overflow-hidden"
                        >
                          <div className="text-base font-medium text-gray-800 dark:text-gray-100 line-clamp-2">
                            {cell.title}
                          </div>
                          <div className="text-sm text-gray-400 dark:text-gray-500">
                            {cell.classRoom}
                          </div>
                          {cell.hasResult && (
                            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-success-500" title="已解析" />
                          )}
                        </Link>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}


      </div>
    </div>
  );
}
