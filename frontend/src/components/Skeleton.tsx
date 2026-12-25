// 统一骨架屏组件。用于列表/区块加载态。
export function Skeleton({ className }: { className?: string }) {
  return <div className={`animate-pulse bg-gray-200 dark:bg-gray-700 rounded ${className ?? ''}`} />;
}

// 列表页骨架屏（3 个灰色块）。
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="border border-gray-200 dark:border-gray-700 rounded-lg p-4">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/3 mt-2" />
        </div>
      ))}
    </div>
  );
}

// 网格骨架屏。
export function GridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
}


const PERIOD_ROWS = ['第1节', '第2节', '第3节', '第4节', '第5节', '第6节'];
const DISPLAY_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const SCHEDULE_MIN_WIDTH = 720;
const VISIBLE_COLS_WIDTH = 528;
const BANNER_MIN_WIDTH = 358;

// 主页骨架屏。匹配主页实际布局：左侧课程侧栏 + 右侧欢迎横幅 + 课程表。
export function HomeSkeleton({ animated = true, isNarrow = false }: { animated?: boolean; isNarrow?: boolean }) {
  const pulse = animated ? 'animate-pulse' : '';
  const ww = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const scheduleZoom = Math.max(0.5, Math.min(1, (ww - 50) / VISIBLE_COLS_WIDTH));
  const titleColWidth = ww >= 1280 ? 64 : 48;

  // 横幅断点计算（匹配 CourseList 实际逻辑）
  const sidebarMargin = isNarrow ? 0 : 336;
  const bannerAvailableWidth = ww - sidebarMargin - 48;
  const bannerZoom = Math.max(0.5, Math.min(1, bannerAvailableWidth / BANNER_MIN_WIDTH));
  const bannerLayoutVertical = bannerAvailableWidth < 600;
  const statsCarousel = bannerAvailableWidth < 450;

  return (
    <div className="flex h-full overflow-hidden">
      {!isNarrow && (

        <div className="w-80 shrink-0 border-r border-gray-200 dark:border-gray-700/50 bg-gray-50/80 dark:bg-gray-800/50 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-5 w-5`} />
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-5 w-20`} />
          </div>
          <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded-lg h-10 w-full`} />
          <div className="flex gap-1">
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-7 w-20`} />
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-7 w-16`} />
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-7 w-16`} />
          </div>
          <div className="space-y-1 mt-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="px-3 py-3 rounded-xl">
                <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-5 w-full`} />
                <div className="flex items-center gap-2 mt-1.5">
                  <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-4 w-16`} />
                  <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-3 w-20`} />
                  <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-3 w-8 ml-auto`} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 右侧内容骨架 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-6 overlay-scroll">
        {/* 欢迎横幅骨架 — 匹配实际横幅断点：zoom 缩放、垂直/水平布局、统计轮播 */}
        <div style={{ zoom: bannerZoom }} className={`rounded-2xl overflow-hidden bg-gray-200 dark:bg-gray-700 p-8 ${pulse}`}>
          <div className={`relative flex ${bannerLayoutVertical ? 'flex-col gap-4' : 'items-center justify-between'}`}>
            <div className="min-w-0 space-y-3">
              <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-8 w-64`} />
              <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-40`} />
              <div className="flex items-center gap-4">
                {statsCarousel ? (
                  <>
                    <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-20`} />
                    <div className="w-px h-4 bg-gray-300 dark:bg-gray-600" />
                    <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-20`} />
                  </>
                ) : (
                  <>
                    <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-20`} />
                    <div className="w-px h-4 bg-gray-300 dark:bg-gray-600" />
                    <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-20`} />
                    <div className="w-px h-4 bg-gray-300 dark:bg-gray-600" />
                    <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-20`} />
                  </>
                )}
              </div>
              <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded h-5 w-56`} />
            </div>
            <div className={`flex gap-3 ${bannerLayoutVertical ? 'flex-row w-full justify-center' : 'flex-col shrink-0 max-w-[16rem]'}`}>
              <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded-xl h-12 w-32`} />
              <div className={`${pulse} bg-gray-300 dark:bg-gray-600 rounded-xl h-12 w-32`} />
            </div>
          </div>
        </div>

        {/* 课程表骨架 */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-6 w-20`} />
            <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-4 w-16`} />
          </div>
          <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-x-auto overflow-y-hidden overlay-scroll">
            <div style={{ zoom: scheduleZoom }}>
            <div className="grid" style={{ gridTemplateColumns: `${titleColWidth}px repeat(${DISPLAY_WEEKDAYS.length}, 1fr)`, minWidth: SCHEDULE_MIN_WIDTH }}>
                <div className="p-2 border-b border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700 sticky left-0 z-10" />
                {DISPLAY_WEEKDAYS.map((wd) => (
                  <div key={wd} className="p-2 text-center border-b border-l border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700">
                    <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-5 w-8 mx-auto`} />
                  </div>
                ))}
                {PERIOD_ROWS.map((label, i) => (
                  <div key={label} className="contents">
                    {i > 0 && (i === 2 || i === 4) && (
                      <div className="h-5 border-b border-gray-200 dark:border-gray-600 col-span-full bg-gray-50 dark:bg-gray-750" />
                    )}
                    <div className="p-2 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center bg-gray-50 dark:bg-gray-750 sticky left-0 z-10">
                      <div className={`${pulse} bg-gray-200 dark:bg-gray-700 rounded h-5 w-14`} />
                    </div>
                    {DISPLAY_WEEKDAYS.map((wd) => (
                      <div key={wd} className={`border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 h-[96px] ${pulse} bg-gray-50 dark:bg-gray-700/30`} />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// 视频加载占位。用于播放器区域加载态。
export function PlayerSkeleton() {
  return (
    <div className="absolute inset-0 p-4 flex flex-col gap-3 bg-gray-100 dark:bg-gray-800">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="flex-1 w-full" />
      <div className="flex items-center gap-2">
        <Skeleton className="h-6 w-6 rounded" />
        <Skeleton className="h-3 flex-1" />
        <Skeleton className="h-3 w-12" />
      </div>
    </div>
  );
}
