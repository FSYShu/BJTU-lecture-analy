import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { cancelTask, listActiveTasks, retryTask } from '@/api/tasks';
import { toast } from '@/store/toast';
import { courseKey } from '@/api/courses';
import { getFriendlyErrorMessage } from '@/utils/errorMessage';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';
import { useHoverSupported } from '@/hooks/useHoverSupported';
import ApiKeyModal from '@/components/Modal/ApiKeyModal';
import { useFitZoom } from '@/hooks/useFitZoom';
import type { Task } from '@/types';

const ACTIVE_STATUSES = new Set([
  'queued', 'fetching_metadata', 'extracting_audio', 'asr_running', 'llm_running', 'courseware_running', 'persisting',
]);

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  fetching_metadata: '获取元数据',
  extracting_audio: '提取音频',
  asr_running: '语音识别',
  llm_running: 'AI 解析',
  courseware_running: '提取课件',
  persisting: '保存结果',
  succeeded: '解析完成',
  failed: '解析失败',
};

const STEP_LABEL: Record<string, string> = {
  audio: '提取音频',
  asr: '语音识别',
  llm: 'AI 解析',
  courseware: '提取课件',
};

const LLM_STEP_LABEL: Record<string, string> = {
  keypoints: '重点',
  summary: '总结',
  mindmap: '导图',
};

const COURSEWARE_STEP_LABEL: Record<string, string> = {
  queued: '排队中',
  frame: '抽帧中',
  phash: '计算特征',
  detect: '检测页面',
  dedup: '去重页面',
  save: '保存页面',
};

function getStepLabel(status: string, currentStep?: string): string {
  if (currentStep) {
    const parts = currentStep.split('|');
    if (parts.length >= 3 && parts[1] === 'queued' && STEP_LABEL[parts[0]]) {
      return STEP_LABEL[parts[0]];
    }
  }
  if (status === 'llm_running' && currentStep) {
    const parts = currentStep.split('|');
    if (parts[0] === 'llm') {
      if (parts[1] === 'running') {
        return `${STATUS_LABEL[status]} · 0/3 已完成`;
      }
      if (parts.length >= 4 && parts[2] === 'running' && LLM_STEP_LABEL[parts[1]]) {
        return `${STATUS_LABEL[status]} · ${parts[3]} 已完成`;
      }
      if (parts.length >= 4 && parts[2] === 'done' && LLM_STEP_LABEL[parts[1]]) {
        return `${STATUS_LABEL[status]} · ${parts[3]} 已完成`;
      }
      if (parts[1] === 'done') {
        return `${STATUS_LABEL[status]} · 3/3 已完成`;
      }
    }
  }
  if (status === 'courseware_running' && currentStep) {
    const parts = currentStep.split('|');
    if (parts[0] === 'courseware' && COURSEWARE_STEP_LABEL[parts[1]]) {
      return `${STATUS_LABEL[status]} · ${COURSEWARE_STEP_LABEL[parts[1]]}`;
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
  if (parts.length >= 3 && parts[1] === 'queued') {
    return `前面还有 ${parts[2]} 个任务`;
  }
  if (type === 'audio' && parts.length >= 2) return `已处理 ${formatTime(parts[1])}`;
  if (type === 'asr' && parts.length >= 2) return `分片 ${parts[1]}`;

  if (type === 'courseware') {
    if (parts[1] === 'queued' && parts.length >= 3) return `前面还有 ${parts[2]} 个任务`;
    if (parts.length >= 3) return parts[2];
  }
  return null;
}

function formatTeachTime(raw?: string | null): string {
  if (!raw || raw === 'undefined' || raw === 'null') return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  return raw;
}

function useTaskInfo() {
  const courses = useCourseListStore((s) => s.courses);
  const allReplays = useCourseListStore((s) => s.allReplays);

  const courseById = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of courses) map.set(c.id, c.title);
    return map;
  }, [courses]);

  const replayByLectureId = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of allReplays) {
      if (r.lecture_id) {
        const raw = r.teach_time_str || r.class_begin_time || '';
        if (raw && raw !== 'undefined' && raw !== 'null') map.set(r.lecture_id, raw);
      }
    }
    return map;
  }, [allReplays]);

  return useCallback((task: Task): { title: string; date: string } => {
    const title = task.course_title || courseById.get(task.course_id) || `课程 #${task.course_id}`;
    const dateRaw = task.teach_time_str || (task.lecture_id ? replayByLectureId.get(task.lecture_id) : '') || '';
    const date = formatTeachTime(dateRaw);
    return { title, date };
  }, [courseById, replayByLectureId]);
}

function useTaskLabel() {
  const getInfo = useTaskInfo();
  return useCallback((task: Task): string => {
    const { title, date } = getInfo(task);
    if (title && date) return `${title} · ${date}`;
    return title;
  }, [getInfo]);
}

function TaskItem({ item, url, onCancel, cancellingId }: {
  item: Task;
  url: string | null;
  onCancel: (id: number) => void;
  cancellingId: number | null;
}) {
  const getInfo = useTaskInfo();
  const itemActive = ACTIVE_STATUSES.has(item.status);
  const itemDetail = parseStepDetail(item.current_step);
  const { title, date } = getInfo(item);
  const cwSub = item.sub_progress?.courseware;
  const cwRunning = cwSub?.status === 'courseware_running';
  const cwDone = cwSub?.status === 'succeeded';
  const isRetry = item.retry_count > 0;
  const cwVisible = !!cwSub && (!cwDone || !isRetry);
  const mainDone = isRetry && (item.status === 'succeeded' || item.progress >= 100);
  const isStepQueued = !!item.current_step && item.current_step.includes('|queued|');
  const isQueued = item.status === 'queued' || isStepQueued;

  const stepLabel = getStepLabel(item.status, item.current_step);

  const cwStepLabel = (() => {
    if (cwDone) return '完成';
    if (cwSub?.status === 'failed') return '失败';
    const parts = (cwSub?.current_step || '').split('|');
    return COURSEWARE_STEP_LABEL[parts[1]] || '处理中';
  })();
  const inner = (
    <div className="flex items-stretch gap-2">
      <div className="w-20 min-w-0 shrink-0 flex flex-col justify-start gap-0.5">
        <span className="text-sm font-medium text-gray-700 dark:text-gray-200 break-words" title={title}>
          {title}
        </span>
        {date && (
          <span className="text-xs text-gray-400 dark:text-gray-500">
            {date}
          </span>
        )}
      </div>
      <div className="flex-1 min-w-0 space-y-1.5">
        {!mainDone && (
          <>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-gray-400 dark:text-gray-500">
                {stepLabel}
                {itemDetail && itemActive ? ` · ${itemDetail}` : ''}
              </span>
              {!isQueued && (
                <span className="text-gray-400 dark:text-gray-500 shrink-0">{item.progress}%</span>
              )}
            </div>
            <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
              <div
                className={`h-2 rounded-full transition-all duration-500 relative ${isQueued ? 'bg-amber-500' : 'bg-primary-500'}`}
                style={{ width: `${item.progress}%` }}
              >
                {itemActive && !isStepQueued && (
                  <span className="absolute right-0 top-0 h-2 w-8 rounded-full bg-gradient-to-r from-transparent to-white/50 animate-pulse" />
                )}
              </div>
            </div>
          </>
        )}
        {cwVisible && (
          <>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-gray-400 dark:text-gray-500">
                课件提取
                {cwSub!.status === 'queued' && (() => {
                  const parts = (cwSub!.current_step || '').split('|');
                  if (parts.length >= 3) return ` · 前面还有 ${parts[2]} 个任务`;
                  return ` · 排队中`;
                })()}
                {cwSub!.status !== 'queued' && ` · ${cwStepLabel}`}
              </span>
              <span className="text-gray-400 dark:text-gray-500 shrink-0">{cwSub!.progress}%</span>
            </div>
            <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
              <div
                className={`h-2 rounded-full transition-all duration-500 relative ${cwSub!.status === 'queued' ? 'bg-amber-500' : 'bg-primary-500'}`}
                style={{ width: `${cwSub!.progress}%` }}
              >
                {cwRunning && (
                  <span className="absolute right-0 top-0 h-2 w-8 rounded-full bg-gradient-to-r from-transparent to-white/50 animate-pulse" />
                )}
              </div>
            </div>
          </>
        )}
      </div>
      <div className="shrink-0 flex items-center justify-center">
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onCancel(item.id); }}
          disabled={cancellingId === item.id}
          className="z-10 w-6 h-6 flex items-center justify-center rounded bg-gray-200 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-danger-50 dark:hover:bg-danger-900/30 hover:text-danger-600 dark:hover:text-danger-400 transition-colors disabled:opacity-50"
          title="取消任务"
        >
          {cancellingId === item.id ? (
            <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
  if (url) {
    return (
      <Link to={url} className="block px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700/40 transition-colors">
        {inner}
      </Link>
    );
  }
  return <div className="px-2 py-1.5">{inner}</div>;
}

function FailedTaskItem({ item, url, onRemove, onRetry, retryingId }: {
  item: Task;
  url: string | null;
  onRemove: (id: number) => void;
  onRetry: (id: number) => void;
  retryingId: number | null;
}) {
  const getInfo = useTaskInfo();
  const { title, date } = getInfo(item);
  const inner = (
    <div className="flex items-stretch gap-2">
      <div className="w-20 min-w-0 shrink-0 flex flex-col justify-start gap-0.5">
        <span className="text-sm font-medium text-gray-700 dark:text-gray-200 break-words" title={title}>
          {title}
        </span>
        {date && (
          <span className="text-xs text-gray-400 dark:text-gray-500">
            {date}
          </span>
        )}
      </div>
      <div className="flex-1 min-w-0 flex items-center">
        {item.error_message && (
          <div className="text-xs text-danger-600 dark:text-danger-500 break-words">
            {getFriendlyErrorMessage(item)}
          </div>
        )}
      </div>
      <div className="shrink-0 flex items-center gap-1">
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onRetry(item.id); }}
          disabled={retryingId === item.id}
          className="z-10 w-6 h-6 flex items-center justify-center rounded bg-gray-100 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-primary-50 dark:hover:bg-primary-900/30 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-50"
          title="重试"
        >
          {retryingId === item.id ? (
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
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onRemove(item.id); }}
          className="z-10 w-6 h-6 flex items-center justify-center rounded bg-gray-100 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-danger-50 dark:hover:bg-danger-900/30 hover:text-danger-600 dark:hover:text-danger-400 transition-colors"
          title="移除记录"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
  if (url) {
    return (
      <Link
        to={url}
        className="block px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700/40 transition-colors"
      >
        {inner}
      </Link>
    );
  }
  return <div className="px-2 py-1.5">{inner}</div>;
}

function CompletedTaskItem({ item, url }: {
  item: Task;
  url: string | null;
}) {
  const getInfo = useTaskInfo();
  const { title, date } = getInfo(item);
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-baseline gap-2 min-w-0">
          <span
            className="text-sm font-medium text-gray-700 dark:text-gray-200 truncate"
            title={title}
          >
            {title}
          </span>
          {date && (
            <span className="text-xs text-gray-400 dark:text-gray-500 shrink-0">
              {date}
            </span>
          )}
        </span>
      </div>
    </>
  );
  if (url) {
    return (
      <Link
        to={url}
        className="block px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700/40 transition-colors"
      >
        {inner}
      </Link>
    );
  }
  return <div className="px-2 py-1.5">{inner}</div>;
}

const SECTION_TITLE_CLASS = "font-semibold text-gray-800 dark:text-gray-100 text-sm";
const EMPTY_TEXT_CLASS = "text-center text-gray-400 dark:text-gray-500 text-sm py-3";

export default function TaskBadge() {
  const isNarrow = useIsNarrowScreen();
  const canHover = useHoverSupported();
  const taskZoom = useFitZoom(384, 24, isNarrow);
  const taskLabel = useTaskLabel();
  const task = useTaskStore((s) => s.task);
  const setTask = useTaskStore((s) => s.setTask);
  const activeTasks = useTaskStore((s) => s.activeTasks);
  const setActiveTasks = useTaskStore((s) => s.setActiveTasks);
  const completedTasks = useTaskStore((s) => s.completedTasks);
  const addCompletedTask = useTaskStore((s) => s.addCompletedTask);
  const clearSucceededTasks = useTaskStore((s) => s.clearSucceededTasks);
  const removeCompletedTask = useTaskStore((s) => s.removeCompletedTask);
  const autoParse = useTaskStore((s) => s.autoParse);
  const setAutoParse = useTaskStore((s) => s.setAutoParse);

  const [open, setOpen] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const dismissTimer = useRef<number | undefined>(undefined);
  const prevTaskRef = useRef<Task | null>(null);
  const prevActiveIdsRef = useRef<Set<number>>(new Set());

  const { allReplays, courses, refresh: refreshCourseList } = useCourseListStore();

  const replayByLectureId = useMemo(() => {
    const map = new Map<number, { id: number; key: string }>();
    for (const r of allReplays) {
      if (r.lecture_id) map.set(r.lecture_id, { id: r.id, key: r.key });
    }
    return map;
  }, [allReplays]);

  // 点击空白处关闭弹窗（捕获阶段阻止底部元素响应点击）
  useEffect(() => {
    if (!open) return;
    const onClickCapture = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [open]);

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
    // 切回前台时立即刷新：后台 setInterval 被浏览器降频，数据可能已过期
    // visibilitychange：切换标签页/最小化恢复；window.focus：Alt+Tab 切回窗口
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const handleFocus = () => { refresh(); };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [setActiveTasks]);

  useEffect(() => {
    const prev = prevTaskRef.current;
    if (task && !ACTIVE_STATUSES.has(task.status) && task.error_code !== 'CANCELLED') {
      const wasActive = prev != null && ACTIVE_STATUSES.has(prev.status) && prev.id === task.id;
      if (wasActive) {
        addCompletedTask(task);
        refreshCourseList();
      }
    }
    prevTaskRef.current = task;
  }, [task, addCompletedTask, refreshCourseList]);

  useEffect(() => {
    const prevIds = prevActiveIdsRef.current;
    const currentIds = new Set(activeTasks.map((t) => t.id));
    const completedIds = [...prevIds].filter((id) => !currentIds.has(id));
    if (completedIds.length > 0 && prevIds.size > 0) {
      refreshCourseList();
    }
    prevActiveIdsRef.current = currentIds;
  }, [activeTasks, refreshCourseList]);

  // 重试后 task.status 停留在 "queued"，需用 activeTasks 轮询结果同步更新 task store，
  // 否则 UI 一直显示"排队中"且 prevTaskRef 无法检测 task 从 active→terminal 的变化
  useEffect(() => {
    if (!task || !ACTIVE_STATUSES.has(task.status)) return;
    const activeMatch = activeTasks.find((t) => t.id === task.id);
    if (activeMatch && activeMatch.status !== task.status) {
      setTask(activeMatch);
    }
  }, [activeTasks, task, setTask]);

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
    merged.set(task.id, existing ? { ...task, ...existing, sub_progress: existing.sub_progress ?? task.sub_progress } : task);
  }
  const allActives = Array.from(merged.values()).sort((a, b) => a.id - b.id);
  const failedTasks = completedTasks.filter((t) => t.status === 'failed');
  const succeededTasks = completedTasks.filter((t) => t.status !== 'failed');

  const focused = allActives[0] ?? terminalTask ?? failedTasks[0] ?? succeededTasks[0] ?? null;

  const isFailed = focused?.status === 'failed';
  const isSucceeded = focused?.status === 'succeeded';
  const cwSubFocused = focused?.sub_progress?.courseware;
  const cwStillRunning = isSucceeded && cwSubFocused?.status === 'courseware_running';
  const ringProgress = focused
    ? (cwStillRunning ? (cwSubFocused?.progress ?? 0) : isSucceeded ? 100 : (focused.progress ?? 0))
    : 0;
  const ringColorClass = cwStillRunning
    ? 'text-primary-500'
    : isSucceeded
    ? 'text-success-500'
    : isFailed
    ? 'text-danger-500'
    : focused
    ? 'text-primary-500'
    : 'text-gray-400 dark:text-gray-500';

  const handleCancel = async (id: number) => {
    setCancellingId(id);
    try {
      await cancelTask(id);
      if (task?.id === id) setTask(null);
      setActiveTasks(activeTasks.filter((t) => t.id !== id));
    } catch {
      /* 静默 */
    } finally {
      setCancellingId(null);
    }
  };

  const handleRemove = (id: number) => {
    removeCompletedTask(id);
    if (task?.id === id) setTask(null);
  };

  const handleRetry = async (id: number) => {
    setRetryingId(id);
    try {
      const retried = await retryTask(id);
      removeCompletedTask(id);
      setTask(retried);
      // 立即将重试任务加入 activeTasks，避免轮询间隙 UI 缺失该任务
      setActiveTasks([...activeTasks.filter((t) => t.id !== id), retried]);
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 422 || status === 404) {
        removeCompletedTask(id);
        toast.error('任务状态已变更，无法重试');
      } else {
        toast.error('重试失败，请稍后再试');
      }
    } finally {
      setRetryingId(null);
    }
  };

  function getTaskUrl(t: Task): string | null {
    if (!t.lecture_id) return null;
    const replay = replayByLectureId.get(t.lecture_id);
    if (replay) return `/courses/${replay.key}?replay=${replay.id}`;
    // allReplays 尚未加载该 lecture 对应的 replay 时，fallback 到课程页
    const course = courses.find(c => c.id === t.course_id);
    if (course) return `/courses/${courseKey(course)}`;
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="relative flex items-center"
      onMouseLeave={() => { if (canHover) setOpen(false); }}
    >
      <button
        onMouseEnter={() => { if (canHover) setOpen(true); }}
        onClick={() => setOpen((v) => !v)}
        title={focused ? taskLabel(focused) : '暂无任务'}
        className={`relative flex items-center justify-center w-8 h-8 rounded-full transition-all ${ringColorClass} ${open ? 'bg-primary-50 dark:bg-primary-900/40' : ''}`}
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
        {allActives.filter((t) => t.status === 'queued').length > 0 && (
          <span className="absolute -top-0.5 -right-0.5 text-[8px] font-bold bg-amber-500 text-white rounded-full w-3.5 h-3.5 flex items-center justify-center">
            {allActives.filter((t) => t.status === 'queued').length}
          </span>
        )}
      </button>
      {open && (
        <div
          className={isNarrow ? 'fixed left-1/2 -translate-x-1/2 top-14 pt-2 z-50' : 'absolute right-0 top-full pt-2 z-50'}
          style={{ zoom: isNarrow ? taskZoom : 1 }}
        >
          <div className="w-96 max-h-[70vh] overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-lg p-4 space-y-3 overlay-scroll overlay-scroll-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-gray-800 dark:text-gray-100">任务列表</h2>
              <button
                onClick={() => setShowApiKeyModal(true)}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-xs text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/30 hover:bg-primary-100 dark:hover:bg-primary-900/50 transition-colors"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                </svg>
                自定义API密钥
              </button>
            </div>
            <div className="text-xs text-gray-400 dark:text-gray-500 bg-gray-50 dark:bg-gray-700/30 rounded-lg px-3 py-2">
              完整解析正常需要 30 分钟左右，任务并发执行时API请求流量有限，任务耗时可能更长，建议使用自定义API密钥。
            </div>
            <div className="space-y-2">
              <div className="text-sm">
                <span className={SECTION_TITLE_CLASS}>队列中</span>
              </div>
              {allActives.length > 0 ? (
                allActives.map((item) => (
                  <TaskItem
                    key={item.id}
                    item={item}
                    url={getTaskUrl(item)}
                    onCancel={handleCancel}
                    cancellingId={cancellingId}
                  />
                ))
              ) : failedTasks.length === 0 ? (
                <div className={EMPTY_TEXT_CLASS}>暂无队列中的任务</div>
              ) : null}
              {failedTasks.length > 0 && failedTasks.map((item) => (
                <FailedTaskItem
                  key={item.id}
                  item={item}
                  url={getTaskUrl(item)}
                  onRemove={handleRemove}
                  onRetry={handleRetry}
                  retryingId={retryingId}
                />
              ))}
            </div>

            <div className="border-t border-gray-200 dark:border-gray-700 pt-3 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className={SECTION_TITLE_CLASS}>已完成</span>
                {succeededTasks.length > 0 && (
                  <button
                    onClick={() => clearSucceededTasks()}
                    className="px-1.5 py-0.5 rounded text-gray-400 dark:text-gray-500 hover:bg-danger-50 dark:hover:bg-danger-900/30 hover:text-danger-600 dark:hover:text-danger-400 transition-colors"
                  >
                    清除记录
                  </button>
                )}
              </div>
              {succeededTasks.length > 0 ? (
                succeededTasks.map((item) => (
                  <CompletedTaskItem
                    key={item.id}
                    item={item}
                    url={getTaskUrl(item)}
                  />
                ))
              ) : (
                <div className={EMPTY_TEXT_CLASS}>暂无已完成的任务</div>
              )}
            </div>

            <div className="border-t border-gray-200 dark:border-gray-700 pt-3">
              <label className="flex items-center justify-between text-sm cursor-pointer">
                <span className="text-gray-600 dark:text-gray-300">播放回放时自动开始解析</span>
                <button
                  onClick={() => setAutoParse(!autoParse)}
                  className={`relative w-9 h-5 rounded-full transition-colors ${
                    autoParse
                      ? 'bg-primary-500'
                      : 'bg-gray-300 dark:bg-gray-600'
                  }`}
                  role="switch"
                  aria-checked={autoParse}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      autoParse ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </label>
            </div>
          </div>
        </div>
      )}
      <ApiKeyModal open={showApiKeyModal} onClose={() => setShowApiKeyModal(false)} />
    </div>
  );
}
