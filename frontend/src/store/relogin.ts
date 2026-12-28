import { create } from 'zustand';

interface PendingRequest {
  fn: () => void;
  reject: (e: unknown) => void;
}

interface ReLoginState {
  visible: boolean;
  pendingRequests: PendingRequest[];
  show: () => void;
  hide: () => void;
  dismiss: () => void;
  enqueueRetry: (fn: () => void, reject: (e: unknown) => void) => void;
  drainRetries: () => void;
}

export const useReLoginStore = create<ReLoginState>((set, get) => ({
  visible: false,
  pendingRequests: [],
  show: () => set({ visible: true }),
  hide: () => set({ visible: false }),
  dismiss: () => {
    const reqs = get().pendingRequests;
    set({ visible: false, pendingRequests: [] });
    reqs.forEach((r) => r.reject(new Error('用户取消重新登录')));
  },
  enqueueRetry: (fn, reject) =>
    set((s) => ({ pendingRequests: [...s.pendingRequests, { fn, reject }] })),
  drainRetries: () => {
    const reqs = get().pendingRequests;
    set({ pendingRequests: [], visible: false });
    reqs.forEach((r) => r.fn());
  },
}));