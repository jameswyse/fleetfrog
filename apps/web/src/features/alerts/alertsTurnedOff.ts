import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";

import { Hub, HubRequestError, watchResult } from "#/rpc/Hub.ts";
import { AlertSwitch, AlertTurnedOff } from "@fleetfrog/protocol/domain/alert";

export class LiveAlertsTurnedOff extends Query.StreamService<LiveAlertsTurnedOff>()(
  "web/LiveAlertsTurnedOff",
  { args: {}, success: watchResult(Schema.Array(AlertTurnedOff)) },
) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchAlertsTurnedOff())),
  );
}

export const turnedOffQuery = { query: LiveAlertsTurnedOff, args: () => ({}) };

const switched = (
  turnedOff: ReadonlyArray<AlertTurnedOff>,
  { on, ...key }: AlertSwitch,
): ReadonlyArray<AlertTurnedOff> => {
  const others = turnedOff.filter(
    ({ condition, subject }) => condition !== key.condition || subject !== key.subject,
  );

  return on ? others : [...others, { ...key, title: null, machineId: null }];
};

export class SwitchAlert extends Command.Service<SwitchAlert>()("web/SwitchAlert", {
  args: AlertSwitch.fields,
  success: Schema.Void,
  error: HubRequestError,
  optimistic: (change) => [
    LiveAlertsTurnedOff.patch({}, (result) =>
      result._tag === "Ready" ? { ...result, value: switched(result.value, change) } : result,
    ),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (change) => hub.write((client) => client.SwitchAlert(change))),
  );
}
