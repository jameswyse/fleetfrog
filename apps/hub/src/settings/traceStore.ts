import { Context, Effect, Layer, Schema, SchemaGetter, Stream, SubscriptionRef } from "effect";

import { TraceSettings } from "@fleetfrog/protocol/domain/tracing";

import { TraceControl } from "../hubTracing.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class TraceStore extends Context.Service<
  TraceStore,
  StoredSettings<TraceSettings, TraceSettings>
>()("fleetfrog/TraceStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const control = yield* TraceControl;
      const receiver = control.receiverHash;

      const savedReceiver = Schema.String.pipe(
        Schema.decodeTo(TraceSettings, {
          decode: SchemaGetter.transform((saved) => ({ enabled: saved === receiver })),
          encode: SchemaGetter.transform(({ enabled }) => (enabled && receiver ? receiver : "")),
        }),
      );

      const store = yield* storedSettings<TraceSettings, TraceSettings>(
        "tracing_receiver_hash",
        savedReceiver,
        { enabled: false },
        (current, next) => (current.enabled === next.enabled ? null : { next, applied: next }),
      );

      if (receiver !== null) {
        yield* SubscriptionRef.changes(store.settings).pipe(
          Stream.runForEach(({ enabled }) => control.set(enabled)),
          Effect.forkScoped,
        );
      }

      return store;
    }),
  );
}
