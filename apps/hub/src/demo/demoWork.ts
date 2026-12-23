import { Effect, Layer } from "effect";

import { SessionDescriber } from "../history/sessionDescriber.ts";
import { UsageCounter } from "../usage/usageCounter.ts";
import { DemoFleet } from "./demoFleet.ts";
import { seedRecords } from "./demoRecords.ts";
import { seedProjects } from "./seedProjects.ts";
import { seedSessions } from "./seedSessions.ts";

export const DemoProjects = Layer.effectDiscard(DemoFleet.use(({ world }) => seedProjects(world)));

export const DemoWork = Layer.effectDiscard(
  Effect.gen(function* () {
    const { world, machineIds } = yield* DemoFleet;

    yield* seedRecords;
    yield* seedSessions({ world, machineIds });
    yield* UsageCounter.use(({ countStale }) => countStale);
    yield* SessionDescriber.use(({ describeUnread }) => describeUnread);

    yield* Effect.logInfo(
      "Demo mode: the dashboard shows simulated machines, and nothing is saved when the hub stops",
    );
  }),
).pipe(Layer.provide(DemoProjects));
