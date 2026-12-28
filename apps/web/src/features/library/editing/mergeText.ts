import { diff3MergeRegions, diffIndices } from "node-diff3";

import { joinText, readForm, writeForm } from "./textForm.ts";

export interface MergeInput {
  readonly base: string;
  readonly draft: string;
  readonly latest: string;
}

export interface Difference {
  readonly line: number;
  readonly original: string;
  readonly draft: string;
  readonly latest: string;
}

const splitLines = (text: string) => text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/gu) ?? [];

function withEndings(source: string[], target: string[], newline: string) {
  const normalized = source.map((line) => line.replace(/\r\n?$/u, "\n"));
  const result: string[] = [];
  let offset = 0;

  for (const edit of diffIndices(normalized, target)) {
    const [start, count] = edit.buffer1;

    while (offset < start) {
      result.push(source[offset++] ?? "");
    }

    for (const [index, line] of edit.buffer2Content.entries()) {
      const ending =
        index < count ? source[start + index]?.match(/(?:\r\n?|\n)$/u)?.[0] : undefined;

      result.push(line.replace(/\n$/u, ending ?? newline));
    }

    offset += count;
  }

  return result.concat(source.slice(offset));
}

export function mergeText({ base, draft, latest }: MergeInput) {
  const { form } = readForm(latest);
  const plain = { ...form, marked: false };
  const parts: Array<string | Difference> = [writeForm("", form)];

  const current = splitLines(latest.slice(form.marked ? 1 : 0));
  const mixed = /[\r\n]/u.test(latest.replaceAll(form.newline, ""));

  const original = mixed
    ? withEndings(current, splitLines(base), form.newline)
    : splitLines(writeForm(base, plain));

  const edited = mixed
    ? withEndings(original, splitLines(draft), form.newline)
    : splitLines(writeForm(draft, plain));

  const originalLines = new Set(original);
  const regions = diff3MergeRegions(edited, original, current);

  for (const region of regions) {
    if (region.stable) {
      parts.push(joinText(region.bufferContent));
      continue;
    }

    const { aContent, bContent, oContent, oStart } = region;

    const mine = joinText(aContent);
    const theirs = joinText(bContent);

    if (mine === theirs) {
      parts.push(mine);
      continue;
    }

    const edits = [...diffIndices(oContent, aContent), ...diffIndices(oContent, bContent)];

    const replacements = edits.every(
      ({ buffer1, buffer2, buffer2Content }) =>
        buffer1[1] === buffer2[1] && !buffer2Content.some((line) => originalLines.has(line)),
    );

    if (replacements) {
      let conflictStart = 0;

      for (let index = 0; index <= oContent.length; index++) {
        const originalLine = oContent[index];
        const draftLine = aContent[index];
        const latestLine = bContent[index];

        if (draftLine !== originalLine && latestLine !== originalLine && draftLine !== latestLine) {
          continue;
        }

        if (index > conflictStart) {
          parts.push({
            line: oStart + conflictStart + 1,
            original: joinText(oContent.slice(conflictStart, index)),
            draft: joinText(aContent.slice(conflictStart, index)),
            latest: joinText(bContent.slice(conflictStart, index)),
          });
        }

        const same = draftLine === originalLine ? latestLine : draftLine;

        if (same !== undefined) {
          parts.push(same);
        }

        conflictStart = index + 1;
      }

      continue;
    }

    parts.push({ line: oStart + 1, original: joinText(oContent), draft: mine, latest: theirs });
  }

  return parts;
}
