import { promptParts, type PromptPart } from "./promptParts.ts";

const ownWords = /^(?:user|human)[-_](?:input|message|prompt|query|request)$/i;

export const holdsOwnWords = (name: string) => ownWords.test(name);

export function personWords(prompt: string) {
  const parts = promptParts(prompt, { cut: true });

  if (parts.every(({ kind }) => kind !== "tagged")) {
    return prompt;
  }

  const wordsIn = (within: ReadonlyArray<PromptPart>): ReadonlyArray<string> =>
    within.flatMap((part) => {
      if (part.kind !== "tagged") {
        return [prompt.slice(part.from, part.to)];
      }

      return holdsOwnWords(part.name) ? wordsIn(part.parts) : [];
    });

  return wordsIn(parts).join("\n\n") || prompt;
}
