import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { Task } from '@/types';

interface TaskState {
  task: Task | null;
  activeTasks: Task[];
  parseQueue: number[];
  completedTasks: Task[];
  setTask: (task: Task | null) => void;
  setActiveTasks: (tasks: Task[]) => void;
  addParseQueue: (id: number) => void;
  removeParseQueue: (id: number) => void;
  clearParseQueue: () => void;
  addCompletedTask: (task: Task) => void;
  clearCompletedTasks: () => void;
}

export const useTaskStore = create<TaskState>()(
  persist(
    (set) => ({
      task: null,
      activeTasks: [],
      parseQueue: [],
      completedTasks: [],
      setTask: (task) => set({ task }),
      setActiveTasks: (tasks) => set({ activeTasks: tasks }),
      addParseQueue: (id) => set((s) => s.parseQueue.includes(id) ? s : { parseQueue: [...s.parseQueue, id] }),
      removeParseQueue: (id) => set((s) => ({ parseQueue: s.parseQueue.filter((q) => q !== id) })),
      clearParseQueue: () => set({ parseQueue: [] }),
      addCompletedTask: (task) => set((s) => {
        if (s.completedTasks.some((t) => t.id === task.id)) return s;
        const filtered = task.lecture_id
          ? s.completedTasks.filter((t) => t.lecture_id !== task.lecture_id)
          : s.completedTasks;
        return { completedTasks: [task, ...filtered].slice(0, 20) };
      }),
      clearCompletedTasks: () => set({ completedTasks: [] }),
    }),
    {
      name: 'task-store',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ completedTasks: s.completedTasks }),
    },
  ),
);