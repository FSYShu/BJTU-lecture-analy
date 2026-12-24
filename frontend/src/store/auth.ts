import { create } from 'zustand';
import type { User } from '@/types';
import { useTaskStore } from '@/store/task';
import { useCourseCacheStore } from '@/store/courseCache';
import { useCourseListStore } from '@/store/courseListData';

interface AuthState {
  user: User | null;
  token: string | null;
  apiKeyChecked: boolean;
  setAuth: (user: User, token: string) => void;
  logout: () => void;
  markApiKeyChecked: () => void;
}

const storedUser = (() => {
  try {
    const raw = localStorage.getItem('user');
    return raw ? JSON.parse(raw) as User : null;
  } catch {
    return null;
  }
})();

export const useAuthStore = create<AuthState>((set) => ({
  user: storedUser,
  token: localStorage.getItem('token'),
  apiKeyChecked: false,
  setAuth: (user, token) => {
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    set({ user, token, apiKeyChecked: false });
  },
  logout: () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('task-store');
    sessionStorage.removeItem('course-detail-cache');
    sessionStorage.removeItem('course-list-cache');
    useTaskStore.getState().setTask(null);
    useTaskStore.getState().setActiveTasks([]);
    useTaskStore.getState().clearSucceededTasks();
    useCourseCacheStore.getState().clearAll();
    useCourseListStore.setState({
      courses: [], replayCounts: {}, replayErrors: {},
      parsedCounts: {}, latestReplayDate: {}, allReplays: [],
      loaded: false, loading: false,
    });
    set({ user: null, token: null, apiKeyChecked: false });
  },
  markApiKeyChecked: () => set({ apiKeyChecked: true }),
}));