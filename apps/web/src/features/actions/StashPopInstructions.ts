import type { Html } from "effect/ui/html";

export function StashPopInstructions<M>(
  h: Html.H<M>,
  { path, branch }: { path: string; branch: string | null },
) {
  return h.span(
    "To bring them back, check out ",
    branch === null ? "the same commit" : h.span.class("font-mono break-all").children(branch),
    " in ",
    h.span.class("font-mono break-all").children(path),
    ", find FleetFrog's stash for this in ",
    h.code.class("font-mono").children("git stash list"),
    ", and run ",
    h.code.class("font-mono").children("git stash pop --index 'stash@{n}'"),
    " with its number.",
  );
}
