import type { ClientLabel } from "@fleetfrog/protocol/dashboard/clientGrants";

const emojiOrUnseen =
  /(\p{RGI_Emoji})|[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/gv;

const blank = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/gu;
const longestLabel = 100;

export const showUnseen = (text: string) =>
  text.replaceAll(emojiOrUnseen, (_found, emoji?: string) => emoji ?? "\u{FFFD}");

export function shownClient(label: typeof ClientLabel.Type | null) {
  const shown = label?.replaceAll(blank, "").trim().slice(0, longestLabel);

  return shown || null;
}
