import { Schema } from "effect";

const byteOrderMark = "\uFEFF";

export const TextForm = Schema.Struct({ marked: Schema.Boolean, newline: Schema.String });
type TextForm = typeof TextForm.Type;

export function readForm(source: string) {
  const marked = source.startsWith(byteOrderMark);
  const breaks = source.match(/\r\n?|\n/gu) ?? [];
  const windows = breaks.filter((newline) => newline === "\r\n").length;

  return {
    text: (marked ? source.slice(1) : source).replace(/\r\n?/gu, "\n"),
    form: { marked, newline: windows > breaks.length / 2 ? "\r\n" : "\n" },
  };
}

export const writeForm = (text: string, { marked, newline }: TextForm) =>
  (marked ? byteOrderMark : "") + text.replaceAll("\n", newline);
