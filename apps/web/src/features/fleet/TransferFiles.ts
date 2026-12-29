import { Effect, Schedule, Schema } from "effect";
import { Command } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { FileRequest, FileResult } from "@fleetfrog/protocol/domain/fileTransfer";

export class TransferFiles extends Command.Service<TransferFiles>()("Fleet/transferFiles", {
  args: { owner: Schema.String, request: FileRequest, poll: Schema.Boolean },
  success: FileResult,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, request, poll }) =>
          api
            .request(owner, (client) => client("TransferFiles", { request }))
            .pipe(
              Effect.delay(poll ? "1 second" : "0 seconds"),
              Effect.catchTag("Denied", () =>
                Effect.succeed(
                  FileResult.cases.Failed.make({
                    message: "Sign in as an administrator to send files.",
                  }),
                ),
              ),
              Effect.retry({
                times: request._tag === "Status" || request._tag === "Cancel" ? 2 : 0,
                schedule: Schedule.spaced("2 seconds"),
              }),
              Effect.orElseSucceed(() =>
                FileResult.cases.Failed.make({ message: "Couldn't reach the hub. Try again." }),
              ),
            ),
    ),
  );
}
