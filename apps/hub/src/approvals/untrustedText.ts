import type { ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";

const unseen = /[\p{C}\p{Zl}\p{Zp}\u{2800}]/gu;
const blank = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/gu;
const longestLabel = 100;

export const showUnseen = (text: string) => text.replaceAll(unseen, "\u{FFFD}");

export function shownClient(label: typeof ClientLabel.Type | null) {
  const shown = label?.replaceAll(blank, "").trim().slice(0, longestLabel);

  return shown || null;
}

export function distinguishingPrefix(id: string, matching: ReadonlyArray<{ readonly id: string }>) {
  const others = matching.filter((g) => g.id !== id);

  if (!others.length) {
    return undefined;
  }

  let length = 4;

  while (others.some((g) => g.id.slice(0, length) === id.slice(0, length))) {
    length++;
  }

  return id.slice(0, length);
}
