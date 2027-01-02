import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";

import { keepTrashEmptied } from "./actions/emptyOldTrash.ts";
import { AgentServer } from "./agents/agentServer.ts";
import { keepAgentsUpdated } from "./agents/keepAgentsUpdated.ts";
import { keepAlertsCurrent } from "./alerts/keepAlertsCurrent.ts";
import { announceAccess } from "./auth/announceAccess.ts";
import { BucketBackups } from "./backups/bucketBackups.ts";
import { DashboardServer } from "./dashboard/dashboardServer.ts";
import { DemoFleet } from "./demo/demoFleet.ts";
import { DemoVisitor, VisitorSignedIn } from "./demo/demoVisitor.ts";
import { DemoWork } from "./demo/demoWork.ts";
import { keepReadingGithubJobs } from "./github/githubJobs.ts";
import { keepReadingGithub } from "./github/keepReadingGithub.ts";
import { HubConfig } from "./hubConfig.ts";
import { HubServices } from "./hubServices.ts";
import { HubTracing } from "./hubTracing.ts";
import { finishUpgradeCopy } from "./installation/upgrade.ts";
import { keepSendingNotifications } from "./mobile/notifications/sendNotifications.ts";
import { rpcStorage } from "./persistence/storageFailure.ts";
import { keepReadingSandboxes } from "./sandboxes/keepReadingSandboxes.ts";
import { keepSourcesChecked } from "./skills/import/checkSources.ts";
import { keepReadingTailscale } from "./tailscale/keepReadingTailscale.ts";

const BackUpToBucket = Layer.effectDiscard(
  BucketBackups.use(({ keepBackingUp }) => Effect.forkScoped(keepBackingUp)),
);

const ReadConnections = Layer.effectDiscard(
  Effect.all([
    Effect.forkScoped(keepReadingGithub),
    Effect.forkScoped(keepReadingGithubJobs),
    Effect.forkScoped(keepReadingSandboxes),
    Effect.forkScoped(keepReadingTailscale),
  ]),
);

const DoChores = Layer.effectDiscard(
  Effect.all([
    Effect.forkScoped(keepAgentsUpdated),
    Effect.forkScoped(keepTrashEmptied),
    Effect.forkScoped(keepSourcesChecked),
  ]),
);

const WatchForAlerts = Layer.effectDiscard(Effect.forkScoped(keepAlertsCurrent));

const Servers = Layer.mergeAll(
  AgentServer,
  DashboardServer,
  BackUpToBucket,
  ReadConnections,
  DoChores,
  WatchForAlerts,
  Layer.effectDiscard(Effect.forkScoped(keepSendingNotifications)),
).pipe(Layer.provide(Layer.effectDiscard(announceAccess)));

const PairedHub = Layer.effectDiscard(Effect.forkScoped(finishUpgradeCopy)).pipe(
  Layer.provide(NodeServices.layer),
  Layer.provideMerge(Servers),
);

const DemoHub = Layer.merge(DashboardServer, WatchForAlerts).pipe(
  Layer.provide(VisitorSignedIn),
  Layer.provide(DemoWork),
  Layer.provide(DemoFleet.layer),
  Layer.provide(DemoVisitor.layer),
);

type Source = typeof PairedHub | typeof DemoHub;

const Source = Layer.unwrap(
  HubConfig.useSync(({ demo }) => {
    const source: Layer.Layer<never, Layer.Error<Source>, Layer.Services<Source>> = demo
      ? DemoHub
      : PairedHub;

    return source;
  }),
);

const Hub = Source.pipe(
  Layer.provide(HubServices),
  Layer.provide(HubTracing),
  Layer.provide(HubConfig.layer),
);

NodeRuntime.runMain(
  Layer.launch(Hub).pipe(
    rpcStorage,
    Effect.tapErrorTag("InvalidHubSetup", ({ message }) => Effect.logError(message)),
  ),
);
