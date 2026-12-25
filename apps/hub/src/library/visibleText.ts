import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";

const markup =
  /<!--(?:-?>|[^]*?(?:--!?>|$))|<(?<unseen>script|style|template)(?![\w-])[^]*?(?:<\/\k<unseen>(?![\w-])[^>]*>?|$)|<[!?][^>]*>?|<\/?(?<name>[a-z][^\s/>]*)(?:[^>=]+|=\s*(?:"[^"]*"?|'[^']*'?)|=)*>?/giu;

const inline =
  /^(?:a|abbr|b|bdi|bdo|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)$/iu;

const entities = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["hellip", "…"],
  ["ldquo", "“"],
  ["lsquo", "‘"],
  ["lt", "<"],
  ["mdash", "—"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["quot", '"'],
  ["rdquo", "”"],
  ["rsquo", "’"],
]);

const largestCharacter = 0x10ffff;
const surrogate = /\p{Surrogate}/u;

function character(entity: string, name: string) {
  if (!name.startsWith("#")) {
    return entities.get(name) ?? entity;
  }

  const code = Number(/^#x/iu.test(name) ? `0x${name.slice(2)}` : name.slice(1));
  const named = code > 0 && code <= largestCharacter ? String.fromCodePoint(code) : entity;

  return surrogate.test(named) ? entity : named;
}

const seenIn = (html: string) =>
  html
    .replace(/\s+/gu, " ")
    .replace(markup, (_, _unseen: string | undefined, name: string | undefined) =>
      name === undefined || inline.test(name) ? "" : "\n",
    )
    .replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]+);/giu, character)
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => line !== "")
    .join("\n");

export const visibleText = (path: string, body: string | null) =>
  body !== null && mediaTypeOf(path) === "text/html" ? seenIn(body) : null;
