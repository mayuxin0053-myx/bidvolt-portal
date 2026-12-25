// 门户返回的无时区公告时间是北京时间，不能借用浏览器所在时区。
export function parseNoticeTime(value: string, dateOnlyTime = '00:00:00'): number {
  let iso = (value || '').trim().replace(' ', 'T');
  if (!iso) return NaN;
  if (iso.length === 10) iso += 'T' + dateOnlyTime;
  if (/T[0-9:.]+$/.test(iso)) iso += '+08:00';
  return Date.parse(iso);
}
