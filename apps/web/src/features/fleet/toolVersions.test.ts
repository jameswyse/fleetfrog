import { assert, test } from "ubqtest";

import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machine } from "./testFleet.ts";
import { compareTools, installedAgents } from "./toolVersions.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

const { Installed, NotInstalled } = CodingAgentProgram.cases;

const named = (
  customName: string,
  codex: string | null,
  others: ReadonlyArray<CodingAgentProgram> = [],
) => ({
  ...machine,
  id: MachineId.make(
    `aaaaaaaa-0000-4000-8000-${customName.length.toString().padStart(8, "0")}${customName.charCodeAt(0).toString().padStart(4, "0")}`,
  ),
  customName,
  codingAgents: [Installed.make({ tool: "codex", version: codex }), ...others],
});

const absent = (tool: HistoryTool) => NotInstalled.make({ tool });

test("machines on an older version are behind the newest one, and a release is newer than its prereleases", () => {
  const { differing, matching, missing, unreported } = compareTools([
    named("Mill", "0.99.0", [Installed.make({ tool: "opencode", version: "2.6.7" })]),
    named("Hill", null, [absent("opencode"), absent("pi")]),
    named("Dam", "0.181.0-alpha.10"),
    named("Creek", "0.181.0"),
    named("Barn", "0.181.0", [Installed.make({ tool: "opencode", version: "2.6.7" })]),
    named("Bay", "0.181.0-alpha.2"),
    { ...machine, customName: "Shed", codingAgents: null, t3CodeVersion: "0.9.1" },
  ]);

  assert.deepEqual(
    differing.map(({ tool, behind, groups }) => ({
      tool,
      behind,
      groups: groups.map(({ version, machines }) => [version, ...machines.map(machineLabel)]),
    })),
    [
      {
        tool: "codex",
        behind: 3,
        groups: [
          ["0.181.0", "Barn", "Creek"],
          ["0.181.0-alpha.10", "Dam"],
          ["0.181.0-alpha.2", "Bay"],
          ["0.99.0", "Mill"],
          [null, "Hill"],
        ],
      },
    ],
  );
  assert.deepEqual(
    matching.map(({ tool }) => tool),
    ["opencode", "t3-code"],
  );
  assert.deepEqual(missing, ["pi"]);
  assert.deepEqual(unreported.map(machineLabel), ["Shed"]);
});

test("developer tools share the comparison without being listed as coding agents or guessed on older agents", () => {
  const withTools = (name: string, nodejs: string) => ({
    ...named(name, "1.0.0"),
    info: {
      ...machine.info,
      system: {
        os: "Linux",
        model: null,
        kind: null,
        hypervisor: null,
        architecture: "x64",
        cpu: { model: "Example", cores: 4 },
        memoryBytes: 8192,
        bootedAt: machine.pairedAt,
        versions: { git: "2.51.0", nodejs, pnpm: "10.0.1", docker: "29.0.2" },
      },
    },
  });

  const first = withTools("Mill", "24.9.0");

  const { differing, matching, missing } = compareTools([
    first,
    withTools("Pond", "24.10.0"),
    machine,
  ]);

  assert.deepEqual(
    installedAgents(first).map(({ tool }) => tool),
    ["codex"],
  );
  assert.deepEqual(
    differing.map(({ tool, behind, groups }) => [
      tool,
      behind,
      groups.map(({ version, machines }) => [version, ...machines.map(machineLabel)]),
    ]),
    [
      [
        "nodejs",
        1,
        [
          ["24.10.0", "Pond"],
          ["24.9.0", "Mill"],
        ],
      ],
    ],
  );
  assert.deepEqual(
    matching.map(({ tool }) => tool),
    ["codex", "pnpm", "git", "docker"],
  );
  assert.deepEqual(missing, []);
});

test("a machine whose agent no longer reports coding agents isn't compared with its old versions", () => {
  const before = named("Mill", "1.0.0");

  const { differing, matching } = compareTools([
    { ...before, info: { ...before.info, supports: [] } },
    named("Pond", "2.0.0"),
  ]);

  assert.deepEqual(differing, []);
  assert.deepEqual(
    matching.flatMap(({ groups }) => groups.flatMap(({ machines }) => machines.map(machineLabel))),
    matching.map(() => "Pond"),
  );
  assert.greaterThan(matching.length, 0);
});
