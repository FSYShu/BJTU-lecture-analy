import { create } from 'zustand';

interface LoginModalState {
  visible: boolean;
  mode: 'sso' | 'admin';
  loginTab: 'password' | 'qrcode';
  show: (mode?: 'sso' | 'admin') => void;
  hide: () => void;
  setMode: (mode: 'sso' | 'admin') => void;
  setLoginTab: (tab: 'password' | 'qrcode') => void;
}

export const useLoginModalStore = create<LoginModalState>((set) => ({
  visible: false,
  mode: 'sso',
  loginTab: 'password',
  show: (mode?: 'sso' | 'admin') => set({ visible: true, ...(mode ? { mode } : {}) }),
  hide: () => set({ visible: false }),
  setMode: (mode) => set({ mode }),
  setLoginTab: (loginTab) => set({ loginTab }),
}));