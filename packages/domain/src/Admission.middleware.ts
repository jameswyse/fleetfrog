import { RpcMiddleware } from "effect/rpc";

import type { AdmissionRevision } from "./AdmissionRevision.context.ts";

export class Admission extends RpcMiddleware.Service<Admission, { provides: AdmissionRevision }>()(
  "Projects/Admission",
) {}
