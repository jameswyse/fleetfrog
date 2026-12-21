import { Effect, Exit, Layer, Schema, Semaphore, Stream, Struct, SubscriptionRef } from "effect";
import { Command, Query } from "effect/ui";

import { unreachable } from "#/rpc/dashboardClient.ts";
import { Hub, requestError } from "#/rpc/Hub.ts";
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";

import { afterReport, latest } from "../submittedValues.ts";
import { saveFailure, SaveState } from "../useAutoSave.ts";

export const Name = Schema.Literals(Struct.keys(PollingSettings.fields));

const Edit = Schema.Struct({ name: Name, seconds: Schema.Int });
export const IntervalsState = Schema.Struct({ polling: PollingSettings, state: SaveState });
export class CurrentPolling extends Query.StreamService<CurrentPolling>()("web/CurrentPolling", {
  args: {},
  success: Schema.NullOr(IntervalsState),
}) {}
export class SavePolling extends Command.Service<SavePolling>()("web/SavePolling", {
  args: Edit.fields,
}) {}

export const pollingLayer = Layer.unwrap(
  Effect.gen(function* () {
    const hub = yield* Hub;
    const lock = yield* Semaphore.make(1);
    const state = yield* SubscriptionRef.make<typeof IntervalsState.Type | null>(null);
    const pending = new Set<typeof Edit.Type>();
    const confirmed = new Map<keyof PollingSettings, readonly number[]>();
    let awaitingReport: typeof Edit.Type | null = null;
    let connected = false;
    let reported: PollingSettings | null = null;
    let status: SaveState = SaveState.Idle();

    function accepted(base: PollingSettings) {
      const result = { ...base };

      for (const [name, values] of confirmed) {
        result[name] = latest(values, base[name]);
      }

      return result;
    }

    function publish() {
      if (!reported) {
        return SubscriptionRef.set(state, null);
      }

      const polling = accepted(reported);

      for (const edit of pending) {
        polling[edit.name] = edit.seconds;
      }

      return SubscriptionRef.set(state, { polling, state: status });
    }

    yield* hub.fleet.pipe(
      Stream.runForEach(({ snapshot, status: connection }) => {
        const next = snapshot?.fleet.polling ?? null;
        connected = connection === "Live";

        if (!connected || next === null) {
          awaitingReport = null;
          confirmed.clear();

          if (next === null) {
            pending.clear();
            status = SaveState.Idle();
          }
        } else {
          if (awaitingReport) {
            const { name, seconds } = awaitingReport;

            if (
              next[name] === seconds &&
              reported?.[name] !== seconds &&
              !confirmed.get(name)?.includes(seconds)
            ) {
              awaitingReport = null;
            }
          }

          for (const [name, values] of confirmed) {
            confirmed.set(
              name,
              afterReport(values, next[name], {
                unchanged: reported?.[name] === next[name],
                pending: 0,
              }),
            );
          }
        }

        reported = next;

        return publish();
      }),
      Effect.forkScoped,
    );

    const persist = Effect.fn("Polling.persist")(function* (edit: typeof Edit.Type) {
      pending.add(edit);
      status = SaveState.Saving();
      yield* hub
        .write((client) =>
          Effect.gen(function* () {
            yield* publish();
            yield* lock.withPermit(
              Effect.gen(function* () {
                if (!pending.has(edit) || reported === null) {
                  return yield* Effect.void;
                }

                if (!connected) {
                  return yield* Effect.fail(unreachable);
                }

                const { name, seconds } = edit;
                const polling = { ...accepted(reported), [name]: seconds };
                awaitingReport = edit;
                const result = yield* Effect.exit(client.UpdatePolling({ polling }));
                const unreported = awaitingReport === edit;
                awaitingReport = null;

                if (pending.delete(edit)) {
                  if (Exit.isSuccess(result)) {
                    if (unreported) {
                      confirmed.set(name, [...(confirmed.get(name) ?? []), seconds]);
                    }

                    status = pending.size > 0 ? SaveState.Saving() : SaveState.Saved();
                  } else {
                    pending.clear();
                    status = saveFailure(requestError(result.cause));
                  }

                  yield* publish();
                }

                return yield* result;
              }),
            );
          }),
        )
        .pipe(
          Effect.catch((error) => {
            if (!pending.delete(edit)) {
              return Effect.void;
            }

            status = saveFailure(error);

            return publish();
          }),
        );
    });

    return Layer.merge(
      CurrentPolling.toLayer(() => SubscriptionRef.changes(state)),
      SavePolling.toLayer(persist),
    );
  }),
);
