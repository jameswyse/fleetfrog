import type { EventMoves } from "./history.ts";

export function currentOrdinal(moves: EventMoves, numbering: number, ordinal: number) {
  return moves
    .slice(numbering)
    .reduce(
      (current, shifts) => current + (shifts.findLast(({ from }) => from <= current)?.by ?? 0),
      ordinal,
    );
}
