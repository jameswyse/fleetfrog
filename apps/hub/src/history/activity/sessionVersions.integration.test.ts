import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, origin, setup } from "../testHistory.ts";

import type { HistoryOrigin } from "@fleetfrog/protocol/agent/history";
import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

const elsewhere = { _tag: "Remote", host: "example.test", path: "elsewhere" } as const;
const hour = (at: number) => `2026-06-10T${String(at).padStart(2, "0")}:00:00.000Z`;

const said = (at: number) =>
  line({ ...common, at: hour(at), kind: "user", body: "Fill the pond." });

const versionedHub = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machines, machineId, key, position, now, url, owner, database } = hub;
  const laptop = MachineId.make(randomUUID());
  const [first] = yield* machines.all;
  assert(first);

  yield* machines.create({
    owner: null,
    purpose: null,
    features: { repositories: true, sessions: true },
    id: laptop,
    tokenHash: "0".repeat(64),
    info: first.info,
    pairedAt: now,
    discoveryRoots: [],
  });

  yield* SqlClient.SqlClient.use(
    (sql) => sql`update machines set owner=(select owner from machines where id=${machineId})
      where id=${laptop}`,
  ).pipe(Effect.provide(database));

  const report = Effect.fnUntraced(function* ({
    machine = machineId,
    tool = "claude-code",
    repository = origin.repository,
    forkedFrom = null,
    active: [start, end] = [0, 0],
    versions,
  }: {
    readonly machine?: MachineId;
    readonly tool?: HistoryTool;
    readonly repository?: (typeof HistoryOrigin.Encoded)["repository"];
    readonly forkedFrom?: string | null;
    readonly active?: readonly [start: number, end: number];
    readonly versions: ReadonlyArray<readonly [at: number, version?: string]>;
  }) {
    const recording = { ...key, tool, session: randomUUID() };

    const saved = yield* history.append(machine, {
      ...recording,
      position,
      target: 3,
      pieces: [header, said(start), said(end)],
      origin: { ...origin, repository, forkedFrom },
    });

    assert(saved._tag === "Position");

    const described = yield* history.activity(machine, {
      ...recording,
      transcript: saved.position,
      rows: versions.map(([at, version]) => ({
        kind: "settings",
        key: hour(at),
        at: hour(at),
        mode: "plan",
        ...(version !== undefined && { version }),
      })),
    });

    assert.equal(described._tag, "Position");

    return recording.session;
  });

  return { ...hub, laptop, report, admin: yield* makeClient({ url, headers: { cookie: owner } }) };
});

const seen = (at: number) => DateTime.makeUnsafe(hour(at));

const listed = ({ machine, tool, version, seenAt }: SessionVersion) =>
  [machine, tool, version, DateTime.formatIso(seenAt)].join(" ");

test(
  "each machine shows the version seen last, not the highest, and a copied log counts only where it was written",
  liveEffect(() =>
    Effect.gen(function* () {
      const { admin, laptop, machineId, machines, report } = yield* versionedHub;

      const read = admin("SessionVersions", {}).pipe(
        Effect.map((known) => new Set(known.map(listed))),
      );

      assert.deepEqual(yield* read, new Set());

      const original = yield* report({ versions: [[1, "2.4.0"], [3, "2.3.8"], [4]] });
      yield* report({ versions: [[2, "2.5.0"]] });
      yield* report({ tool: "grok-build", versions: [[6]] });

      yield* report({ machine: laptop, versions: [[2, "2.2.0"]] });
      yield* report({ machine: laptop, forkedFrom: original, versions: [[3, "2.3.8"]] });

      const onLaptop = `${laptop} claude-code 2.2.0 ${hour(2)}`;

      assert.deepEqual(
        yield* read,
        new Set([`${machineId} claude-code 2.3.8 ${hour(3)}`, onLaptop]),
      );

      yield* machines.setFeature({ machineId, feature: "sessions", enabled: false });
      assert.deepEqual(yield* read, new Set([onLaptop]));
    }),
  ),
);

test(
  "a session resumed or forked after an upgrade doesn't bring back the version that created it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { admin, machineId, report } = yield* versionedHub;
      const tools = ["codex", "opencode", "zcode"] as const;

      for (const tool of tools) {
        const resumed = yield* report({
          tool,
          versions: [
            [1, "0.149.0"],
            [6, "0.149.0"],
          ],
        });

        yield* report({ tool, versions: [[5, "0.150.0"]] });
        yield* report({ tool, forkedFrom: resumed, versions: [[7, "0.149.0"]] });
      }

      assert.deepEqual(
        new Set((yield* admin("SessionVersions", {})).map(listed)),
        new Set(tools.map((tool) => `${machineId} ${tool} 0.150.0 ${hour(5)}`)),
      );
    }),
  ),
);

test(
  "an older session that carried on after an upgrade shows the new version",
  liveEffect(() =>
    Effect.gen(function* () {
      const { admin, laptop, machineId, report } = yield* versionedHub;

      yield* report({
        active: [1, 9],
        versions: [
          [1, "2.3.8"],
          [8, "2.4.0"],
        ],
      });
      yield* report({ active: [2, 3], versions: [[2, "2.3.8"]] });
      yield* report({ active: [5, 6], versions: [[5, "2.3.9"]] });
      yield* report({ active: [7, 7], versions: [[7]] });
      yield* report({ machine: laptop, active: [4, 4], versions: [[4, "2.2.0"]] });

      const onMachine = `${machineId} claude-code 2.4.0 ${hour(8)}`;
      const onLaptop = `${laptop} claude-code 2.2.0 ${hour(4)}`;
      const everywhere = yield* admin("SessionVersions", {});
      const onOne = yield* admin("SessionVersions", { machine: laptop });
      assert.deepEqual(new Set(everywhere.map(listed)), new Set([onMachine, onLaptop]));
      assert.deepEqual(onOne.map(listed), [onLaptop]);
    }),
  ),
);

test(
  "a client learns versions only from sessions it can read, and another admin learns none",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        admin,
        url,
        signIn,
        owner,
        grant,
        setSessionAccess,
        project,
        machineId,
        laptop,
        report,
      } = yield* versionedHub;

      yield* report({ versions: [[1, "2.3.8"]] });
      const hidden = yield* report({ repository: elsewhere, versions: [[2, "2.4.0"]] });
      yield* report({ machine: laptop, forkedFrom: hidden, versions: [[2, "2.4.0"]] });

      const { client, id } = yield* grant(owner, "read", [project]);

      const onMachine = client("ReadMachines", { machine: machineId }).pipe(
        Effect.map((machines) => machines.map(({ sessionVersions }) => sessionVersions)),
      );

      assert.equal((yield* Effect.flip(client("SessionVersions", {})))._tag, "Denied");
      assert.deepEqual(yield* onMachine, [undefined]);

      yield* setSessionAccess(owner, id, true);
      const fromProject = { tool: "claude-code", version: "2.3.8", seenAt: seen(1) } as const;

      assert.deepEqual(
        new Set((yield* client("SessionVersions", {})).map(listed)),
        new Set([
          `${machineId} claude-code 2.3.8 ${hour(1)}`,
          `${laptop} claude-code 2.4.0 ${hour(2)}`,
        ]),
      );

      assert.deepEqual(yield* onMachine, [[fromProject]]);
      assert.equal((yield* client("ReadMachines", {}))[0]?.sessionVersions, undefined);

      assert.deepEqual(
        new Set((yield* admin("SessionVersions", {})).map(listed)),
        new Set([`${machineId} claude-code 2.4.0 ${hour(2)}`]),
      );

      const colleague = yield* makeClient({ url, headers: { cookie: yield* signIn("colleague") } });
      assert.deepEqual(yield* colleague("SessionVersions", {}), []);
    }),
  ),
);
