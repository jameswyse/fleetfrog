import type { Html } from "effect/ui/html";

export function PathText<M>(h: Html.H<M>, path: string) {
  return path.split("/").flatMap((part, i) => (i === 0 ? part : ["/", h.wbr, part]));
}
