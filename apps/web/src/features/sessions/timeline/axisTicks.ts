const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;
const mostGaps = 4;

const roundGaps = [
  ...[1, 2, 5, 10, 20, 30].map((count) => count * second),
  ...[1, 2, 5, 10, 20, 30].map((count) => count * minute),
  ...[1, 2, 3, 6, 12].map((count) => count * hour),
];

export function axisTicks(length: number) {
  const gap =
    roundGaps.find((candidate) => length <= candidate * mostGaps) ??
    Math.ceil(length / mostGaps / day) * day;

  return Array.from({ length: Math.floor(length / gap) + 1 }, (_, index) => index * gap);
}
