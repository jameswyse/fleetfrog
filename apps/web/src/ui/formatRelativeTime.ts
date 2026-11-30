import { DateTime } from "effect";

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

const units = [
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
] as const;

export function formatRelative(at: DateTime.Utc, currentTime: number): string {
  const seconds = Math.round((DateTime.toEpochMillis(at) - currentTime) / 1000);

  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }

  return "just now";
}

const ageUnits = [
  { unit: "day", letter: "d", size: 86_400 },
  { unit: "hour", letter: "h", size: 3600 },
  { unit: "minute", letter: "m", size: 60 },
] as const;

const spokenAge = new Intl.RelativeTimeFormat(undefined, { numeric: "always" });

function ageOf(at: DateTime.Utc, currentTime: number) {
  const seconds = Math.max(0, Math.round((currentTime - DateTime.toEpochMillis(at)) / 1000));
  const unit = ageUnits.find(({ size }) => seconds >= size);

  return unit === undefined ? null : { ...unit, count: Math.floor(seconds / unit.size) };
}

export function formatAge(at: DateTime.Utc, currentTime: number): string {
  const age = ageOf(at, currentTime);

  return age === null ? "now" : `${age.count}${age.letter}`;
}

export function speakAge(at: DateTime.Utc, currentTime: number): string {
  const age = ageOf(at, currentTime);

  return age === null ? "just now" : spokenAge.format(-age.count, age.unit);
}
