import { create } from 'zustand';
import type { Transcript } from '@/types';

export type SeekFn = (t: number) => void;

// 模块级创建：导入时立即可用，路由切换时不被销毁
export const playerHostEl = document.createElement('div');
playerHostEl.className = 'w-full h-full';

interface PlayerState {
  src: string;
  transcripts: Transcript[];
  initialTime: number;
  playing: boolean;
  currentSec: number;
  seekFn: SeekFn | null;
  playerHome: HTMLDivElement | null;
  setSrc: (src: string) => void;
  setTranscripts: (transcripts: Transcript[]) => void;
  setInitialTime: (time: number) => void;
  setPlaying: (playing: boolean) => void;
  setCurrentSec: (sec: number) => void;
  setSeekFn: (fn: SeekFn | null) => void;
  setPlayerHome: (el: HTMLDivElement | null) => void;
}

export const usePlayerStore = create<PlayerState>((set) => ({
  src: '',
  transcripts: [],
  initialTime: 0,
  playing: false,
  currentSec: 0,
  seekFn: null,
  playerHome: null,
  setSrc: (src) => set({ src }),
  setTranscripts: (transcripts) => set({ transcripts }),
  setInitialTime: (time) => set({ initialTime: time }),
  setPlaying: (playing) => set({ playing }),
  setCurrentSec: (sec) => set({ currentSec: sec }),
  setSeekFn: (fn) => set({ seekFn: fn }),
  setPlayerHome: (el) => set({ playerHome: el }),
}));