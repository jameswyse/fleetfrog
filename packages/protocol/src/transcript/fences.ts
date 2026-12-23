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

  const closedBy = (first: number, marker: string) => {
    for (let index = first + 1; index < lines.length; index++) {
      if (closing.exec(lines[index]?.text ?? "")?.[1]?.startsWith(marker)) {
        return index;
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
