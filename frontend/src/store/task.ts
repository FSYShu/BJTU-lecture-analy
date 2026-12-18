import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { Task } from '@/types';

interface TaskState {
  task: Task | null;
  activeTasks: Task[];
  completedTasks: Task[];
  autoParse: boolean;
  setTask: (task: Task | null) => void;
  setActiveTasks: (tasks: Task[]) => void;
  addCompletedTask: (task: Task) => void;
  removeCompletedTask: (id: number) => void;
  clearSucceededTasks: () => void;
  setAutoParse: (v: boolean) => void;
}

export const useTaskStore = create<TaskState>()(
  persist(
    (set) => ({
      task: null,
      activeTasks: [],
      completedTasks: [],
      autoParse: false,
      setTask: (task) => set({ task }),
      setActiveTasks: (tasks) => set({ activeTasks: tasks }),
      addCompletedTask: (task) => set((s) => {
        if (s.completedTasks.some((t) => t.id === task.id)) return s;
        const filtered = task.lecture_id
          ? s.completedTasks.filter((t) => t.lecture_id !== task.lecture_id)
          : s.completedTasks;
        return { completedTasks: [task, ...filtered].slice(0, 20) };
      }),
      removeCompletedTask: (id) => set((s) => ({ completedTasks: s.completedTasks.filter((t) => t.id !== id) })),
      clearSucceededTasks: () => set((s) => ({ completedTasks: s.completedTasks.filter((t) => t.status !== 'succeeded') })),
      setAutoParse: (v) => set({ autoParse: v }),
    }),
    {
      name: 'task-store',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ activeTasks: s.activeTasks, completedTasks: s.completedTasks, autoParse: s.autoParse }),
    },
  ),
);