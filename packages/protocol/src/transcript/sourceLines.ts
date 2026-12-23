export interface SourceRange {
  readonly from: number;
  readonly to: number;
}

export interface SourceLine extends SourceRange {
  readonly text: string;
}

export function sourceLines(source: string): ReadonlyArray<SourceLine> {
  let from = 0;

  return source.split("\n").map((text) => {
    const line = { from, to: from + text.length, text: text.replace(/\r$/, "") };
    from = line.to + 1;

    return line;
  });
}

export const isBlank = ({ text }: SourceLine) => text.trim() === "";

export function wordFinder(source: string) {
  const next = new Uint32Array(source.length + 1);
  next[source.length] = source.length;

  for (let at = source.length - 1; at >= 0; at--) {
    next[at] = source[at]?.trim() === "" ? (next[at + 1] ?? source.length) : at;
  }

  return (at: number) => next[at] ?? source.length;
}
