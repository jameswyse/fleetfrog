import { Schema } from "effect";

import { ShownFile } from "@fleetfrog/protocol/library/shownItem";

export const PreviewFile = Schema.Struct({
  ...ShownFile.fields,
  address: Schema.String,
  version: Schema.Int,
});
export type PreviewFile = typeof PreviewFile.Type;
