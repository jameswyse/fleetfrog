import { Schema } from "effect";

import { ProjectAppearance } from "../dashboard/projectDirectory.ts";
import { Id, Name, Revision, link } from "./projectFields.ts";
import { reference } from "./projectReference.ts";

const command = { projectId: Id, commandId: Id };

const details = { ...command, name: Name, appearance: Schema.optionalKey(ProjectAppearance) };

export const ProjectCommand = Schema.TaggedUnion({
  Create: details,
  Rename: { ...details, revision: Revision },
  Delete: { ...command, revision: Revision },
  AddReference: { ...command, ...reference },
  EditReference: { ...command, ...reference, revision: Revision },
  RemoveReference: { ...command, linkId: Id, revision: Revision },
  OrderServices: { ...command, linkIds: Schema.Array(Id), revision: Revision },
  Link: { ...command, ...link },
  Correct: { ...command, ...link, revision: Revision },
  Unlink: { ...command, linkId: Id, revision: Revision },
});
export type ProjectCommand = typeof ProjectCommand.Type;

export const ProjectReceipt = Schema.Struct({
  ...command,
  revision: Revision,
  directoryRevision: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  status: Schema.Literals(["Saved", "Unchanged", "CatchingUp"]),
});
export type ProjectReceipt = typeof ProjectReceipt.Type;
