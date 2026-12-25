import { create } from 'zustand';

interface LoginModalState {
  visible: boolean;
  mode: 'sso' | 'admin';
  show: (mode?: 'sso' | 'admin') => void;
  hide: () => void;
  setMode: (mode: 'sso' | 'admin') => void;
}

export const useLoginModalStore = create<LoginModalState>((set) => ({
  visible: false,
  mode: 'sso',
  show: (mode = 'sso') => set({ visible: true, mode }),
  hide: () => set({ visible: false }),
  setMode: (mode) => set({ mode }),
}));