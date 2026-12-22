import type { Html } from "effect/ui/html";

function split(body: string, phrase: string) {
  const text = body.toLowerCase();
  const wanted = phrase.toLowerCase();
  const parts: Array<{ readonly text: string; readonly found: boolean }> = [];
  let start = 0;

  if (wanted !== "" && text.length === body.length) {
    for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, start)) {
      parts.push({ text: body.slice(start, at), found: false });
      start = at + wanted.length;
      parts.push({ text: body.slice(at, start), found: true });
    }
  }

  return [...parts, { text: body.slice(start), found: false }];
}

const leadingContext = 16;

export function nearMatch(snippet: string, phrase: string) {
  const [before] = split(snippet, phrase);

  const matchAt = before?.text.length ?? 0;
  const cut = matchAt - leadingContext;

  if (cut <= 0 || matchAt === snippet.length) {
    return snippet;
  }

  const space = snippet.slice(cut, matchAt).search(/\s/);

  return "…" + snippet.slice(cut + space + 1);
}

export function highlighted<M>(h: Html.H<M>, body: string, phrase: string) {
  return split(body, phrase).map(({ text, found }, index) =>
    found
      ? h.mark
          .key(String(index))
          .class(
            "scroll-mt-48 scroll-mb-40 rounded-xs bg-changes-soft font-semibold text-changes lg:scroll-mt-32",
          )
          .children(text)
      : text,
  );
}
