import { pairSame } from "../../markdown/pairSame.ts";

export interface ChangedText {
  readonly from: number;
  readonly to: number;
}

const mostMarks = 200;

export const linesIn = (text: string): ReadonlyArray<string> =>
  text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];

export const pairLines = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
  pairSame(before, after, (line) => line);

export function changedText(before: string, after: string): ReadonlyArray<ChangedText> {
  const lines = linesIn(after);
  const pairs = pairLines(linesIn(before), lines);
  const changes: Array<{ from: number; to: number }> = [];
  let from = 0;

  lines.forEach((line, index) => {
    const to = from + line.length;
    const last = changes.at(-1);

    if (!pairs.has(index)) {
      if (last?.to === from) {
        last.to = to;
      } else {
        changes.push({ from, to });
      }
    }

    from = to;
  });

  const [first] = changes;
  const last = changes.at(-1);

  return first && last && changes.length > mostMarks
    ? [{ from: first.from, to: last.to }]
    : changes;
}
