import { Duration, Effect, Latch, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub } from "./Hub.ts";
import { OwnerClient } from "./OwnerClient.ts";
import { SessionService } from "./SessionService.ts";
import { whileVisible } from "./tabVisible.ts";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";

const shortestRest = Duration.seconds(1);

export const refreshOnChange = Layer.effectDiscard(
  Effect.gen(function* () {
    const { watch } = yield* Hub;
    const session = yield* SessionService;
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

      if (topics.includes("repositoryLayout") || topics.includes("preferences")) {
        yield* session.refresh();
      }

      const [took] = yield* Reactivity.invalidate(topics).pipe(Effect.andThen(idle), Effect.timed);

      yield* Effect.sleep(Duration.max(took, shortestRest));
    });

    yield* session.changes.pipe(
      Stream.filter((state) => state._tag === "SignedIn" || state._tag === "Open"),
      Stream.map((state) => state.preferences.libraryScripts),
      Stream.changes,
      Stream.drop(1),
      Stream.runForEach(() => Reactivity.invalidate(["libraryScripts"])),
      Effect.forkScoped,
    );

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
