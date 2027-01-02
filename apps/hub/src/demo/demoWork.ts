import { Effect, Layer } from "effect";

import { CallPreparer } from "../history/activity/callPreparer.ts";
import { CopyFinder } from "../history/copies/copyFinder.ts";
import { SessionDescriber } from "../history/sessionDescriber.ts";
import { UsageCounter } from "../usage/usageCounter.ts";
import { seedClient } from "./demoClient.ts";
import { DemoFleet } from "./demoFleet.ts";
import { seedProblems } from "./demoProblems.ts";
import { seedAlerts } from "./seedAlerts.ts";
import { seedApproval } from "./seedApproval.ts";
import { seedAuditLog } from "./seedAuditLog.ts";
import { seedLibrary } from "./seedLibrary.ts";
import { seedProjects } from "./seedProjects.ts";
import { seedResets } from "./seedResets.ts";
import { seedSessions } from "./seedSessions.ts";
import { seedSkills } from "./seedSkills.ts";

const DemoProjects = Layer.effectDiscard(DemoFleet.use(seedProjects));

export const DemoWork = Layer.effectDiscard(
  Effect.gen(function* () {
    const { world, machineIds } = yield* DemoFleet;

    yield* Effect.all(
      [seedLibrary.pipe(Effect.andThen(seedProblems)), seedSessions({ world, machineIds })],
      { concurrency: 2 },
    );
    yield* seedClient;
    yield* seedApproval;
    yield* seedAlerts;
    yield* seedAuditLog;
    yield* seedResets;
    yield* seedSkills;
    yield* UsageCounter.use(({ countStale }) => countStale);
    yield* SessionDescriber.use(({ describeUnread }) => describeUnread);
    yield* CopyFinder.use(({ findCopies }) => findCopies);
    yield* CallPreparer.use(({ prepareStale }) => prepareStale);

    yield* Effect.logInfo(
      "Demo mode: the dashboard shows simulated machines, and nothing is saved when the hub stops",
    );
  }),
).pipe(Layer.provide(DemoProjects));
