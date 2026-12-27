import type { ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";

const unseen = /[\p{C}\p{Zl}\p{Zp}]/gu;
const longestLabel = 100;

export const showUnseen = (text: string) => text.replaceAll(unseen, "\u{FFFD}");

export function shownClient(label: typeof ClientLabel.Type | null) {
  const shown = label?.replaceAll(unseen, "").trim().slice(0, longestLabel);

  return shown || null;
}
