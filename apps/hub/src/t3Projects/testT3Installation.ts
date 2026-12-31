import { randomUUID } from "node:crypto";

import { Effect, Stream } from "effect";
import { assert } from "ubqtest";

import { execute, installationWithMachine } from "../client/testInstallation.ts";
import { demoT3Projects, singleRepositoryProjects } from "../demo/demoT3Projects.ts";

import type {
  PlannedT3Change,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

interface Machine {
  answer: (request: T3ProjectsRequest) => T3ProjectsReply | null;
}

export const paths = ["api", "docs", "web"].map((name) => `/home/sam/orchard-${name}`);

export const installationWithT3 = Effect.fnUntraced(function* (
  permissions: NonNullable<AgentCapabilities["permissions"]> = { "t3-projects": true },
) {
  const hub = yield* installationWithMachine;
  const { machineId, checkouts, feed, agents, agent, asMachine, now } = hub;
  const cookie = yield* hub.signIn("sam");
  const { client } = yield* hub.grant(cookie, "edit");
  const projectId = randomUUID();
  const t3 = demoT3Projects(singleRepositoryProjects(paths));
  const asked: T3ProjectsRequest[] = [];

  const state: Machine = { answer: t3 };

  yield* checkouts.replace({
    machineId,
    checkouts: paths.map((path) => ({
      identity: { _tag: "Remote", host: "example.test", path: path.slice(10) },
      directoryName: path.slice(10),
      path,
      originUrl: null,
      worktree: { _tag: "Main" },
      placement: { _tag: "Repositories" },
      github: null,
      scannedAt: now,
      status: { _tag: "Failed", message: "Unreadable" },
    })),
  });

  yield* execute(client, { _tag: "Create", name: "Orchard", projectId, commandId: randomUUID() });

  for (const path of paths) {
    yield* execute(client, {
      _tag: "Link",
      projectId,
      commandId: randomUUID(),
      linkId: randomUUID(),
      key: `remote:example.test/${path.slice(10)}`,
      purpose: "",
    });
  }

  const capabilities: AgentCapabilities = {
    allowedTiers: ["git"],
    policyReadable: true,
    updatesItself: false,
    permissions,
  };

  yield* hub.machines.recordPermissions(machineId, capabilities);
  yield* hub.machines.recordT3CodeVersion({ machineId, version: "0.1.19" });

  const commands = yield* agents.connect({ machineId, capabilities });

  yield* commands.pipe(
    Stream.runForEach((command) => {
      if (command._tag !== "T3Projects") {
        return Effect.void;
      }

      asked.push(command.request);

      const reply = state.answer(command.request);

      return reply
        ? agent.ReportT3Projects({ requestId: command.requestId, reply }, asMachine)
        : Effect.void;
    }),
    Effect.forkScoped,
  );

  yield* feed.invalidate;

  const as = { headers: { cookie } };

  return {
    ...hub,
    asked,
    state,
    t3,
    cookie,
    projectId,
    client,
    plan: hub.dashboard.PlanT3Projects(undefined, as),
    update: (...keys: readonly [string, ...string[]]) =>
      hub.dashboard
        .UpdateT3Projects({ changes: [{ machineId, keys }] }, as)
        .pipe(Stream.runCollect),
  };
});

export const changesIn = ({ projects }: T3ProjectsPlan) =>
  projects.flatMap(({ machines }) => machines.flatMap(({ changes }) => changes));

export const recorded = Effect.fnUntraced(function* (
  { readActivity }: Effect.Success<ReturnType<typeof installationWithT3>>,
  cookie: string,
) {
  const { entries } = yield* readActivity(cookie, { filter: { kinds: ["Projects"] } });

  return entries.flatMap((entry) =>
    entry._tag === "Event" && entry.event._tag === "ProjectMirrored"
      ? { event: entry.event, detail: entry.detail }
      : [],
  );
});

export function keyOf(change: PlannedT3Change | undefined) {
  assert(change && "key" in change);

  return change.key;
}
