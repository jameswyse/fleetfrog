import { Effect, Layer, Stream } from "effect";

import { Hub } from "./Hub.ts";
import { whileVisible } from "./tabVisible.ts";

export const reportPresence = Layer.effectDiscard(
  Effect.gen(function* () {
    const { watch } = yield* Hub;

    yield* whileVisible(watch((rpc) => rpc.StayPresent())).pipe(Stream.runDrain, Effect.forkScoped);
  }),
);
