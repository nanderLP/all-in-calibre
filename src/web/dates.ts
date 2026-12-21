/** Calendar days as YYYY-MM-DD, compared as text. Noon UTC keeps clock changes out of the arithmetic. */
export type Day = string;

const at = (day: Day) => new Date(`${day}T12:00:00Z`);
const DAY_MS = 86_400_000;

/** The day of a moment, where the reader is. */
export function dayOf(moment: Date | string): Day {
  const date = new Date(moment);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export const today = (): Day => dayOf(new Date());
export const addDays = (day: Day, n: number): Day => new Date(at(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: Day, to: Day): number => Math.round((at(to).getTime() - at(from).getTime()) / DAY_MS);
/** 0 is Monday. */
export const weekday = (day: Day): number => (at(day).getUTCDay() + 6) % 7;
/** The first day of the month `n` months away. */
export function addMonths(day: Day, n: number): Day {
  const date = at(`${day.slice(0, 7)}-01`);
  date.setUTCMonth(date.getUTCMonth() + n);
  return date.toISOString().slice(0, 10);
}

export const formatDay = (day: Day, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }): string =>
  at(day).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
export const monthName = (day: Day): string => formatDay(day, { month: "long", year: "numeric" });
export function dayName(day: Day): string {
  const ago = daysBetween(day, today());
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return formatDay(day, { weekday: "long", day: "numeric", month: "long", ...(day.slice(0, 4) !== today().slice(0, 4) && { year: "numeric" }) });
}
