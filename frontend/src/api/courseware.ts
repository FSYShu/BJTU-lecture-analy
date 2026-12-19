import { client } from './client';
import type { CoursewarePage } from '@/types';

export const listCoursewarePages = (lectureId: number) =>
  client.get<CoursewarePage[]>(`/lectures/${lectureId}/courseware-pages`).then((r) => r.data);
