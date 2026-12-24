import { Duration, Effect, Latch, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub } from "./Hub.ts";
import { OwnerClient } from "./OwnerClient.ts";
import { whileVisible } from "./tabVisible.ts";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";

const restPerRefresh = 20;
const longestRest = Duration.seconds(15);

export const refreshOnChange = Layer.effectDiscard(
  Effect.gen(function* () {
    const { watch } = yield* Hub;
    const { idle } = yield* OwnerClient;
    const visibility = yield* Query.Visibility;
    const changed = new Set<ChangeTopic>();
    const waiting = yield* Latch.make(false);

    const takeChanged = Effect.sync(() => {
      const topics = [...changed];
      changed.clear();
      waiting.closeUnsafe();

      return visibility.get() ? topics : [];
    });

    const refresh = Effect.gen(function* () {
      yield* waiting.await;
      yield* idle;
      const topics = yield* takeChanged;

      if (topics.length === 0) {
        return;
      }

      const [took] = yield* Reactivity.invalidate(topics).pipe(Effect.andThen(idle), Effect.timed);

      yield* Effect.sleep(Duration.min(Duration.times(took, restPerRefresh), longestRest));
    });

    yield* whileVisible(watch((rpc) => rpc.WatchChanges())).pipe(
      Stream.runForEach((notice) =>
        Effect.sync(() => {
          if (notice._tag === "Ready") {
            notice.value.forEach((topic) => changed.add(topic));
            waiting.openUnsafe();
          }
        }),
      ),
      Effect.forkScoped,
    );

    yield* refresh.pipe(Effect.forever, Effect.forkScoped);
  }),
);
