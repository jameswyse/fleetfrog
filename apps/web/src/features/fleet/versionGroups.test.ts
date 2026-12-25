import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machine } from "./testFleet.ts";
import { compareVersions } from "./versionGroups.ts";

import type { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

const named = (index: number, customName: string) => ({
  ...machine,
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-00000000000${index}`),
  customName,
});

test("machines group by version, with the newest first and those without one last", () => {
  const seenAt = DateTime.makeUnsafe("2026-06-10T00:00:00Z");

  const sessionsOff = { repositories: true, sessions: false };

  const [barn, creek, dam, hill, shed, mill] = [
    named(1, "Barn"),
    named(2, "Creek"),
    named(3, "Dam"),
    named(4, "Hill"),
    { ...named(5, "Shed"), features: sessionsOff },
    { ...named(6, "Mill"), features: sessionsOff, t3CodeVersion: "0.9.1" },
  ] as const;

  const ran = (
    { id }: Pick<typeof barn, "id">,
    version: string,
    tool: SessionVersion["tool"] = "codex",
  ): SessionVersion => ({ machine: id, tool, version, seenAt });

  const { tools, groupsOf } = compareVersions(
    [hill, shed, mill, dam, creek, { ...barn, t3CodeVersion: "0.9.1" }],
    [
      ran(hill, "0.99.0"),
      ran(dam, "0.150.0"),
      ran(barn, "0.99.0"),
      ran(creek, "2.4.0", "pi"),
      ran(creek, "3.1.0", "zcode"),
      ran(mill, "0.150.0"),
    ],
  );

  const listed = groupsOf("codex").map(({ version, machines }) => [
    version,
    ...machines.map(({ name }) => name),
  ]);

  assert.deepEqual(tools, ["codex", "pi", "zcode", "t3-code"]);
  assert.deepEqual(listed, [
    ["0.150.0", "Dam"],
    ["0.99.0", "Barn", "Hill"],
    [null, "Creek", "Mill"],
  ]);
});
