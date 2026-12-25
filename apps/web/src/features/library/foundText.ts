import { searchWords } from "@fleetfrog/protocol/library/searchWords";

import { highlighted, nearMatch } from "../sessions/highlighted.ts";
import { excerptLines } from "./excerptLines.ts";

import type { Html } from "effect/ui/html";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

const wantedIn = (typed: string) => (typed === "" ? [] : [typed, ...searchWords(typed)]);

export const foundTitle = <M>(h: Html.H<M>, { title }: LibraryListing, typed: string) =>
  highlighted(h, title, wantedIn(typed));

export const matchId = ({ item }: LibraryListing) => "match-" + item;

export function matchNote<M>(h: Html.H<M>, item: LibraryListing, typed: string) {
  if (item.match === undefined || typed === "") {
    return false;
  }

  const { path, line } = item.match;
  const wanted = wantedIn(typed);
  const shown = line === null ? path : (excerptLines(line)[0]?.text ?? line);

  return h.span
    .key("match")
    .attrs({ id: matchId(item), dir: "auto" })
    .class("block truncate text-[0.8125rem] leading-snug text-ink-muted max-xs:line-clamp-2")
    .children(highlighted(h, nearMatch(shown, wanted), wanted));
}
