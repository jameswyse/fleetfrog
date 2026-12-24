import { promptParts, type PromptPart } from "./promptParts.ts";

const ownWords = /^(?:user|human)[-_](?:input|message|prompt|query|request)$/i;

export const holdsOwnWords = (name: string) => ownWords.test(name);

const anyOwnWords = (parts: ReadonlyArray<PromptPart>): boolean =>
  parts.some((part) =>
    part.kind === "tagged" ? holdsOwnWords(part.name) && anyOwnWords(part.parts) : true,
  );

export function reachesPersonWords(prompt: string, { cut }: { readonly cut: boolean }) {
  return anyOwnWords(promptParts(prompt, { cut }));
}

export function personWords(prompt: string, { cut }: { readonly cut: boolean }) {
  const parts = promptParts(prompt, { cut });

  if (parts.every(({ kind }) => kind !== "tagged")) {
    return prompt;
  }

  const wordsIn = (
    within: ReadonlyArray<PromptPart>,
    reads: (name: string) => boolean,
  ): ReadonlyArray<string> =>
    within.flatMap((part) => {
      if (part.kind !== "tagged") {
        return [prompt.slice(part.from, part.to)];
      }

      return reads(part.name) ? wordsIn(part.parts, reads) : [];
    });

  return (
    wordsIn(parts, holdsOwnWords).join("\n\n") || wordsIn(parts, () => true).join("\n\n") || prompt
  );
}
