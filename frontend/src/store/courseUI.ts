import { create } from 'zustand';

export type SortKey = 'recent' | 'title' | 'replays';

interface CourseUIState {
  searchQuery: string;
  sortKey: SortKey;
  sidebarExpanded: boolean | null;
  setSearchQuery: (v: string) => void;
  setSortKey: (v: SortKey) => void;
  setSidebarExpanded: (v: boolean) => void;
}

export const useCourseUIStore = create<CourseUIState>((set) => ({
  searchQuery: '',
  sortKey: 'recent',
  sidebarExpanded: null,
  setSearchQuery: (v) => set({ searchQuery: v }),
  setSortKey: (v) => set({ sortKey: v }),
  setSidebarExpanded: (v) => set({ sidebarExpanded: v }),
}));