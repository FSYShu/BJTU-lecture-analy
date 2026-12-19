import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { Course, Replay, Transcript, Keypoint, Summary, Mindmap, CoursewarePage } from '@/types';

export interface CourseDetailCache {
  course: Course | null;
  transcripts: Transcript[];
  keypoints: Keypoint[];
  summary: Summary | null;
  mindmap: Mindmap | null;
  coursewarePages: CoursewarePage[];
  replays: Replay[];
  selectedReplayId: number | null;
  replayVideoUrl: string;
  activeLectureId: number | null;
  activeTaskId: number | null;
  lastStep: string | null;
  fetchedAt: number;
  sidebarExpanded: boolean;
  splitRatio: number;
  cardRatios: { keypoints: number; mindmap: number; summary: number };
  cardCollapsed: { keypoints: boolean; mindmap: boolean; summary: boolean };
}

interface CourseCacheState {
  cache: Record<string, CourseDetailCache>;
  patch: (courseKey: string, partial: Partial<CourseDetailCache>) => void;
  get: (courseKey: string) => CourseDetailCache | undefined;
  isStale: (courseKey: string) => boolean;
  clear: (courseKey: string) => void;
  clearAll: () => void;
}

const MAX_ENTRIES = 5;
const CACHE_TTL = 30 * 60 * 1000; // 30 分钟过期

const EMPTY: CourseDetailCache = {
  course: null,
  transcripts: [],
  keypoints: [],
  summary: null,
  mindmap: null,
  coursewarePages: [],
  replays: [],
  selectedReplayId: null,
  replayVideoUrl: '',
  activeLectureId: null,
  activeTaskId: null,
  lastStep: null,
  fetchedAt: 0,
  sidebarExpanded: true,
  splitRatio: 0.66,
  cardRatios: { keypoints: 1, mindmap: 1, summary: 1.5 },
  cardCollapsed: { keypoints: false, mindmap: false, summary: false },
};

export const useCourseCacheStore = create<CourseCacheState>()(
  persist(
    (set, get) => ({
      cache: {},
      patch: (courseKey, partial) => {
        const cache = get().cache;
        const prev = cache[courseKey] ?? EMPTY;
        const next: CourseDetailCache = { ...prev, ...partial, fetchedAt: Date.now() };
        const entries = { ...cache, [courseKey]: next };
        const keys = Object.keys(entries);
        if (keys.length > MAX_ENTRIES) {
          keys.sort((a, b) => entries[a].fetchedAt - entries[b].fetchedAt);
          for (let i = 0; i < keys.length - MAX_ENTRIES; i++) {
            delete entries[keys[i]];
          }
        }
        set({ cache: entries });
      },
      get: (courseKey) => get().cache[courseKey],
      isStale: (courseKey) => {
        const entry = get().cache[courseKey];
        if (!entry) return true;
        return Date.now() - entry.fetchedAt > CACHE_TTL;
      },
      clear: (courseKey) => {
        const next = { ...get().cache };
        delete next[courseKey];
        set({ cache: next });
      },
      clearAll: () => {
        set({ cache: {} });
      },
    }),
    {
      name: 'course-detail-cache',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({ cache: s.cache }),
    },
  ),
);

const secKey = (ck: string) => `cd-sec:${ck}`;

export function loadCurrentSec(courseKey: string): number {
  try {
    const raw = sessionStorage.getItem(secKey(courseKey));
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

export function saveCurrentSec(courseKey: string, sec: number): void {
  try {
    sessionStorage.setItem(secKey(courseKey), String(sec));
  } catch {
    /* noop */
  }
}