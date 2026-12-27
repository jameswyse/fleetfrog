import { Effect, Option, Schema, Stream } from "effect";
import { assert } from "ubqtest";

import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { fleetClientFor } from "../client/testFleetClient.ts";

import type { Approval } from "@fleetfrog/protocol/dashboard/approvals";
import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { ChangedFile, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Role } from "@fleetfrog/protocol/domain/user";

const none = { items: [], total: 0 };

const edited = (path: string): ChangedFile => ({
  path,
  originalPath: null,
  staged: ".",
  unstaged: "M",
});

const list = <A>(items: ReadonlyArray<A>) => ({ items, total: items.length });

const decodeReceipt = Schema.decodeUnknownEffect(
  Schema.Struct({
    applied: Schema.Literal("ApprovalRequested"),
    result: Schema.Struct({
      requestId: Schema.String,
      state: Schema.Literal("Waiting"),
      link: Schema.String,
      expiresAt: Schema.String,
    }),
    help: Schema.String,
  }),
);

export const receiptOf = (reply: unknown) =>
  decodeReceipt(reply).pipe(Effect.map(({ result }) => result));

export const approvalPage = (
  { dashboard }: Pick<Effect.Success<ReturnType<typeof fleetClientFor>>["hub"], "dashboard">,
  cookie: string,
) => {
  const options = { headers: { cookie } };

  return {
    watch: (id: string) => dashboard.WatchApproval({ id }, options),
    show: (id: string) =>
      dashboard.WatchApproval({ id }, options).pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
    approve: (id: string, revision: string) => dashboard.Approve({ id, revision }, options),
    decline: (id: string) => dashboard.Decline({ id }, options),
  };
};

export function waiting(approval: Approval) {
  assert(approval._tag === "Waiting");

  return approval;
}

export const discardSetup = Effect.fnUntraced(function* (role: Role = "admin") {
  const client = yield* fleetClientFor(role);
  const { hub, owner, machineId, grant, review } = client;
  const [base] = (yield* hub.checkouts.onMachine(machineId)).values();
  assert(base);
  const target = repositoryKey(base.identity);

  const report = (
    changed: ReadonlyArray<string>,
    untracked: ReadonlyArray<string> = [],
    git: Partial<GitStatus> = {},
  ) =>
    hub.checkouts
      .apply({
        machineId,
        changed: [
          {
            ...base,
            originUrl: "https://example.test/orchard.git",
            status: {
              _tag: "Read",
              git: {
                head: {
                  _tag: "Branch",
                  name: "feature",
                  upstream: { name: "origin/feature", ahead: 3, behind: 0, gone: false },
                },
                operation: null,
                lastCommit: { sha: "a".repeat(40), subject: "Plant", committedAt: base.scannedAt },
                changed: list(changed.map(edited)),
                untracked: list(untracked),
                stashes: none,
                branches: list([{ name: "main", tip: null, upstream: null }]),
                defaultBranch: "main",
                deletedBranches: none,
                droppedStashes: none,
                worktrees: [],
                lastFetchedAt: null,
                ...git,
              },
            },
          },
        ],
        removedPaths: [],
      })
      .pipe(Effect.andThen(hub.feed.invalidate));

  const connect = (capabilities: Partial<AgentCapabilities> = {}) =>
    hub.agents
      .connect({
        machineId,
        capabilities: {
          allowedTiers: ["git", "cleanup"],
          policyReadable: true,
          updatesItself: false,
          checksGitState: true,
          checksDiscard: true,
          ...capabilities,
        },
      })
      .pipe(Effect.tap(hub.feed.invalidate));

  yield* hub.machines.rename({ machineId, customName: "barn" });
  yield* report(["valves.ts"], ["notes/"]);
  const commands = yield* connect();
  const input = { target, machineId, path: base.path };

  const discard = (change: { readonly reason?: string; readonly branch?: string } = {}) =>
    review("discard", target).pipe(
      Effect.flatMap((revision) =>
        grant.client("Act", { action: "Discard", revision, input: { ...input, ...change } }),
      ),
    );

  const ask = (change?: Parameters<typeof discard>[0]) =>
    discard(change).pipe(Effect.flatMap(receiptOf));

  const requests = (id?: string) =>
    grant.client("Actions", { area: "requests", ...(id && { target: id }) });

  const nextRun = (from: typeof commands = commands) =>
    from.pipe(
      Stream.filter((command) => command._tag === "RunAction"),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      Effect.timeout("5 seconds"),
    );

  return {
    ...client,
    page: approvalPage(hub, owner),
    path: base.path,
    target,
    report,
    connect,
    discard,
    ask,
    requests,
    nextRun,
    commands,
  };
});
