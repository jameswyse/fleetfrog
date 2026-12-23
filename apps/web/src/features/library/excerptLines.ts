export type ExcerptLine =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "task"; readonly text: string; readonly done: boolean }
  | { readonly kind: "text"; readonly text: string };

const shownLines = 9;

export function excerptLines(excerpt: string): ReadonlyArray<ExcerptLine> {
  return excerpt
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(?:`{3}|~{3}|[-*_]{3,}$)/u.test(line))
    .slice(0, shownLines)
    .map((line): ExcerptLine => {
      const heading = /^#{1,6}\s+(.+)$/u.exec(line)?.[1];

      if (heading !== undefined) {
        return { kind: "heading", text: heading };
      }

      const task = /^(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+)$/u.exec(line);

      return task?.[2] === undefined
        ? { kind: "text", text: line }
        : { kind: "task", text: task[2], done: task[1] !== " " };
    });
}
