import { create } from 'zustand';
import type { User } from '@/types';
import { useTaskStore } from '@/store/task';
import { useCourseCacheStore } from '@/store/courseCache';
import { useCourseListStore } from '@/store/courseListData';
import { useNowPlayingStore } from '@/store/nowPlaying';

interface AuthState {
  user: User | null;
  token: string | null;
  refreshToken: string | null;
  apiKeyChecked: boolean;
  setAuth: (user: User, token: string, refreshToken: string) => void;
  logout: () => void;
  markApiKeyChecked: () => void;
}

const storedToken = localStorage.getItem('token');
const storedRefreshToken = localStorage.getItem('refreshToken');
const storedUser = (() => {
  try {
    const raw = localStorage.getItem('user');
    return raw ? JSON.parse(raw) as User : null;
  } catch {
    return null;
  }
})();

// token/user 一致性校验：token 不存在但 user 存在时，清除 user 避免状态不一致
if (!storedToken && storedUser) {
  localStorage.removeItem('user');
}

export const useAuthStore = create<AuthState>((set) => ({
  user: (!storedToken && storedUser) ? null : storedUser,
  token: storedToken,
  refreshToken: storedRefreshToken,
  apiKeyChecked: false,
  setAuth: (user, token, refreshToken) => {
    localStorage.setItem('token', token);
    localStorage.setItem('refreshToken', refreshToken);
    localStorage.setItem('user', JSON.stringify(user));
    set({ user, token, refreshToken, apiKeyChecked: false });
  },
  logout: () => {
    localStorage.removeItem('token');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('user');
    localStorage.removeItem('task-store');
    sessionStorage.removeItem('course-detail-cache');
    sessionStorage.removeItem('course-list-cache');
    useTaskStore.getState().setTask(null);
    useTaskStore.getState().setActiveTasks([]);
    useTaskStore.getState().clearSucceededTasks();
    useCourseCacheStore.getState().clearAll();
    useNowPlayingStore.getState().clear();
    useCourseListStore.setState({
      courses: [], replayCounts: {}, replayErrors: {},
      parsedCounts: {}, latestReplayDate: {}, allReplays: [],
      loaded: false, loading: false, loadError: false,
    });
    set({ user: null, token: null, refreshToken: null, apiKeyChecked: false });
  },
  markApiKeyChecked: () => set({ apiKeyChecked: true }),
}));