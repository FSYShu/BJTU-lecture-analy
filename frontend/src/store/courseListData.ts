import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { listCourses, fetchReplays, courseKey } from '@/api/courses';
import type { Course, Replay } from '@/types';

export interface ReplayWithCourse extends Replay {
  course: Course;
  key: string;
}

interface CourseListState {
  courses: Course[];
  replayCounts: Record<number, number>;
  replayErrors: Record<number, boolean>;
  parsedCounts: Record<number, number>;
  latestReplayDate: Record<number, number>;
  allReplays: ReplayWithCourse[];
  loaded: boolean;
  loading: boolean;
  loadError: boolean;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
}

function computeMaxDate(replays: Replay[]): number {
  return replays.reduce((max, replay) => {
    const raw = replay.teach_time_str || replay.class_begin_time || '';
    const digits = raw.replace(/\D/g, '');
    const num = digits.length >= 8 ? parseInt(digits) : 0;
    return Math.max(max, num);
  }, 0);
}

const RETRY_DELAY = 3000;
const MAX_RETRY = 3;

function isPlatformUnreachable(err: unknown): boolean {
  const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
  return code === 'PLATFORM_UNREACHABLE';
}

function isForbidden(err: unknown): boolean {
  const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
  return code === 'FORBIDDEN';
}

async function fetchReplaysWithRetry(
  course: Course,
  attempt = 0,
): Promise<Replay[]> {
  try {
    return await fetchReplays(courseKey(course));
  } catch (err) {
    // 平台不可达（熔断中）时不重试，后端会返回 DB 缓存数据
    if (isPlatformUnreachable(err)) {
      throw err;
    }
    // FORBIDDEN 是权限问题，重试不会改变结果，直接抛出
    if (isForbidden(err)) {
      throw err;
    }
    if (attempt < MAX_RETRY) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY));
      return fetchReplaysWithRetry(course, attempt + 1);
    }
    throw err;
  }
}

async function loadReplaysForCourses(
  courses: Course[],
): Promise<{
  replayCounts: Record<number, number>;
  replayErrors: Record<number, boolean>;
  parsedCounts: Record<number, number>;
  latestReplayDate: Record<number, number>;
  allReplays: ReplayWithCourse[];
}> {
  const allReplays: ReplayWithCourse[] = [];
  const replayCounts: Record<number, number> = {};
  const replayErrors: Record<number, boolean> = {};
  const parsedCounts: Record<number, number> = {};
  const latestReplayDate: Record<number, number> = {};
  await Promise.all(
    courses.map((c) =>
      fetchReplaysWithRetry(c)
        .then((replays) => {
          replayCounts[c.id] = replays.length;
          parsedCounts[c.id] = replays.filter((r) => r.has_result).length;
          latestReplayDate[c.id] = computeMaxDate(replays);
          for (const r of replays) {
            allReplays.push({ ...r, course: c, key: courseKey(c) });
          }
        })
        .catch(() => {
          replayErrors[c.id] = true;
        }),
    ),
  );
  return { replayCounts, replayErrors, parsedCounts, latestReplayDate, allReplays };
}

export const useCourseListStore = create<CourseListState>()(
  persist(
    (set, get) => ({
      courses: [],
      replayCounts: {},
      replayErrors: {},
      parsedCounts: {},
      latestReplayDate: {},
      allReplays: [],
      loaded: false,
      loading: false,
      loadError: false,
      load: async () => {
        if (get().loading) return;
        // 未登录时跳过，避免退出登录后无限重试
        if (!localStorage.getItem('token')) return;
        // 课程列表及回放数据均已缓存（刷新后从 sessionStorage 恢复）
        if (get().loaded && get().courses.length > 0 && get().allReplays.length > 0) {
          // 缓存命中：先用缓存数据快速渲染，后台静默刷新确保排序/数据最新
          get().refresh();
          return;
        }
        // 课程列表已缓存但回放数据缺失，只需补拉回放
        if (get().loaded && get().courses.length > 0 && Object.keys(get().replayCounts).length === 0) {
          set({ loading: true, loadError: false });
          try {
            const result = await loadReplaysForCourses(get().courses);
            set({ ...result, loaded: true, loading: false, loadError: false });
            _silentRetryFailed(get, set);
          } catch {
            set({ loading: false, loadError: true });
          }
          return;
        }
        set({ loading: true, loadError: false });
        try {
          const list = get().courses.length > 0 ? get().courses : await listCourses();
          set({ courses: list });
          const result = await loadReplaysForCourses(list);
          set({ ...result, loaded: true, loading: false, loadError: false });
          _silentRetryFailed(get, set);
        } catch {
          set({ loading: false, loadError: true });
        }
      },
      refresh: async () => {
        if (get().loading) return;
        if (!localStorage.getItem('token')) return;
        set({ loading: true, loadError: false });
        try {
          const list = await listCourses();
          set({ courses: list });
          const result = await loadReplaysForCourses(list);
          set({ ...result, loaded: true, loading: false, loadError: false });
          _silentRetryFailed(get, set);
        } catch {
          set({ loading: false, loadError: true });
        }
      },
    }),
    {
      name: 'course-list-cache',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({
        courses: s.courses,
        loaded: s.loaded,
        replayCounts: s.replayCounts,
        parsedCounts: s.parsedCounts,
        latestReplayDate: s.latestReplayDate,
        allReplays: s.allReplays,
      }),
    },
  ),
);

/** 后台静默重试加载失败的课程回放，成功后更新 store */
function _silentRetryFailed(
  get: () => CourseListState,
  set: (fn: (s: CourseListState) => Partial<CourseListState>) => void,
) {
  const { replayErrors, courses } = get();
  const failedIds = Object.keys(replayErrors)
    .filter((id) => replayErrors[Number(id)])
    .map(Number);
  if (failedIds.length === 0) return;

  for (const courseId of failedIds) {
    const course = courses.find((c) => c.id === courseId);
    if (!course) continue;
    setTimeout(async () => {
      try {
        const replays = await fetchReplaysWithRetry(course);
        set((s) => {
          const newReplayCounts = { ...s.replayCounts, [courseId]: replays.length };
          const newReplayErrors = { ...s.replayErrors };
          delete newReplayErrors[courseId];
          const newParsedCounts = { ...s.parsedCounts, [courseId]: replays.filter((r) => r.has_result).length };
          const newLatestReplayDate = { ...s.latestReplayDate, [courseId]: computeMaxDate(replays) };
          const newAllReplays = s.allReplays.filter((r) => r.course.id !== courseId);
          for (const r of replays) {
            newAllReplays.push({ ...r, course, key: courseKey(course) });
          }
          return {
            replayCounts: newReplayCounts,
            replayErrors: newReplayErrors,
            parsedCounts: newParsedCounts,
            latestReplayDate: newLatestReplayDate,
            allReplays: newAllReplays,
          };
        });
      } catch (err) {
        // FORBIDDEN 是权限问题，重试不会改变结果，清除标记避免无限重试
        if (isForbidden(err)) {
          set((s) => {
            const newReplayErrors = { ...s.replayErrors };
            delete newReplayErrors[courseId];
            return { replayErrors: newReplayErrors };
          });
        }
        // 其他错误保持 replayErrors 标记，下次 load/refresh 时会再次尝试
      }
    }, RETRY_DELAY);
  }
}