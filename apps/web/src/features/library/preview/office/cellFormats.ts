export type CellFormat =
  | { readonly shows: "number"; readonly decimals?: number }
  | { readonly shows: "percent"; readonly decimals: number; readonly spare: number }
  | { readonly shows: "elapsed"; readonly seconds: boolean }
  | {
      readonly shows: "date";
      readonly day: boolean;
      readonly time: boolean;
      readonly seconds: boolean;
    };

const asStored: CellFormat = { shows: "number" };
const mostDecimals = 15;

const builtIn = new Map([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
  [14, "m/d/yy"],
  [15, "d-mmm-yy"],
  [16, "d-mmm"],
  [17, "mmm-yy"],
  [18, "h:mm"],
  [19, "h:mm:ss"],
  [20, "h:mm"],
  [21, "h:mm:ss"],
  [22, "m/d/yy h:mm"],
  [37, "#,##0"],
  [38, "#,##0"],
  [39, "#,##0.00"],
  [40, "#,##0.00"],
  [45, "mm:ss"],
  [46, "[h]:mm:ss"],
  [47, "mm:ss"],
]);

const isLocalDate = (id: number) => (id >= 27 && id <= 36) || (id >= 50 && id <= 58);
const elapsedHours = /\[h+\]/iu;
const elapsedTime = /\[(?:h+|m+|s+)\]/iu;
const literals = /"[^"]*"|\\.|\[[^\]]*\]|_.|\*./gu;
const aroundNumber = /[$€£¥\s()+-]/gu;
const fixedNumber = /^[#,]*0(?:\.(0+))?$/u;

const decimalsIn = (places: string | undefined) => Math.min(places?.length ?? 0, mostDecimals);

export function formatOf(code: string): CellFormat {
  if (elapsedTime.test(code)) {
    return elapsedHours.test(code) ? { shows: "elapsed", seconds: /s/iu.test(code) } : asStored;
  }

  const [positive = ""] = code.replaceAll(literals, "").split(";");
  const time = /[hs]/iu.test(positive);
  const day = /[dy]/iu.test(positive) || (!time && /m/iu.test(positive));

  if (day || time) {
    return { shows: "date", day, time, seconds: /s/iu.test(positive) };
  }

  if (positive.includes("%")) {
    const [, places = "", optional = ""] = /\.(0*)([#?]*)/u.exec(positive) ?? [];
    const decimals = decimalsIn(places + optional);

    return { shows: "percent", decimals, spare: decimals - decimalsIn(places) };
  }

  const fixed = fixedNumber.exec(positive.replaceAll(aroundNumber, ""));

  return fixed === null ? asStored : { shows: "number", decimals: decimalsIn(fixed[1]) };
}

export const formatNumbered = (id: number, custom: ReadonlyMap<number, string>) =>
  formatOf(custom.get(id) ?? builtIn.get(id) ?? (isLocalDate(id) ? "m/d/yy" : ""));

const dayLength = 86_400_000;
const firstDay1900 = Date.UTC(1899, 11, 30);
const firstDay1904 = Date.UTC(1904, 0, 1);
const lastSerial = 2_958_465;
const leapDayBug = 60;

function shownDate(
  serial: number,
  {
    day,
    time,
    seconds,
  }: { readonly day: boolean; readonly time: boolean; readonly seconds: boolean },
  from1904: boolean,
) {
  const start = from1904 ? firstDay1904 : firstDay1900 + (serial < leapDayBug ? dayLength : 0);
  const written = new Date(start + Math.round(serial * 86_400) * 1000).toISOString();
  const clock = written.slice(11, seconds ? 19 : 16);

  if (!time) {
    return written.slice(0, 10);
  }

  return day ? `${written.slice(0, 10)} ${clock}` : clock;
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

function shownElapsed(days: number, seconds: boolean) {
  const total = Math.round(days * 86_400);
  const clock = `${Math.floor(total / 3600)}:${twoDigits(Math.floor(total / 60) % 60)}`;

  return seconds ? `${clock}:${twoDigits(total % 60)}` : clock;
}

const smallestWritten = 1e-6;
const mostPlaces = 100;

function withoutSpareZeros(written: string, spare: number) {
  let end = written.length;

  for (let dropped = 0; dropped < spare && written[end - 1] === "0"; dropped += 1) {
    end -= 1;
  }

  return written.slice(0, written[end - 1] === "." ? end - 1 : end);
}

const mostDigits = 1e15;

function shownPlain(value: number, decimals: number | undefined) {
  const written = Number(value.toPrecision(15));

  if (decimals === undefined) {
    const plain = String(written);
    const places = 14 - Math.floor(Math.log10(Math.abs(written)));

    return plain.includes("e-") && places <= mostPlaces
      ? written.toFixed(places).replace(/0+$/u, "")
      : plain;
  }

  const size = Math.abs(written);

  if (size < smallestWritten || size * 10 ** decimals >= mostDigits) {
    return written.toFixed(decimals);
  }

  const rounded = Number(`${Math.round(Number(`${size}e${decimals}`))}e-${decimals}`);

  return (written < 0 ? -rounded : rounded).toFixed(decimals);
}

export function shownNumber(
  stored: string,
  { format, from1904 }: { readonly format: CellFormat; readonly from1904: boolean },
) {
  const value = Number(stored);

  if (stored.trim() === "" || !Number.isFinite(value)) {
    return stored;
  }

  if (format.shows === "percent") {
    return `${withoutSpareZeros(shownPlain(value * 100, format.decimals), format.spare)}%`;
  }

  if (format.shows === "number" || value < 0 || value > lastSerial) {
    return shownPlain(value, format.shows === "number" ? format.decimals : undefined);
  }

  return format.shows === "date"
    ? shownDate(value, format, from1904)
    : shownElapsed(value, format.seconds);
}
