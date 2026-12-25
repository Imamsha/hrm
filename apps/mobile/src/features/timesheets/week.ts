/** Local calendar days as `YYYY-MM-DD`; weeks start on Monday (as the API's timesheets). */
export const iso = (d: Date) =>
  `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parse = (s: string) => {
  const [y = 1970, m = 1, d = 1] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (s: string, n: number) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return iso(d);
};
/** Monday of the week that holds the given day (weeks start on Monday). */
export const mondayOf = (s: string) => addDays(s, -((parse(s).getDay() + 6) % 7));
