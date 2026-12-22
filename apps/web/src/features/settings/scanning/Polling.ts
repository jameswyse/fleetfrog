import { Effect, Layer, Schema, Semaphore, Stream, Struct, SubscriptionRef } from "effect";
import { Command, Query } from "effect/ui";

import { Hub, requestError, WriteRejected } from "#/rpc/Hub.ts";
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";

import { saveFailure, SaveState } from "../SaveState.ts";

export const Name = Schema.Literals(Struct.keys(PollingSettings.fields));

const Change = Schema.Struct({ name: Name, seconds: Schema.Int });
type Change = typeof Change.Type;

export const IntervalsState = Schema.Struct({ polling: PollingSettings, state: SaveState });
export class CurrentPolling extends Query.StreamService<CurrentPolling>()("web/CurrentPolling", {
  args: {},
  success: Schema.NullOr(IntervalsState),
}) {}
export class SavePolling extends Command.Service<SavePolling>()("web/SavePolling", {
  args: Change.fields,
}) {}

interface Edit {
  readonly change: Change;
  readonly stage: "Queued" | "Sending" | "Reported" | "Saved";
}

interface State {
  readonly connected: boolean;
  readonly reported: PollingSettings | null;
  readonly edits: ReadonlyArray<Edit>;
  readonly status: SaveState;
}

const nothingReported: State = {
  connected: false,
  reported: null,
  edits: [],
  status: SaveState.Idle(),
};

const isSaved = ({ stage }: Edit) => stage === "Saved";

function shown({ reported, edits, status }: State) {
  if (reported === null) {
    return null;
  }

  const polling = { ...reported };

  for (const { change } of edits) {
    polling[change.name] = change.seconds;
  }

  return { polling, state: status };
}

function report(state: State, next: PollingSettings, connected: boolean): State {
  const { reported, edits } = state;

  return {
    ...state,
    connected,
    reported: next,
    edits: edits.flatMap((edit, index): ReadonlyArray<Edit> => {
      const { change, stage } = edit;
      const unchanged = reported?.[change.name] === next[change.name];

      const match = edits.findLastIndex(
        (other) =>
          isSaved(other) &&
          other.change.name === change.name &&
          other.change.seconds === next[change.name],
      );

      if (stage === "Saved") {
        return connected && (match < 0 ? unchanged : index > match) ? [edit] : [];
      }

      const settled =
        !connected || (!unchanged && match < 0 && next[change.name] === change.seconds);

      return [stage === "Sending" && settled ? { change, stage: "Reported" } : edit];
    }),
  };
}

function saved(state: State, change: Change): State {
  const edits = state.edits.flatMap((edit): ReadonlyArray<Edit> => {
    if (edit.change !== change) {
      return [edit];
    }

    return edit.stage === "Reported" ? [] : [{ change, stage: "Saved" }];
  });

  return {
    ...state,
    edits,
    status: edits.every(isSaved) ? SaveState.Saved() : SaveState.Saving(),
  };
}

export const pollingLayer = Layer.unwrap(
  Effect.gen(function* () {
    const hub = yield* Hub;
    const lock = yield* Semaphore.make(1);
    const state = yield* SubscriptionRef.make(nothingReported);

    yield* hub.fleet.pipe(
      Stream.runForEach(({ snapshot, status }) =>
        SubscriptionRef.update(state, (current) =>
          snapshot === null
            ? nothingReported
            : report(current, snapshot.fleet.polling, status === "Live"),
        ),
      ),
      Effect.forkScoped,
    );

    const persist = Effect.fn("Polling.persist")(function* (change: Change) {
      const isThis = (edit: Edit) => edit.change === change;

      const updateWhilePending = (next: (state: State) => State) =>
        SubscriptionRef.update(state, (current) =>
          current.edits.some(isThis) ? next(current) : current,
        );

      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        edits: [...current.edits, { change, stage: "Queued" as const }],
        status: SaveState.Saving(),
      }));

      yield* hub
        .write((client) =>
          Effect.gen(function* () {
            const { connected, edits } = yield* SubscriptionRef.get(state);

            if (!edits.some(isThis)) {
              return undefined;
            }

            if (!connected) {
              return yield* new WriteRejected("Disconnected");
            }

            yield* updateWhilePending((current) => ({
              ...current,
              edits: current.edits.map((edit) =>
                isThis(edit) ? { change, stage: "Sending" } : edit,
              ),
            }));

            return yield* client.UpdatePolling({ patch: { [change.name]: change.seconds } }).pipe(
              Effect.tap(() => updateWhilePending((current) => saved(current, change))),
              Effect.tapCause((cause) =>
                updateWhilePending((current) => ({
                  ...current,
                  edits: current.edits.filter(isSaved),
                  status: saveFailure(requestError(cause)),
                })),
              ),
            );
          }).pipe(lock.withPermits(1)),
        )
        .pipe(
          Effect.catch((failure) =>
            updateWhilePending((current) => ({
              ...current,
              edits: current.edits.filter((edit) => !isThis(edit)),
              status: saveFailure(failure),
            })),
          ),
        );
    });

    return Layer.merge(
      CurrentPolling.toLayer(() =>
        SubscriptionRef.changes(state).pipe(Stream.map(shown), Stream.changes),
      ),
      SavePolling.toLayer(persist),
    );
  }),
);
