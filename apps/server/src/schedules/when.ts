export const SCHEDULE_TIMEZONE = "Europe/Paris";

export type ScheduleEvery = "HOUR" | "DAY" | "WEEK" | "MONTH";

export type ScheduleClock = {
  every: ScheduleEvery;
  minute: number;
  hour: number | null;
  weekday: number | null;
  monthDay: number | null;
  timezone: string;
};

const WEEKDAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function zonedParts(date: Date, timeZone: string) {
  const map = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: WEEKDAY_NAME.indexOf(map.weekday ?? ""),
  };
}

function zoneOffset(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - date.getTime();
}

export function zonedDate(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  const first = new Date(guess.getTime() - zoneOffset(guess, timeZone));
  return new Date(guess.getTime() - zoneOffset(first, timeZone));
}

function isoWeekday(year: number, month: number, day: number): number {
  const js = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return js === 0 ? 7 : js;
}

function slots(clock: ScheduleClock, year: number, month: number, day: number): Array<{ hour: number; minute: number }> {
  if (clock.every === "HOUR") {
    return Array.from({ length: 24 }, (_, hour) => ({ hour, minute: clock.minute }));
  }
  const hour = clock.hour ?? 0;
  if (clock.every === "WEEK" && isoWeekday(year, month, day) !== clock.weekday) {
    return [];
  }
  if (clock.every === "MONTH" && day !== clock.monthDay) {
    return [];
  }
  return [{ hour, minute: clock.minute }];
}

export function nextOccurrence(clock: ScheduleClock, after: Date): Date {
  const zone = clock.timezone || SCHEDULE_TIMEZONE;
  const start = zonedParts(after, zone);
  const cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  for (let day = 0; day < 400; day += 1) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const date = cursor.getUTCDate();
    for (const slot of slots(clock, year, month, date)) {
      const instant = zonedDate(year, month, date, slot.hour, slot.minute, zone);
      const parts = zonedParts(instant, zone);
      const sameWall =
        parts.year === year && parts.month === month && parts.day === date && parts.hour === slot.hour && parts.minute === slot.minute;
      if (sameWall && instant.getTime() > after.getTime()) {
        return instant;
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  throw new Error("aucune occurrence à venir");
}
