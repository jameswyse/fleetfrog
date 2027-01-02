import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { machine } from "../fleet/testFleet.ts";
import { machineSkillStatus } from "./machineSkillStatus.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { InstalledItem, InstalledSkills } from "@fleetfrog/protocol/skills/installedSkills";

const checksum = "a".repeat(64);
const published = { number: 4, checksum };
const oar: Machine = { ...machine, customName: "Oar", allowsSkills: true };
const away: Machine = { ...oar, connection: { _tag: "Offline", lastSeenAt: null } };

const item = (
  name: string,
  state: InstalledItem["state"] = { _tag: "Installed" },
  notes: Partial<Pick<InstalledItem, "extras" | "unlinked">> = {},
): InstalledItem => ({ name, installed: checksum, state, extras: [], unlinked: [], ...notes });

const installed = item("mulch");
const edited = item("prune", { _tag: "Edited", files: ["SKILL.md"] });
const clash = item("graft", { _tag: "InTheWay", paths: ["~/.agents/skills/graft"] });
const failed = item("compost", { _tag: "Failed", message: "The disk is full." });

const reportOf = (items: readonly InstalledItem[], changes: Partial<InstalledSkills> = {}) => ({
  machineId: machine.id,
  checkedAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
  report: { version: 4, checksum, items, overrides: [], ...changes },
});

const old = reportOf([installed], { version: 3, checksum: "b".repeat(64) });

test("a version counts as installed only when the machine installed some of it", () => {
  const installedBy = (items: Parameters<typeof reportOf>[0]) =>
    machineSkillStatus(away, reportOf(items), published).installed;

  assert.equal(installedBy([failed]), null);
  assert.equal(installedBy([installed, failed]), 4);
  assert.equal(installedBy([]), 4);
});

test("a machine that doesn't allow skills isn't syncing, whatever it last reported", () => {
  for (const allowsSkills of [false, undefined]) {
    const { allowsSkills: _, ...rest } = away;
    const denied = allowsSkills === undefined ? rest : { ...rest, allowsSkills };

    assert.match(machineSkillStatus(denied, reportOf([installed, failed]), published), {
      status: "NotSyncing",
      needsAttention: true,
      canAllow: true,
      installed: 4,
      detail: "Skills permission off",
      problems: { Failed: [], Clash: [], Edited: [] },
    });
  }

  assert.equal(
    machineSkillStatus({ ...oar, allowsSkills: false }, undefined, published).installed,
    null,
  );
});

test("a machine whose agent can't install skills isn't offered the permission", () => {
  const unsupported = { ...machine, info: { ...machine.info, supports: [] } };

  assert.match(machineSkillStatus(unsupported, undefined, published), {
    status: "NotSyncing",
    canAllow: false,
    detail: "Not available on this machine",
  });
});

test("an offline machine without the published version installs it on reconnect", () => {
  assert.match(machineSkillStatus(away, old, published), {
    status: "Offline",
    installed: 3,
    detail: "Installs v4 on reconnect",
  });
  assert.match(machineSkillStatus(away, undefined, published), {
    status: "Offline",
    installed: null,
  });
});

test("an offline machine with the published version is up to date, unless an item has a problem", () => {
  assert.equal(machineSkillStatus(away, reportOf([installed]), published).status, "UpToDate");
  assert.match(machineSkillStatus(away, reportOf([installed, edited]), published), {
    status: "Offline",
    detail: "prune · SKILL.md",
    problems: { Edited: [{ name: "prune", lines: ["SKILL.md"] }] },
  });
});

test("an online machine waits until it reports the published version and contents", () => {
  const sameNumber = reportOf([installed], { checksum: "b".repeat(64) });

  for (const report of [undefined, old, sameNumber]) {
    assert.match(machineSkillStatus(oar, report, published), {
      status: "Waiting",
      needsAttention: true,
      detail: "Installing v4",
    });
  }
});

test("a failure outranks a clash, and a clash outranks an edit", () => {
  const statusOf = (...items: readonly InstalledItem[]) => {
    const { status, detail } = machineSkillStatus(oar, reportOf(items), published);

    return [status, detail];
  };

  assert.deepEqual(statusOf(edited, clash, failed, installed), [
    "Failed",
    "compost · The disk is full.",
  ]);
  assert.deepEqual(statusOf(edited, clash, installed), ["Clash", "graft · Path in the way"]);
  assert.deepEqual(statusOf(edited, installed), ["Edited", "prune · SKILL.md"]);
  assert.deepEqual(statusOf(installed), ["UpToDate", "All files installed"]);
});

test("the detail counts files and items when there are several", () => {
  const files = item("prune", { _tag: "Edited", files: ["SKILL.md", "cuts.md"] });
  const another = item("sow", { _tag: "Edited", files: ["SKILL.md"] });

  const detailOf = (items: readonly InstalledItem[]) =>
    machineSkillStatus(oar, reportOf(items), published).detail;

  assert.equal(detailOf([files]), "prune · 2 files");
  assert.equal(detailOf([files, another]), "prune and 1 more");
});

test("the rest of the set counts as installed only when an item has no problem", () => {
  assert.equal(machineSkillStatus(oar, reportOf([edited]), published).restInstalled, false);
  assert.equal(
    machineSkillStatus(oar, reportOf([edited, installed]), published).restInstalled,
    true,
  );
});

test("extra files, missing links and overrides are noted without needing attention", () => {
  const items = [
    installed,
    item("prune", { _tag: "Installed" }, { extras: ["sample.log"] }),
    item("graft", { _tag: "Installed" }, { unlinked: ["~/.claude/skills/graft"] }),
  ];

  const overrides = ["~/.codex/AGENTS.override.md"];

  assert.match(machineSkillStatus(oar, reportOf(items, { overrides }), published), {
    status: "UpToDate",
    needsAttention: false,
    extras: [{ name: "prune", lines: ["sample.log"] }],
    unlinked: [{ name: "graft", lines: ["~/.claude/skills/graft"] }],
    overrides,
  });
  assert.deepEqual(
    machineSkillStatus({ ...oar, allowsSkills: false }, reportOf(items, { overrides }), published)
      .overrides,
    [],
  );
});
