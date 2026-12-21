import { Context } from "effect";

export const RequestTrace = Context.Reference<"rename" | "history" | null>(
  "fleetfrog/RequestTrace",
  { defaultValue: () => null },
);
