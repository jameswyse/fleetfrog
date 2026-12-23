import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { RecordTarget } from "@fleetfrog/protocol/projects";

import { refused } from "./recordFields.ts";
import { ReadRecords, recordsOf } from "./recordQueries.ts";

export const recordChange = {
  recordId: RecordTarget.fields.recordId,
  operation: Schema.Literals(["ConfirmRecord", "DeleteRecord"]),
};

export const RecordOutcome = Schema.Struct({
  announcement: Schema.String,
  error: Schema.NullOr(Schema.String),
});

export class ChangeRecord extends Command.Service<ChangeRecord>()("Projects/changeRecord", {
  args: { ...recordsOf, ...recordChange },
  success: RecordOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, operation, ...target }) =>
          api
            .write(owner, (connection) => connection.request((client) => client(operation, target)))
            .pipe(
              Effect.match({
                onSuccess: () => ({
                  announcement:
                    operation === "ConfirmRecord" ? "Result confirmed." : "Record deleted.",
                  error: null,
                }),
                onFailure: (error) => ({
                  announcement: "",
                  error:
                    error._tag === "Denied"
                      ? refused
                      : error._tag === "Conflict"
                        ? "This record changed. Review the latest records and try again."
                        : "Could not save the change. Check your connection and try again.",
                }),
              }),
              Effect.tap(() => ReadRecords.invalidate()),
            ),
    ),
  );
}
