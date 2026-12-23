import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Installation } from "./installation.ts";

const script = (name: string) =>
  readFileSync(new URL(`../../apps/hub/sql/${name}.sql`, import.meta.url), "utf8");

export function reviewRestoredAccess(restored: Installation) {
  const query = (sql: string) =>
    restored
      .compose(["exec", "-T", "postgres", "psql", "-XAtq", "-U", "fleetfrog", "fleetfrog"], sql)
      .toString()
      .trim();

  function reconcile(machines: readonly string[], purges: readonly unknown[]) {
    const set = (name: string, value: unknown) =>
      `\\set ${name} ${Buffer.from(JSON.stringify(value)).toString("base64")}\n`;

    query(set("machines_base64", machines) + set("purges_base64", purges) + script("reconcile"));
  }

  query(script("quarantine"));
  assert.equal(query("select count(*) from hub.dashboard_sessions"), "0", "A sign-in survived");

  const machine = query("select id from hub.machines");
  const deleted = { owner: query("select id from hub.users"), session: randomUUID() };

  assert.throws(() => reconcile([randomUUID()], [deleted]), "An unknown machine was accepted");
  reconcile([machine], [deleted]);
  assert.equal(
    query("select session from hub.history_sessions where purged"),
    deleted.session,
    "A deleted session could be collected again",
  );
}
