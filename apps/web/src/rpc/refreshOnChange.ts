import { Effect, FiberMap, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";

import { Hub } from "./Hub.ts";
import { OwnerClient } from "./OwnerClient.ts";
import { whileVisible } from "./tabVisible.ts";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";

export const refreshOnChange = Layer.effectDiscard(
  Effect.gen(function* () {
    const { watch } = yield* Hub;
    const { idle } = yield* OwnerClient;

    const refreshes = Stream.unwrap(
      Effect.gen(function* () {
        const refreshing = yield* FiberMap.make<ChangeTopic>();

        const refresh = (topic: ChangeTopic) =>
          FiberMap.run(
            refreshing,
            topic,
            idle.pipe(Effect.andThen(Reactivity.invalidate([topic]))),
            { onlyIfMissing: true },
          );

        return watch((rpc) => rpc.WatchChanges()).pipe(
          Stream.tap((notice) =>
            notice._tag === "Ready"
              ? Effect.forEach(notice.value, refresh, { discard: true })
              : Effect.void,
          ),
        );
      }),
    );

    yield* whileVisible(refreshes).pipe(Stream.runDrain, Effect.forkScoped);
  }),
);
