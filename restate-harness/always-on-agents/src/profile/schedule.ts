// When a routine fires next. Times are UTC in this example.
import type {When} from "../contracts/profile.js";

/** The next firing strictly after `from` (epoch ms). */
export function nextTime(when: When, from: number): number {
  if ("once" in when) return from + when.once.inMinutes * 60_000;
  if ("every" in when) return from + when.every.minutes * 60_000;
  const {hour, minute, weekdaysOnly} = when.daily;
  const next = new Date(from);
  next.setUTCHours(hour, minute, 0, 0);
  if (next.getTime() <= from) next.setUTCDate(next.getUTCDate() + 1);
  while (weekdaysOnly && [0, 6].includes(next.getUTCDay())) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime();
}
