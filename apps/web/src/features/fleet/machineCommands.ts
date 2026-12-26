import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { copyText } from "#/ui/copyText.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

export const machineOutcomes = {
  RescanAccepted: {},
  RescanFailed: { message: Schema.String },
  CopyFinished: { command: Schema.String, copied: Schema.Boolean },
};

const Outcome = UiSchema.TaggedEnum(machineOutcomes);

export class Rescan extends Command.Service<Rescan>()("web/Rescan", {
  args: { machineId: MachineId },
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) => client.Refresh({ target: { _tag: "Machine", machineId } }), {
              task: "rescan",
            })
            .pipe(
              Effect.match({
                onFailure: (error) =>
                  Outcome.RescanFailed({
                    message:
                      error._tag === "HubRequestUnconfirmed"
                        ? error.message
                        : "Couldn't start a rescan. " + error.message,
                  }),
                onSuccess: () => Outcome.RescanAccepted(),
              }),
            ),
    ),
  );
}

export const copySshCommand = Command.make(
  "web/CopySshCommand",
  { args: { command: Schema.String } },
  ({ command }) =>
    Effect.map(copyText(command), (copied) => Outcome.CopyFinished({ command, copied })),
);
