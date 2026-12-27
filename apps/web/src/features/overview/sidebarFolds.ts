import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { viewCopy } from "../preferences/preferenceCopy.ts";
import { ungrouped } from "./overviewSections.ts";

const sidebar = {
  owner: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["machine", "project"]),
};

const FoldId = Schema.Union([Schema.Literal(ungrouped), Schema.String.check(Schema.isUUID())]);
export const FoldedGroups = Schema.Array(FoldId);

const storage = (kind: string, owner: string | null) =>
  viewCopy(`fleetfrog.folded.${kind}.${owner ?? "open"}`, FoldedGroups, []);

export const ReadFolds = Command.make("Sidebar/readFolds", { args: sidebar }, ({ owner, kind }) =>
  Effect.sync(() => storage(kind, owner).load()),
);

export const FoldChange = { id: FoldId, folded: Schema.Boolean };

export const SaveFold = Command.make(
  "Sidebar/saveFold",
  { args: { ...sidebar, ...FoldChange } },
  ({ owner, kind, id, folded }) =>
    Effect.sync(() => {
      const copy = storage(kind, owner);
      const others = copy.load().filter((group) => group !== id);

      copy.save(folded ? [...others, id] : others);
    }),
);
