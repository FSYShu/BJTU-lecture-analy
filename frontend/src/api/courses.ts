import { client } from './client';
import type { Course, Replay, Task } from '@/types';

export const courseKey = (c: Course) => {
  if (c.course_num && c.fz_id) return `${c.course_num}-${c.fz_id}`;
  return String(c.id);
};

export const listCourses = () => client.get<Course[]>('/courses').then((r) => r.data);
export const getCourse = (key: string) => client.get<Course>(`/courses/${key}`).then((r) => r.data);
export const importCourse = (body: Partial<Course> & { title: string; video_url: string }) =>
  client.post<Course>('/courses/import', body).then((r) => r.data);
export const startParse = (key: string) =>
  client.post(`/courses/${key}/parse`).then((r) => r.data);
export const parseReplay = (key: string, replayId: number, force = false) =>
  client.post(`/platform/courses/${key}/replays/${replayId}/parse`, null, { params: { force } }).then((r) => r.data);
export const fetchReplayStream = (key: string, replayId: number) =>
  client.post<{ video_url: string }>(`/platform/courses/${key}/replays/${replayId}/stream`, {}, { timeout: 120000 }).then((r) => r.data);
let _syncLock = false;
let _syncPromise: Promise<{ synced: number; total: number }> | null = null;

export const syncCourses = (skipRelogin = false) => {
  if (_syncLock && _syncPromise) return _syncPromise;
  _syncLock = true;
  _syncPromise = client
    .post<{ synced: number; total: number }>('/platform/sync-courses', null, {
      __skipRelogin: skipRelogin,
    })
    .then((r) => r.data)
    .finally(() => {
      _syncLock = false;
      _syncPromise = null;
    });
  return _syncPromise;
};
export const fetchReplays = (key: string, force = false) =>
  client.get<Replay[]>(`/platform/courses/${key}/replays`, { params: { force } }).then((r) => r.data);
export const uploadVideo = (title: string, file: File, teacherName?: string) => {
  const form = new FormData();
  form.append('title', title);
  form.append('file', file);
  if (teacherName) form.append('teacher_name', teacherName);
  return client.post<Task>('/platform/upload-video', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 300000,
  }).then((r) => r.data);
};
export const regenerateLecture = (lectureId: number, target: 'transcript' | 'keypoints' | 'summary' | 'mindmap' | 'courseware') =>
  client.post<Task>(`/lectures/${lectureId}/regenerate`, null, { params: { target } }).then((r) => r.data);
