import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";

const markup = /(<!--|-->|<\/?[a-z][^<>]*>)/iu;
const tagName = /^<(\/?)([a-z][a-z\d]*)/iu;

const inline =
  /^(?:a|abbr|b|bdi|bdo|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)$/u;

const unseen = new Set(["script", "style", "template"]);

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

const readable = (text: string) => text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]+);/giu, character);

function seenIn(html: string) {
  const seen: string[] = [];
  let hiddenBy: string | null = null;

  for (const piece of html.split(markup)) {
    const [, closing, tag] = tagName.exec(piece) ?? [];
    const name = tag?.toLowerCase() ?? piece;

    if (hiddenBy !== null) {
      hiddenBy = hiddenBy === (closing === "/" ? name : piece) ? null : hiddenBy;
    } else if (piece === "<!--") {
      hiddenBy = "-->";
    } else if (tag === undefined) {
      seen.push(readable(piece).replace(/\s+/gu, " "));
    } else if (closing === "" && unseen.has(name)) {
      hiddenBy = name;
    } else if (!inline.test(name)) {
      seen.push("\n");
    }
  }

  return seen.join("");
}

export const visibleText = (path: string, body: string | null) =>
  body !== null && mediaTypeOf(path) === "text/html"
    ? seenIn(body)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .join("\n")
    : null;
