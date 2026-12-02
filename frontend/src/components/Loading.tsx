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


const PERIOD_ROWS = ['1-2节', '3-4节', '5-6节', '7-8节', '9-10节', '11节'];
const DISPLAY_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

// 主页骨架屏。匹配主页实际布局：左侧课程侧栏 + 右侧欢迎横幅 + 课程表。
export function HomeSkeleton() {
  return (
    <div className="flex h-full overflow-hidden">
      {/* 左侧课程侧栏骨架 */}
      <div className="w-80 shrink-0 border-r border-gray-200 dark:border-gray-700/50 bg-gray-50/80 dark:bg-gray-800/50 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-5 rounded" />
          <Skeleton className="h-5 w-20" />
        </div>
        <Skeleton className="h-10 w-full rounded-lg" />
        <div className="flex gap-1">
          <Skeleton className="h-7 w-20 rounded" />
          <Skeleton className="h-7 w-16 rounded" />
          <Skeleton className="h-7 w-16 rounded" />
        </div>
        <div className="space-y-1 mt-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="px-3 py-3 rounded-xl">
              <Skeleton className="h-5 w-full" />
              <div className="flex items-center gap-2 mt-1.5">
                <Skeleton className="h-4 w-16 rounded" />
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-3 w-8 ml-auto" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 右侧内容骨架 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-6">
        {/* 欢迎横幅骨架 */}
        <div className="rounded-2xl overflow-hidden bg-gray-200 dark:bg-gray-700 p-8 h-[160px] animate-pulse">
          <div className="flex items-center justify-between h-full">
            <div className="space-y-3">
              <Skeleton className="h-8 w-64 bg-gray-300 dark:bg-gray-600" />
              <Skeleton className="h-5 w-40 bg-gray-300 dark:bg-gray-600" />
              <Skeleton className="h-5 w-56 bg-gray-300 dark:bg-gray-600" />
              <div className="flex gap-4 mt-4">
                <Skeleton className="h-5 w-24 bg-gray-300 dark:bg-gray-600" />
                <Skeleton className="h-5 w-24 bg-gray-300 dark:bg-gray-600" />
              </div>
            </div>
            <div className="flex flex-col gap-3">
              <Skeleton className="h-12 w-32 rounded-xl bg-gray-300 dark:bg-gray-600" />
              <Skeleton className="h-12 w-32 rounded-xl bg-gray-300 dark:bg-gray-600" />
            </div>
          </div>
        </div>

        {/* 课程表骨架 */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-4 w-16" />
          </div>
          <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25 dark:bg-gray-800 overflow-hidden">
            <div className="grid" style={{ gridTemplateColumns: `80px repeat(${DISPLAY_WEEKDAYS.length}, 1fr)` }}>
              <div className="p-2 border-b border-gray-200 dark:border-gray-700" />
              {DISPLAY_WEEKDAYS.map((wd) => (
                <div key={wd} className="p-2 text-center border-b border-l border-gray-200 dark:border-gray-700">
                  <Skeleton className="h-5 w-8 mx-auto" />
                </div>
              ))}
              {PERIOD_ROWS.map((label, i) => (
                <div key={label} className="contents">
                  {i > 0 && (i === 2 || i === 4) && (
                    <div className="h-5 border-b border-gray-200 dark:border-gray-600 col-span-full" />
                  )}
                  <div className="p-2 border-b border-gray-100 dark:border-gray-700/50 flex items-center justify-center">
                    <Skeleton className="h-5 w-14" />
                  </div>
                  {DISPLAY_WEEKDAYS.map((wd) => (
                    <div key={wd} className="border-b border-gray-100 dark:border-gray-700/50 border-l border-gray-100 dark:border-gray-700/50 h-[80px] animate-pulse bg-gray-50 dark:bg-gray-700/30" />
                  ))}
                </div>
              ))}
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
