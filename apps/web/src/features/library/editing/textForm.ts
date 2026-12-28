const byteOrderMark = "\uFEFF";

type TextForm = ReturnType<typeof readForm>["form"];

export function readForm(source: string) {
  const marked = source.startsWith(byteOrderMark);
  const breaks = source.match(/\r\n?|\n/gu) ?? [];
  const windows = breaks.filter((newline) => newline === "\r\n").length;

  return {
    text: (marked ? source.slice(1) : source).replace(/\r\n?/gu, "\n"),
    form: {
      marked,
      newline:
        windows > breaks.length / 2
          ? "\r\n"
          : breaks[0] === "\r" && !source.includes("\n")
            ? "\r"
            : "\n",
    },
  };
}

export const writeForm = (text: string, { marked, newline }: TextForm) =>
  (marked ? byteOrderMark : "") + text.replaceAll("\n", newline);

export function joinText(parts: readonly string[]) {
  let text = "";
  let carriageReturn = false;

  for (const part of parts) {
    if (part === "") {
      continue;
    }

    if (carriageReturn && part.startsWith("\n")) {
      text += "\r";
    }

    text += part;
    carriageReturn = part.endsWith("\r");
  }

  return text;
}
