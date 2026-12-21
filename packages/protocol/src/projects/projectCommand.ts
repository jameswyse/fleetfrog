import { Schema } from "effect";

import { Id, Name, Revision, link } from "./projectFields.ts";
import { reference } from "./projectReference.ts";

const command = { projectId: Id, commandId: Id };

export const ProjectCommand = Schema.TaggedUnion({
  Create: { ...command, name: Name },
  Rename: { ...command, name: Name, revision: Revision },
  Delete: { ...command, revision: Revision },
  AddReference: { ...command, ...reference },
  EditReference: { ...command, ...reference, revision: Revision },
  RemoveReference: { ...command, linkId: Id, revision: Revision },
  Link: { ...command, ...link },
  Correct: { ...command, ...link, revision: Revision },
  Unlink: { ...command, linkId: Id, revision: Revision },
});
export type ProjectCommand = typeof ProjectCommand.Type;

export const ProjectReceipt = Schema.Struct({
  ...command,
  revision: Revision,
  status: Schema.Literals(["Saved", "Unchanged", "CatchingUp"]),
});
export type ProjectReceipt = typeof ProjectReceipt.Type;
