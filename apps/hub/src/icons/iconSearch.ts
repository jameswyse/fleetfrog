import { Array as Arrays } from "effect";

import { devices } from "@fleetfrog/protocol/domain/iconCatalogue";
import { logos, searchLogos } from "@fleetfrog/protocol/domain/logoSearch";

function distance(input: string, word: string) {
  const row = Array.from({ length: word.length + 1 }, (_, i) => i);

  for (const letter of input) {
    let diagonal = Arrays.getUnsafe(row, 0);
    row[0] = diagonal + 1;

    for (let i = 1; i <= word.length; i++) {
      const above = Arrays.getUnsafe(row, i);
      row[i] = Math.min(
        above + 1,
        Arrays.getUnsafe(row, i - 1) + 1,
        diagonal + Number(letter !== word[i - 1]),
      );
      diagonal = above;
    }
  }

  return Arrays.getUnsafe(row, word.length);
}

const hardware = Object.entries(devices).map(([name, label]) => ({ name, label }));

type Choice = { readonly name: string; readonly label: string };

function closest(query: string, choices: ReadonlyArray<Choice>, limit = Infinity) {
  return choices
    .values()
    .map((choice) => ({ ...choice, score: distance(query, choice.name) }))
    .filter(({ score }) => score <= limit)
    .toArray()
    .toSorted((a, b) => a.score - b.score)
    .slice(0, 3);
}

export function iconMatches(query: string) {
  const needle = query.trim().toLowerCase();

  const devicesFound = hardware.filter(
    ({ name, label }) =>
      name.includes(needle) || label.toLowerCase().includes(needle) || needle === "devices",
  );

  const logosFound = searchLogos(needle);
  const typo = needle.replaceAll(" ", "-");
  const suggest = !logosFound.length && !devicesFound.length && /^[a-z0-9-]{3,64}$/u.test(typo);
  const limit = needle.length >= 5 ? 2 : 1;
  const marks = suggest ? closest(typo, logos, limit) : logosFound.slice(0, 20);
  const machines = suggest ? closest(typo, hardware, limit) : devicesFound;

  const current = Object.fromEntries([
    ...marks.map(({ name, label }) => ["logo:" + name, label] as const),
    ...machines.map(({ name, label }) => ["device:" + name, label] as const),
  ]);

  const help =
    logosFound.length > marks.length
      ? `Showing ${marks.length} of ${logosFound.length} logos. Try a more specific name.`
      : suggest && (marks.length || machines.length)
        ? "No exact match. These names are similar."
        : "Find logos and devices by name or category.";

  return { current, help };
}

export function unknownIcon(key: string) {
  const [kind = "", query = ""] = key.split(":");
  const choices = kind === "logo" ? logos : hardware;
  const similar = closest(query, choices).map(({ name }) => kind + ":" + name);

  return `Unknown ${kind}. Try ${similar.join(", ")}. Find more with actions-list (area icons) or fleetfrog settings icons --target ${query}.`;
}
