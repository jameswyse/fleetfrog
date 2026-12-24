import { Effect, Layer, Stream } from "effect";

import { Hub } from "./Hub.ts";
import { tabVisible } from "./tabVisible.ts";

export const reportPresence = Layer.effectDiscard(
  Effect.gen(function* () {
    const { watch } = yield* Hub;

    yield* tabVisible.pipe(
      Stream.switchMap((visible) => (visible ? watch((rpc) => rpc.StayPresent()) : Stream.empty)),
      Stream.runDrain,
      Effect.forkScoped,
    );
  }),
);
