import { wordsIn } from "@fleetfrog/protocol/domain/wordsIn";

import type { Place } from "./places.ts";

const scores = { word: 10, start: 8, inside: 6, related: 4, typo: 3, relatedTypo: 1 } as const;
const wholeName = 6;
const nameStart = 4;
const shortName = 2;

const squash = (words: ReadonlyArray<string>) => words.join("");

const isLong = (word: string) => word.length >= 4;

function allowedTypos(word: string) {
  if (!isLong(word)) {
    return 0;
  }

  return word.length < 8 ? 1 : 2;
}

function typosToStartOf(name: string, word: string) {
  let earlier: ReadonlyArray<number> = [];
  let previous = Array.from({ length: name.length + 1 }, (_, at) => at);

  for (let i = 1; i <= word.length; i++) {
    const current = [i];

    for (let j = 1; j <= name.length; j++) {
      const swapped = i > 1 && j > 1 && word[i - 1] === name[j - 2] && word[i - 2] === name[j - 1];

      current.push(
        Math.min(
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + (word[i - 1] === name[j - 1] ? 0 : 1),
          swapped ? (earlier[j - 2] ?? 0) + 1 : Infinity,
        ),
      );
    }

    earlier = previous;
    previous = current;
  }

  return Math.min(...previous);
}

function isMistyped(name: string, word: string) {
  const startsAlike = name[0] === word[0] || (name[0] === word[1] && name[1] === word[0]);
  const allowed = allowedTypos(word);

  return startsAlike && allowed > 0 && typosToStartOf(name, word) <= allowed;
}

interface Text {
  readonly own: ReadonlyArray<string>;
  readonly joined: string;
  readonly related: ReadonlyArray<string>;
}

function scoreWord(word: string, { own, joined, related }: Text) {
  if (own.includes(word)) {
    return scores.word;
  }

  if (own.some((name) => name.startsWith(word))) {
    return scores.start;
  }

  if (joined.includes(word)) {
    return scores.inside;
  }

  if (related.some((name) => name === word || (isLong(word) && name.startsWith(word)))) {
    return scores.related;
  }

  if (own.some((name) => isMistyped(name, word))) {
    return scores.typo;
  }

  return related.some((name) => isMistyped(name, word)) ? scores.relatedTypo : null;
}

function scorePlace({ name, within, project, words }: Place, typed: ReadonlyArray<string>) {
  const own = wordsIn(name);

  const text = {
    own,
    joined: squash(own),
    related: wordsIn(`${within} ${project?.name ?? ""} ${words}`),
  };

  let total = 0;

  for (const word of typed) {
    const score = scoreWord(word, text);

    if (score === null) {
      return null;
    }

    total += score;
  }

  const whole = squash(typed);
  const beginning = text.joined === whole ? wholeName : nameStart;

  return (
    total / typed.length +
    (text.joined.startsWith(whole) ? beginning : 0) +
    shortName * Math.min(1, whole.length / Math.max(1, text.joined.length))
  );
}

export function rankPlaces(
  places: ReadonlyArray<Place>,
  text: string,
  visits: ReadonlyArray<string>,
): ReadonlyArray<Place> {
  const typed = wordsIn(text);

  if (typed.length === 0) {
    return [];
  }

  const visitedAt = new Map(visits.map((key, at) => [key, at]));

  return places
    .flatMap((place) => {
      const score = scorePlace(place, typed);

      return score === null
        ? []
        : [{ place, score, visited: visitedAt.get(place.key) ?? visits.length }];
    })
    .toSorted((a, b) => b.score - a.score || a.visited - b.visited)
    .map(({ place }) => place);
}
