import type { Html } from "effect/ui/html";

export function plainClick<M>(message: M) {
  return ({ button, shift, ctrl, alt, meta }: Html.PointerPayload) =>
    button === 0 && !shift && !ctrl && !alt && !meta ? message : undefined;
}
