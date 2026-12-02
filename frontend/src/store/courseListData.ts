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
  parsedCounts: Record<number, number>;
  latestReplayDate: Record<number, number>;
  allReplays: ReplayWithCourse[];
  loaded: boolean;
  loading: boolean;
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

export const useCourseListStore = create<CourseListState>()(
  persist(
    (set, get) => ({
      courses: [],
      replayCounts: {},
      parsedCounts: {},
      latestReplayDate: {},
      allReplays: [],
      loaded: false,
      loading: false,
      load: async () => {
        if ((get().loaded && get().courses.length > 0) || get().loading) return;
        set({ loading: true });
        try {
          const list = await listCourses();
          set({ courses: list });
          const allReplays: ReplayWithCourse[] = [];
          const replayCounts: Record<number, number> = {};
          const parsedCounts: Record<number, number> = {};
          const latestReplayDate: Record<number, number> = {};
          await Promise.all(
            list.map((c) =>
              fetchReplays(courseKey(c))
                .then((replays) => {
                  replayCounts[c.id] = replays.length;
                  parsedCounts[c.id] = replays.filter((r) => r.has_result).length;
                  latestReplayDate[c.id] = computeMaxDate(replays);
                  for (const r of replays) {
                    allReplays.push({ ...r, course: c, key: courseKey(c) });
                  }
                })
                .catch(() => {
                  replayCounts[c.id] = 0;
                  parsedCounts[c.id] = 0;
                  latestReplayDate[c.id] = 0;
                }),
            ),
          );
          set({ replayCounts, parsedCounts, latestReplayDate, allReplays, loaded: true, loading: false });
        } catch {
          set({ loading: false });
        }
      },
      refresh: async () => {
        set({ loading: true });
        try {
          const list = await listCourses();
          set({ courses: list });
          const allReplays: ReplayWithCourse[] = [];
          const replayCounts: Record<number, number> = {};
          const parsedCounts: Record<number, number> = {};
          const latestReplayDate: Record<number, number> = {};
          await Promise.all(
            list.map((c) =>
              fetchReplays(courseKey(c))
                .then((replays) => {
                  replayCounts[c.id] = replays.length;
                  parsedCounts[c.id] = replays.filter((r) => r.has_result).length;
                  latestReplayDate[c.id] = computeMaxDate(replays);
                  for (const r of replays) {
                    allReplays.push({ ...r, course: c, key: courseKey(c) });
                  }
                })
                .catch(() => {
                  replayCounts[c.id] = 0;
                  parsedCounts[c.id] = 0;
                  latestReplayDate[c.id] = 0;
                }),
            ),
          );
          set({ replayCounts, parsedCounts, latestReplayDate, allReplays, loaded: true, loading: false });
        } catch {
          set({ loading: false });
        }
      },
    }),
    {
      name: 'course-list-cache',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({
        courses: s.courses,
        replayCounts: s.replayCounts,
        parsedCounts: s.parsedCounts,
        latestReplayDate: s.latestReplayDate,
        allReplays: s.allReplays,
        loaded: s.loaded,
      }),
    },
  ),
);