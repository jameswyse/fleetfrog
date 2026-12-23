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
