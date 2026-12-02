import { useState, useEffect, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { cancelTask, listActiveTasks } from '@/api/tasks';
import type { Task } from '@/types';

const ACTIVE_STATUSES = new Set([
  'queued', 'downloading', 'extracting_audio', 'asr_running', 'llm_running', 'persisting',
]);

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  downloading: '获取元数据',
  extracting_audio: '提取音频',
  asr_running: '语音识别',
  llm_running: 'AI 解析',
  persisting: '保存结果',
  succeeded: '解析完成',
  failed: '解析失败',
};

const LLM_STEP_LABEL: Record<string, string> = {
  keypoints: '生成重点',
  summary: '生成总结',
  mindmap: '生成导图',
};

function getStepLabel(status: string, currentStep?: string): string {
  if (status === 'llm_running' && currentStep) {
    const parts = currentStep.split('|');
    if (parts[0] === 'llm' && parts[1] && LLM_STEP_LABEL[parts[1]]) {
      return LLM_STEP_LABEL[parts[1]];
    }
  }
  return STATUS_LABEL[status] || status;
}

function formatTime(raw: string): string {
  const match = raw.match(/(\d+):(\d+):(\d+)/);
  if (!match) return raw;
  const [, h, m, s] = match;
  if (h === '00') return `${m}:${s}`;
  return `${h}:${m}:${s}`;
}

function parseStepDetail(currentStep?: string): string | null {
  if (!currentStep) return null;
  const parts = currentStep.split('|');
  const type = parts[0];
  if (type === 'audio' && parts.length >= 2) return `已处理 ${formatTime(parts[1])}`;
  if (type === 'asr' && parts.length >= 2) return `分片 ${parts[1]}`;
  return null;
}

function formatTeachTime(raw?: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8) return `${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  return raw;
}

function taskLabel(task: Task): string {
  const date = formatTeachTime(task.teach_time_str);
  if (task.course_title && date) return `${task.course_title} · ${date}`;
  if (task.course_title) return task.course_title;
  if (date) return date;
  if (task.lecture_id) return `课次 #${task.lecture_id}`;
  return `课程 #${task.course_id}`;
}

export default function TaskBadge() {
  const task = useTaskStore((s) => s.task);
  const setTask = useTaskStore((s) => s.setTask);
  const activeTasks = useTaskStore((s) => s.activeTasks);
  const setActiveTasks = useTaskStore((s) => s.setActiveTasks);
  const completedTasks = useTaskStore((s) => s.completedTasks);
  const addCompletedTask = useTaskStore((s) => s.addCompletedTask);
  const clearCompletedTasks = useTaskStore((s) => s.clearCompletedTasks);

  const [open, setOpen] = useState(false);
  const dismissTimer = useRef<number | undefined>(undefined);
  const prevTaskRef = useRef<Task | null>(null);

  const { allReplays } = useCourseListStore();

  const replayByLectureId = useMemo(() => {
    const map = new Map<number, { id: number; key: string }>();
    for (const r of allReplays) {
      if (r.lecture_id) map.set(r.lecture_id, { id: r.id, key: r.key });
    }
    return map;
  }, [allReplays]);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const tasks = await listActiveTasks();
        if (!cancelled) setActiveTasks(tasks);
      } catch {
        /* 轮询失败静默，下一轮重试 */
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [setActiveTasks]);

  useEffect(() => {
    const prev = prevTaskRef.current;
    if (task && !ACTIVE_STATUSES.has(task.status) && task.error_code !== 'CANCELLED') {
      const wasActive = prev != null && ACTIVE_STATUSES.has(prev.status) && prev.id === task.id;
      if (wasActive) {
        addCompletedTask(task);
      }
    }
    prevTaskRef.current = task;
  }, [task, addCompletedTask]);

  useEffect(() => {
    if (task?.status === 'succeeded') {
      dismissTimer.current = window.setTimeout(() => setTask(null), 3000);
    }
    return () => {
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
    };
  }, [task, setTask]);

  const terminalTask = task && !ACTIVE_STATUSES.has(task.status) && task.error_code !== 'CANCELLED' ? task : null;

  const merged = new Map<number, Task>();
  for (const t of activeTasks) merged.set(t.id, t);
  if (task && ACTIVE_STATUSES.has(task.status)) {
    const existing = merged.get(task.id);
    merged.set(task.id, existing ? { ...task, ...existing } : task);
  }
  const actives = Array.from(merged.values()).sort((a, b) => {
    const aQueued = a.status === 'queued' ? 1 : 0;
    const bQueued = b.status === 'queued' ? 1 : 0;
    return aQueued - bQueued || a.id - b.id;
  });
  const running = actives.find((t) => t.status !== 'queued');
  const queuedCount = actives.filter((t) => t.status === 'queued').length;
  const focused = running ?? actives[0] ?? terminalTask ?? completedTasks[0] ?? null;

  const isFailed = focused?.status === 'failed';
  const isSucceeded = focused?.status === 'succeeded';
  const ringProgress = focused ? (isSucceeded ? 100 : focused.progress) : 0;
  const ringColorClass = isSucceeded
    ? 'text-success-500'
    : isFailed
    ? 'text-danger-500'
    : focused
    ? 'text-primary-500'
    : 'text-gray-400 dark:text-gray-500';

  const handleCancel = async (id: number) => {
    try {
      await cancelTask(id);
      if (task?.id === id) setTask(null);
      setActiveTasks(activeTasks.filter((t) => t.id !== id));
      if (actives.length <= 1 && !terminalTask) setOpen(false);
    } catch {
      /* 静默 */
    }
  };

  function getTaskUrl(t: Task): string | null {
    if (!t.lecture_id) return null;
    const replay = replayByLectureId.get(t.lecture_id);
    if (!replay) return null;
    return `/courses/${replay.key}?replay=${replay.id}`;
  }

  const hasContent = actives.length > 0 || completedTasks.length > 0;

  return (
    <div className="relative flex items-center" onMouseLeave={() => setOpen(false)}>
      <button
        onMouseEnter={() => setOpen(true)}
        onClick={() => setOpen((v) => !v)}
        title={focused ? taskLabel(focused) : '暂无任务'}
        className={`relative flex items-center justify-center w-8 h-8 rounded-full transition-all ${ringColorClass}`}
      >
        <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 36 36">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="4" opacity="0.2" />
          <circle
            cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="4"
            strokeDasharray={`${ringProgress * 0.974} 100`}
            strokeLinecap="round"
            className="transition-all duration-500"
          />
        </svg>
        <span className="relative text-[10px] font-bold">
          {isSucceeded ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : isFailed ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : `${ringProgress}`}
        </span>
        {queuedCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 text-[8px] font-bold bg-amber-500 text-white rounded-full w-3.5 h-3.5 flex items-center justify-center">
            {queuedCount}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full pt-2 z-50">
          <div className="w-96 max-h-[70vh] overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-lg p-4 space-y-4">
            {!hasContent && (
              <div className="text-center text-gray-400 dark:text-gray-500 text-sm py-8">
                暂无任务记录
              </div>
            )}
            {actives.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-gray-700 dark:text-gray-200">解析任务</span>
                  <span className="text-gray-400 dark:text-gray-500">
                    服务器端 - 进行中 {actives.length - queuedCount} / 正在排队 {queuedCount}
                  </span>
                </div>
                <div className="text-xs text-gray-400 dark:text-gray-500 bg-gray-50 dark:bg-gray-700/30 rounded-lg px-3 py-2">
                  解析大约需要 10-20 分钟，完成后结果将自动展示
                </div>
                {actives.map((item) => {
                  const itemActive = ACTIVE_STATUSES.has(item.status);
                  const itemDetail = parseStepDetail(item.current_step);
                  const url = getTaskUrl(item);
                  return (
                    <div key={item.id} className="flex items-start gap-2">
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          {url ? (
                            <Link
                              to={url}
                              onClick={() => setOpen(false)}
                              className="font-medium text-gray-700 dark:text-gray-200 truncate hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                              title={taskLabel(item)}
                            >
                              {taskLabel(item)}
                            </Link>
                          ) : (
                            <span
                              className="font-medium text-gray-700 dark:text-gray-200 truncate"
                              title={taskLabel(item)}
                            >
                              {taskLabel(item)}
                            </span>
                          )}
                          <span className="shrink-0 text-gray-400 dark:text-gray-500">
                            {getStepLabel(item.status, item.current_step)}
                            {item.status !== 'queued' ? ` ${item.progress}%` : ''}
                            {itemDetail && itemActive ? ` · ${itemDetail}` : ''}
                          </span>
                        </div>
                        <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
                          <div
                            className={`h-2 rounded-full transition-all duration-500 relative ${
                              item.status === 'queued'
                                ? 'bg-gray-400 dark:bg-gray-500'
                                : 'bg-primary-500'
                            }`}
                            style={{ width: `${item.status === 'queued' ? 0 : item.progress}%` }}
                          >
                            {itemActive && item.status !== 'queued' && (
                              <span className="absolute right-0 top-0 h-2 w-8 bg-gradient-to-r from-transparent to-white/50 animate-pulse" />
                            )}
                          </div>
                        </div>
                      </div>
                      {itemActive && (
                        <button
                          onClick={() => handleCancel(item.id)}
                          className="shrink-0 w-6 h-6 flex items-center justify-center rounded text-gray-400 dark:text-gray-500 hover:text-danger-600 dark:hover:text-danger-500 transition-colors"
                          title="取消任务"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 6L6 18M6 6l12 12" />
                          </svg>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {completedTasks.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-gray-700 dark:text-gray-200">已完成任务</span>
                  <button
                    onClick={() => clearCompletedTasks()}
                    className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                  >
                    清除记录
                  </button>
                </div>
                {completedTasks.map((item) => {
                  const itemSucceeded = item.status === 'succeeded';
                  const itemFailed = item.status === 'failed';
                  const url = getTaskUrl(item);
                  const inner = (
                    <>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span
                          className={`font-medium truncate ${
                            itemSucceeded
                              ? 'text-success-600 dark:text-success-500'
                              : 'text-danger-600 dark:text-danger-500'
                          }`}
                          title={taskLabel(item)}
                        >
                          {taskLabel(item)}
                        </span>
                        <span className={`shrink-0 ${itemSucceeded ? 'text-success-500' : 'text-danger-500'}`}>
                          {STATUS_LABEL[item.status] || item.status}
                        </span>
                      </div>
                      {itemFailed && item.error_message && (
                        <div className="text-xs text-danger-600 dark:text-danger-500 mt-0.5 truncate">
                          {item.error_message}
                        </div>
                      )}
                    </>
                  );
                  return url ? (
                    <Link
                      key={item.id}
                      to={url}
                      onClick={() => setOpen(false)}
                      className="block px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700/40 transition-colors"
                    >
                      {inner}
                    </Link>
                  ) : (
                    <div key={item.id} className="px-2 py-1.5">
                      {inner}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
