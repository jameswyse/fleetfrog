import { Schema } from "effect";

import { operation, requestResult } from "./operation.ts";

export const guide = operation(
  "guide",
  "read",
  [],
  "Read how to pick up a project where the last agent left it, and what to record, save or report when you finish. Read it once, before you first use FleetFrog in a session.",
  Schema.Struct({}),
  (client) => client("Guide", {}).pipe(requestResult),
);
