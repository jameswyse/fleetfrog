const unitSizes = [
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
] as const;

type Unit = (typeof unitSizes)[number][0];

type Display = "short" | "narrow";

function unitFormats(unitDisplay: Display) {
  const unitFormat = (unit: Unit) =>
    new Intl.NumberFormat(undefined, {
      style: "unit",
      unit,
      unitDisplay,
      maximumFractionDigits: 1,
    });

  return {
    day: unitFormat("day"),
    hour: unitFormat("hour"),
    minute: unitFormat("minute"),
    second: unitFormat("second"),
  };
}

const units = { short: unitFormats("short"), narrow: unitFormats("narrow") };

export function formatDuration(milliseconds: number, display: Display = "short"): string {
  const formats = units[display];
  const total = Math.round(milliseconds / 1000);
  const index = unitSizes.findIndex(([, size]) => total >= size);
  const largest = unitSizes[index];

  if (largest === undefined) {
    return `<${formats.second.format(1)}`;
  }

  const [unit, size] = largest;
  const whole = formats[unit].format(Math.floor(total / size));
  const next = unitSizes[index + 1];
  const rest = next === undefined ? 0 : Math.floor((total % size) / next[1]);

  return next === undefined || rest === 0 ? whole : `${whole} ${formats[next[0]].format(rest)}`;
}

const dayMilliseconds = 86_400_000;

export const wholeDays = (milliseconds: number) =>
  milliseconds < dayMilliseconds ? milliseconds : milliseconds - (milliseconds % dayMilliseconds);

export function formatMinutes(milliseconds: number) {
  const seconds = Math.round(milliseconds / 1000);

  return formatDuration(seconds < 60 ? milliseconds : (seconds - (seconds % 60)) * 1000);
}

export function formatShortDuration(milliseconds: number, display: Display = "short") {
  if (milliseconds >= 10_000) {
    return formatDuration(milliseconds, display);
  }

  const tenths = units[display].second;

  return milliseconds < 100 ? `<${tenths.format(0.1)}` : tenths.format(milliseconds / 1000);
}
