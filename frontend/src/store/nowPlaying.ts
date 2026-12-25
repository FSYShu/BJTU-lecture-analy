import { create } from 'zustand';

interface NowPlayingState {
  courseKey: string | null;
  replayId: number | null;
  courseTitle: string | null;
  replayTitle: string | null;
  setNowPlaying: (courseKey: string, replayId: number, courseTitle: string, replayTitle: string) => void;
  clear: () => void;
}

export const useNowPlayingStore = create<NowPlayingState>((set) => ({
  courseKey: null,
  replayId: null,
  courseTitle: null,
  replayTitle: null,
  setNowPlaying: (courseKey, replayId, courseTitle, replayTitle) =>
    set({ courseKey, replayId, courseTitle, replayTitle }),
  clear: () =>
    set({ courseKey: null, replayId: null, courseTitle: null, replayTitle: null }),
}));