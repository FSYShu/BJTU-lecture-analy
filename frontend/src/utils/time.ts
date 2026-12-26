export function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}
/** 回放排序键：日期+时间拼接的数字字符串，越大越新 */
export function replaySortKey(r: { teach_time_str?: string | null; class_begin_time?: string | null; course_between?: string | null }): string {
  const dateDigits = (r.teach_time_str ?? '').replace(/\D/g, '');
  let timeDigits = '';
  if (r.class_begin_time) {
    timeDigits = r.class_begin_time.replace(/\D/g, '').slice(0, 4);
  } else if (r.course_between) {
    const m = r.course_between.match(/(\d{2}):(\d{2})/);
    if (m) timeDigits = m[1] + m[2];
  }
  return dateDigits.padEnd(8, '0') + timeDigits.padEnd(4, '0');
}