import { useEffect, useRef } from 'react';
import { getTask, streamTask } from '@/api/tasks';
import type { Task } from '@/types';

const TERMINAL_STATUSES = new Set(['succeeded', 'failed']);

/** 轮询兜底：起步 2s，进度停滞时逐次拉长到 10s，有推进立刻回到 2s。 */
const POLL_START_MS = 2000;
const POLL_MAX_MS = 10000;
const STALL_TICKS = 3;

export interface TaskWatcherOptions {
  /** 每次拿到新状态（含终态）。 */
  onTask?: (task: Task) => void;
  /** 任务进入终态，订阅随之结束。 */
  onTerminal?: (task: Task) => void;
}

/**
 * 订阅解析任务状态：优先 SSE，失败时退回自适应轮询（docs/11 优化 4）。
 *
 * SSE 一条连接替代原本每 2s 一次的 GET（10-20 分钟任务约 300-600 次请求）；
 * 若浏览器 / 反向代理不支持流式响应，则退化为自适应间隔轮询，
 * 至少不会在任务停滞时还保持高频空轮询。
 */
export function useTaskWatcher(taskId: number | null, options: TaskWatcherOptions = {}) {
  const handlers = useRef(options);
  useEffect(() => {
    handlers.current = options;
  });

  useEffect(() => {
    if (!taskId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller = new AbortController();
    let streamEnded = false;

    const emit = (task: Task): boolean => {
      if (cancelled) return true;
      handlers.current.onTask?.(task);
      if (TERMINAL_STATUSES.has(task.status)) {
        // 主任务终态，但课件子任务可能仍在后台运行
        const sub = task.sub_progress || {};
        const hasActiveSub = Object.values(sub).some(
          (v) => v.status === 'courseware_running',
        );
        if (!hasActiveSub) {
          handlers.current.onTerminal?.(task);
          return true;
        }
      }
      return false;
    };

    const startPolling = () => {
      let interval = POLL_START_MS;
      let lastProgress = -1;
      let stalledTicks = 0;

      const tick = async () => {
        if (cancelled) return;
        try {
          const task = await getTask(taskId);
          if (emit(task)) return;
          if (task.progress === lastProgress) {
            stalledTicks += 1;
          } else {
            stalledTicks = 0;
            lastProgress = task.progress;
          }
          interval =
            stalledTicks >= STALL_TICKS
              ? Math.min(Math.round(interval * 1.5), POLL_MAX_MS)
              : POLL_START_MS;
        } catch {
          interval = Math.min(interval * 2, POLL_MAX_MS);
        }
        if (!cancelled) timer = setTimeout(tick, interval);
      };

      void tick();
    };

    const startStream = () => {
      // 先 abort 旧连接，避免多个并发 fetch 流
      controller.abort();
      controller = new AbortController();
      streamEnded = false;

      streamTask(taskId, emit, controller.signal)
        .then(() => {
          // streamTask 正常 resolve（reader.read 返回 done）：
          // 如果任务未进入终态，说明连接被中间层/浏览器断开，需要重连
          if (!cancelled && !streamEnded) {
            startStream();
          }
        })
        .catch(() => {
          if (!cancelled) startPolling();
        });
    };

    startStream();

    // 窗口重新获得焦点时重连 SSE + REST 补齐：
    // - visibilitychange：切换标签页/最小化恢复时触发
    // - window.focus：Alt+Tab 切换窗口时触发（此时 visibilityState 仍为 visible）
    const reconnect = () => {
      if (cancelled) return;
      // 先用 REST 拉一次最新状态补齐（SSE 重连有延迟）
      getTask(taskId).then((task) => {
        if (cancelled) return;
        emit(task);
      }).catch(() => {});
      // 重连 SSE（如果任务已终态，SSE 会立即推送终态帧并关闭）
      startStream();
    };

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      reconnect();
    };

    const handleFocus = () => {
      reconnect();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      cancelled = true;
      streamEnded = true;
      controller.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [taskId]);
}
