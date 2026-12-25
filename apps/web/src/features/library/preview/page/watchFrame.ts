import { Stream } from "effect";
import { Mount } from "effect/ui";

export const watchFrame = Mount.makeStream("WatchFrame", { args: {} }, (frame: HTMLElement) =>
  Stream.fromEventListener<SecurityPolicyViolationEvent>(
    frame.ownerDocument,
    "securitypolicyviolation",
  ).pipe(
    Stream.filter(({ effectiveDirective }) => effectiveDirective === "frame-src"),
    Stream.map(() => undefined),
  ),
);
