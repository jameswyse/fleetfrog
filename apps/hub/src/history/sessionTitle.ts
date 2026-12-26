import { excerpt, readRequest, sample } from "./sessionSummary.ts";

const enoughToRecognise = 40;

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const roleIntroduction = /^(?:act as|you are|you're)\s+(?:the|an?)\s+/i;
const appNotice = /^(?:\[T3 Code: [^\]\n]+\][ \t]*\r?\n\s*)+(?=\S)/;
const headingMarks = /^#{1,6}\s+/;
const link = /\[([^[\]\n]+)\]\([^()\s]+\)/g;
const bold = /(?<![\w*])\*\*(?=\S)([^*\n]+)(?<=\S)\*\*(?![\w*])/g;

function openingSentences(paragraph: string) {
  let opening = "";

  for (const { segment } of sentences.segment(paragraph)) {
    if (opening.length >= enoughToRecognise) {
      break;
    }

    opening += segment;
  }

  return opening.trim().replace(/(?<=[^\s.])\.$/, "");
}

function titleOf(text: string) {
  const request = text.replace(appNotice, "");
  const [opening = ""] = request.split(headingMarks.test(request) ? "\n" : /\n\s*\n/, 1);

  const words = opening
    .replace(headingMarks, "")
    .replace(link, "$1")
    .replace(bold, "$1")
    .replace(/\s+/g, " ")
    .trim();

  const work = words.replace(roleIntroduction, "");

  return excerpt(
    openingSentences(work === words ? words : work.replace(/^./u, (first) => first.toUpperCase())),
  );
}

export function givenTitle(title: string | null) {
  return title === null ? null : excerpt(sample(title));
}

interface Opening {
  readonly title: string | null;
  readonly sender: string | null;
  readonly message: string | null;
}

export function readOpening(prompts: readonly string[]): Opening {
  const requests = prompts.map(readRequest);

  return {
    sender: requests[0]?.sender ?? null,
    message: requests[0]?.message ?? null,
    title: requests.map(({ text }) => titleOf(text)).find((title) => title !== null) ?? null,
  };
}
