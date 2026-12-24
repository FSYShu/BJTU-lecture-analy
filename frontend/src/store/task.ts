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
        // task 已经过 enrichTask 处理（含 course_title/teach_time_str），
        // 只在 task 缺失这些字段时才从 activeTask（ActiveTaskOut）补充
        const activeTask = s.activeTasks.find((t) => t.id === task.id);
        const enriched = activeTask
          ? {
              ...task,
              course_title: task.course_title || activeTask.course_title,
              teach_time_str: task.teach_time_str || activeTask.teach_time_str,
            }
          : task;
        const filtered = enriched.lecture_id
          ? s.completedTasks.filter((t) => t.lecture_id !== enriched.lecture_id)
          : s.completedTasks;
        return { completedTasks: [enriched, ...filtered].slice(0, 20) };
      }),
      removeCompletedTask: (id) => set((s) => ({ completedTasks: s.completedTasks.filter((t) => t.id !== id) })),
      clearSucceededTasks: () => set((s) => ({ completedTasks: s.completedTasks.filter((t) => t.status === 'failed') })),
      setAutoParse: (v) => set({ autoParse: v }),
    }),
    {
      name: 'task-store',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ activeTasks: s.activeTasks, completedTasks: s.completedTasks, autoParse: s.autoParse }),
    },
  ),
);