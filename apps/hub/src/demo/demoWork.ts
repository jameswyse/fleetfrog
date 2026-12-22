import { Effect, Layer } from "effect";

import { UsageCounter } from "../usage/usageCounter.ts";
import { DemoFleet } from "./demoFleet.ts";
import { seedProjects } from "./seedProjects.ts";
import { seedSessions } from "./seedSessions.ts";

export const DemoWork = Layer.effectDiscard(
  Effect.gen(function* () {
    const { world, machineIds } = yield* DemoFleet;

    yield* seedProjects(world);
    yield* seedSessions({ world, machineIds });
    yield* UsageCounter.use(({ countStale }) => countStale);

    yield* Effect.logInfo(
      "Demo mode: the dashboard shows simulated machines, and nothing is saved when the hub stops",
    );
  }),
);
