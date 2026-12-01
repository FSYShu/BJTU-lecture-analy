import { create } from 'zustand';

export type SortKey = 'recent' | 'title' | 'replays';

interface CourseUIState {
  searchQuery: string;
  sortKey: SortKey;
  setSearchQuery: (v: string) => void;
  setSortKey: (v: SortKey) => void;
}

export const useCourseUIStore = create<CourseUIState>((set) => ({
  searchQuery: '',
  sortKey: 'recent',
  setSearchQuery: (v) => set({ searchQuery: v }),
  setSortKey: (v) => set({ sortKey: v }),
}));