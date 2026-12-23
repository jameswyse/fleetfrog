import type { SourceLine } from "./sourceLines.ts";

export interface Fence {
  readonly last: number;
  readonly info: string;
  readonly closed: boolean;
}

const opening = /^[ \t]*(`{3,}|~{3,}(?!~))([^`<]*)$/;
const closing = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

export function findFences(lines: ReadonlyArray<SourceLine>): ReadonlyMap<number, Fence> {
  const fences = new Map<number, Fence>();
  const neverClosed = new Map<string, number>();

  const closers = lines.flatMap(({ text }, index) => {
    const marker = closing.exec(text)?.[1];

    return marker === undefined ? [] : [{ index, marker }];
  });

  let nextCloser = 0;

  const closedBy = (first: number, marker: string) => {
    while ((closers[nextCloser]?.index ?? Number.POSITIVE_INFINITY) <= first) {
      nextCloser++;
    }

    for (let at = nextCloser; at < closers.length; at++) {
      const closer = closers[at];

      if (closer?.marker.startsWith(marker)) {
        return closer.index;
      }
    }

    return null;
  };

  for (let first = 0; first < lines.length; first++) {
    const [, marker = "", written = ""] = opening.exec(lines[first]?.text ?? "") ?? [];
    const [mark = ""] = marker;

    if (marker === "") {
      continue;
    }

    const info = written.trim();
    const shortest = neverClosed.get(mark) ?? Number.POSITIVE_INFINITY;
    const last = marker.length >= shortest ? null : closedBy(first, marker);

    if (last === null) {
      neverClosed.set(mark, Math.min(marker.length, shortest));
      fences.set(first, { last: lines.length, info, closed: false });
    } else {
      fences.set(first, { last, info, closed: true });
      first = last;
    }
  }

  return fences;
}
