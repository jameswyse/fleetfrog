import { DateTime, Duration } from "effect";
import { assert, test } from "ubqtest";

import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { laptop, testMachine } from "@fleetfrog/protocol/domain/testFleet";

import { machineAnswers } from "./machineConditions.ts";

import type { AlertCondition } from "@fleetfrog/protocol/domain/alert";
import type { AutomationSettings } from "@fleetfrog/protocol/domain/automation";
import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { DiskGrowth } from "../machines/diskGrowth.ts";

const now = DateTime.makeUnsafe("2027-01-10T00:00:00Z");
const daysFromNow = (days: number) => DateTime.add(now, { days });

const online = {
  _tag: "Online",
  since: now,
  capabilities: { allowedTiers: ["update"], policyReadable: true, updatesItself: true },
} as const;

const answersFor = (
  condition: AlertCondition,
  changes: Partial<Machine>,
  {
    hubStartedAt = DateTime.makeUnsafe(0),
    tailscaleCurrent = true,
    automation = defaultAutomationSettings,
    growth,
  }: {
    readonly hubStartedAt?: DateTime.Utc;
    readonly tailscaleCurrent?: boolean;
    readonly automation?: AutomationSettings;
    readonly growth?: DiskGrowth;
  } = {},
) =>
  machineAnswers(
    {
      hubVersion: "1.1.0",
      automation,
      machines: [{ ...testMachine(laptop, "Atlas"), connection: online, ...changes }],
    },
    { now, hubStartedAt, tailscaleCurrent, diskGrowth: new Map(growth && [[laptop, growth]]) },
  ).filter((answer) => answer.condition === condition);

const withDisk = (disk: Partial<Disk>): Partial<Machine> => ({
  usage: {
    cpuUsedShare: null,
    memoryUsedBytes: null,
    loadAverage: [0, 0, 0],
    sampledAt: now,
    disks: [
      {
        name: "/",
        holdsHome: true,
        totalBytes: 1000e9,
        freeBytes: 500e9,
        purgeableBytes: 0,
        ...disk,
      },
    ],
  },
});

const diskState = (totalBytes: number, freeBytes: number) =>
  answersFor("disk-nearly-full", withDisk({ totalBytes, freeBytes })).map(({ state }) => state);

test("a disk alerts at 90% with under 100 GB free or at 97%, and clears only past a lower limit", () => {
  assert.deepEqual(diskState(500e9, 50e9), ["holds"]);
  assert.deepEqual(diskState(500e9, 55e9), ["easing"]);
  assert.deepEqual(diskState(500e9, 61e9), ["clear"]);
  assert.deepEqual(diskState(2000e9, 99e9), ["holds"]);
  assert.deepEqual(diskState(2000e9, 110e9), ["easing"]);
  assert.deepEqual(diskState(2000e9, 130e9), ["clear"]);
  assert.deepEqual(diskState(20e12, 600e9), ["holds"]);
  assert.deepEqual(diskState(20e12, 900e9), ["easing"]);
  assert.deepEqual(diskState(20e12, 1100e9), ["clear"]);
});

test("a full disk says how much is free and leads to Clean up, its Disk tab or its machine", () => {
  const full = { freeBytes: 20e9, purgeableBytes: 10e9 };
  const [home] = answersFor("disk-nearly-full", withDisk(full));

  assert.match(home, {
    title: "Disk nearly full on Atlas",
    detail: "Root is 97% full, 30 GB free",
    fixPath: `/repos/clean-up?machine=${laptop}`,
    machineId: laptop,
  });

  const [withoutRepos] = answersFor("disk-nearly-full", {
    ...withDisk(full),
    features: { repositories: false, sessions: true },
  });

  assert.match(withoutRepos, { fixPath: `/fleet/${laptop}?tab=disk` });

  const [statsOnly] = answersFor("disk-nearly-full", {
    ...withDisk(full),
    info: { ...testMachine(laptop, "Atlas").info, supports: [] },
    features: { repositories: false, sessions: false },
  });

  assert.match(statsOnly, { fixPath: `/fleet/${laptop}` });

  const [spare] = answersFor("disk-nearly-full", withDisk({ ...full, holdsHome: false }));
  assert.match(spare, { fixPath: `/fleet/${laptop}` });
});

test("a full home disk says what grew most and leads to where that can be dealt with", () => {
  const since = DateTime.makeUnsafe("2026-12-30T00:00:00Z");
  const { homeDirectory } = testMachine(laptop, "Atlas").info;

  const grown = (grew: DiskGrowth["grew"], { atLeast = false, holdsHome = true } = {}) => {
    const [answer] = answersFor("disk-nearly-full", withDisk({ freeBytes: 30e9, holdsHome }), {
      growth: { grew, bytes: 30e9, atLeast, since, measuredAt: now },
    });

    return answer?.state === "holds" ? [answer.detail, answer.fixPath] : null;
  };

  const cleanUp = `/repos/clean-up?machine=${laptop}`;
  const diskTab = `/fleet/${laptop}?tab=disk`;
  const folder = (path: string) => ({ _tag: "Item" as const, path: `${homeDirectory}${path}` });

  assert.deepEqual(grown({ _tag: "Group", kind: "rebuildable" }), [
    "Root is 97% full, 30 GB free. Dependencies and build output grew 30 GB since 30 Dec 2026",
    cleanUp,
  ]);
  assert.deepEqual(grown({ _tag: "Group", kind: "containers" }), [
    "Root is 97% full, 30 GB free. Containers grew 30 GB since 30 Dec 2026",
    diskTab,
  ]);
  assert.deepEqual(grown(folder("/old/pump/target"), { atLeast: true }), [
    "Root is 97% full, 30 GB free. ~/old/pump/target grew over 30 GB since 30 Dec 2026",
    diskTab,
  ]);
  assert.deepEqual(
    grown(folder("/a-folder-with-a-long-name/and-another-inside-it/irrigation/target"))?.[0],
    "Root is 97% full, 30 GB free. …/irrigation/target grew 30 GB since 30 Dec 2026",
  );
  assert.deepEqual(grown({ _tag: "Group", kind: "containers" }, { holdsHome: false }), [
    "Root is 97% full, 30 GB free",
    `/fleet/${laptop}`,
  ]);
});

test("a machine that is offline leaves its disk alert as it was", () => {
  const [answer] = answersFor("disk-nearly-full", {
    ...withDisk({ freeBytes: 500e9 }),
    connection: { _tag: "Offline", lastSeenAt: now },
  });

  assert.equal(answer?.state, "unknown");
});

test("only servers and storage alert when offline, counting from when the hub could have heard them", () => {
  const seen = daysFromNow(-1);
  const connection = { _tag: "Offline", lastSeenAt: seen } as const;

  const states = ([null, "development", "server", "storage"] as const).map(
    (purpose) => answersFor("server-offline", { connection, purpose })[0]?.state,
  );

  assert.deepEqual(states, ["clear", "clear", "holds", "holds"]);

  const started = DateTime.subtract(now, { minutes: 1 });

  const [answer] = answersFor(
    "server-offline",
    { connection, purpose: "server" },
    { hubStartedAt: started },
  );

  assert.match(answer, { since: started, title: "Atlas is offline", after: Duration.minutes(5) });

  const [never] = answersFor("server-offline", {
    connection: { _tag: "Offline", lastSeenAt: null },
    purpose: "server",
  });

  assert.equal(never?.state, "clear");
});

const withKey = (keyExpiresAt: DateTime.Utc | null): Partial<Machine> => ({
  tailscale: {
    nodeId: TailscaleNodeId.make("natlasCNTRL"),
    name: "atlas.tail1234.ts.net",
    addresses: [],
    os: "linux",
    version: null,
    updateAvailable: false,
    connection: { _tag: "Online" },
    keyExpiresAt,
  },
});

test("a Tailscale key alerts from two weeks before it expires, and as expired afterwards", () => {
  const states = (days: number | null) =>
    (["tailscale-key-expires-soon", "tailscale-key-expired"] as const).map(
      (condition) =>
        answersFor(condition, withKey(days === null ? null : daysFromNow(days)))[0]?.state,
    );

  assert.deepEqual(states(null), ["clear", "clear"]);
  assert.deepEqual(states(15), ["clear", "clear"]);
  assert.deepEqual(states(14), ["holds", "clear"]);
  assert.deepEqual(states(-1), ["clear", "holds"]);
});

test("a key's alert stays as it was while the hub can't read Tailscale", () => {
  const [answer] = answersFor("tailscale-key-expired", withKey(null), { tailscaleCurrent: false });
  assert.equal(answer?.state, "unknown");
});

test("a failed agent update alerts once nothing will retry it, and until the agent catches up", () => {
  const failed = { _tag: "Failed", version: "1.1.0", failures: 1, message: "", at: now } as const;
  const behind = { ...testMachine(laptop).info, agentVersion: "1.0.0" };

  const state = (changes: Partial<Machine>, updateAgents = false) =>
    answersFor(
      "agent-update-failed",
      { info: behind, ...changes },
      { automation: { ...defaultAutomationSettings, updateAgents } },
    )[0]?.state;

  assert.equal(state({ update: failed }), "holds");
  assert.equal(state({ update: failed, waitingForRelease: true }), "unknown");
  assert.equal(
    state({ update: { ...failed, rolledBack: true }, waitingForRelease: true }),
    "unknown",
  );
  assert.equal(state({ update: { ...failed, failures: 0 } }), "unknown");
  assert.equal(state({ update: { ...failed, failures: 0, rolledBack: true } }), "holds");
  assert.equal(state({ update: failed }, true), "unknown");
  assert.equal(state({ update: { ...failed, failures: 3 } }, true), "holds");
  assert.equal(state({ update: { ...failed, rolledBack: true } }, true), "holds");
  assert.equal(
    state({ update: failed, connection: { _tag: "Offline", lastSeenAt: now } }),
    "unknown",
  );
  assert.equal(
    state({ update: { _tag: "Updating", version: "1.1.0", failures: 1, since: now } }),
    "unknown",
  );
  assert.equal(state({ update: failed, info: { ...behind, agentVersion: "1.1.0" } }), "clear");
  assert.equal(state({ update: null }), "clear");
});

test("a server that never came back from its update gets that alert instead of an offline one", () => {
  const missing = {
    purpose: "server",
    connection: { _tag: "Offline", lastSeenAt: daysFromNow(-1) },
    update: { _tag: "Missing", version: "1.1.0", failures: 0 },
  } as const;

  assert.equal(answersFor("server-offline", missing)[0]?.state, "clear");
  assert.match(answersFor("agent-update-failed", missing)[0], {
    title: "Agent hasn't come back on Atlas",
    fixPath: `/fleet/${laptop}?tab=settings`,
  });
});
