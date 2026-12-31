import { Schema } from "effect";

import { isStorableText } from "../domain/storableText.ts";

export const longestName = 255;
const longestExtension = 16;

export const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

const dotsOnly = /^\.{1,2}$/u;

const isAllowed = (name: string) => !/[/\\\p{Cc}]/u.test(name) && !dotsOnly.test(name);

export const LibraryName = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(longestName),
  isStorableText,
  Schema.makeFilter(isAllowed, { expected: "a name without slashes or line breaks" }),
);

export function extensionOf(path: string) {
  const extension = /[^/](?<extension>\.[^./\s]+)$/u.exec(path)?.groups?.extension ?? "";

  return extension.length <= longestExtension ? extension : "";
}

function shorten(stem: string, ending: string) {
  const room = longestName - ending.length;
  const cut = stem.slice(0, room);
  const whole = cut.isWellFormed() ? cut : cut.slice(0, -1);

  return whole.trimEnd() + ending;
}

export function nameFromTitle(title: string, path: string | null) {
  const allowed = title
    .replace(/[/\\]/gu, "-")
    .replace(/\p{Cc}+/gu, " ")
    .trim();

  const stem = allowed === "" || dotsOnly.test(allowed) ? "-" : allowed;
  const extension = path === null ? "" : extensionOf(path);

  return stem.length > extension.length && nameKey(stem).endsWith(nameKey(extension))
    ? shorten(stem, "")
    : shorten(stem, extension);
}

export function withExtensionOf(name: string, path: string) {
  const current = extensionOf(name);
  const next = extensionOf(path);

  return nameKey(current) === nameKey(next)
    ? name
    : shorten(name.slice(0, name.length - current.length), next);
}

export function freeName(
  name: string,
  {
    taken,
    folder,
    key = nameKey,
  }: {
    readonly taken: ReadonlySet<string>;
    readonly folder: boolean;
    readonly key?: (name: string) => string;
  },
) {
  const extension = folder ? "" : extensionOf(name);
  const stem = name.slice(0, name.length - extension.length);
  let free = name;

  for (let number = 2; taken.has(key(free)); number += 1) {
    free = shorten(stem, ` ${number}${extension}`);
  }

  return free;
}
