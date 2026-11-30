import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { createProjectFolder } from "./createProjectFolder.ts";

import type { AuditEntry } from "../audit/auditLog.ts";
import type { AgentPolicy } from "../config/agentPolicy.ts";

const setUp = (options: {
  readonly roots: ReadonlyArray<string>;
  readonly archiveFolder?: string;
  readonly policy?: AgentPolicy;
}) =>
  Effect.gen(function* () {
    const home = yield* temporaryDirectory("fleetfrog-folders-");
    const audit: Array<AuditEntry> = [];

    const create = (folder: string) =>
      createProjectFolder({
        path: folder,
        roots: options.roots,
        archiveFolder: options.archiveFolder ?? null,
        home,
        loadPolicy: Effect.succeed(options.policy ?? { allowedTiers: ["git"] }),
        audit: (entry) => Effect.sync(() => audit.push(entry)),
      });

    return { home, audit, create };
  });

describe("createProjectFolder", () => {
  test(
    "creates a missing project folder with its parents, and records it",
    testEffect(() =>
      Effect.gen(function* () {
        const { home, audit, create } = yield* setUp({ roots: ["~/Other Projects/client"] });

        assert.deepEqual(yield* create("~/Other Projects/client"), { _tag: "Created" });
        assert.equal(statSync(path.join(home, "Other Projects", "client")).isDirectory(), true);
        assert.deepEqual(audit, [
          { event: "FolderCreated", path: path.join(home, "Other Projects", "client") },
        ]);
      }),
    ),
  );

  test(
    "leaves a folder that is already there alone",
    testEffect(() =>
      Effect.gen(function* () {
        const { home, audit, create } = yield* setUp({ roots: ["~/Code"] });

        mkdirSync(path.join(home, "Code"));

        assert.deepEqual(yield* create("~/Code"), { _tag: "AlreadyThere" });
        assert.deepEqual(audit, []);
      }),
    ),
  );

  test(
    "creates nothing that isn't a project folder, is hidden or is refused",
    testEffect(() =>
      Effect.gen(function* () {
        const configured = yield* setUp({ roots: ["~/Code", "~/.config/autostart"] });

        assert.equal((yield* configured.create("~/Elsewhere"))._tag, "Failed");
        assert.equal((yield* configured.create("~/.config/autostart"))._tag, "Failed");
        assert.equal(existsSync(path.join(configured.home, "Elsewhere")), false);
        assert.equal(existsSync(path.join(configured.home, ".config")), false);

        const denied = yield* setUp({ roots: ["~/Code"], policy: { allowedTiers: [] } });

        assert.equal((yield* denied.create("~/Code"))._tag, "Failed");
        assert.equal(existsSync(path.join(denied.home, "Code")), false);
      }),
    ),
  );

  test(
    "says so when a file is in the folder's place",
    testEffect(() =>
      Effect.gen(function* () {
        const { home, create } = yield* setUp({ roots: ["~/Code"] });

        writeFileSync(path.join(home, "Code"), "not a folder");

        assert.match(yield* create("~/Code"), { _tag: "Failed" });
      }),
    ),
  );

  test(
    "creates the Archive folder only when cleanup actions are allowed",
    testEffect(() =>
      Effect.gen(function* () {
        const allowed = yield* setUp({
          roots: ["~/Projects"],
          archiveFolder: "~/Projects/Archive",
          policy: { allowedTiers: ["git", "cleanup"] },
        });

        assert.match(yield* allowed.create("~/Projects/Archive"), { _tag: "Created" });
        assert.equal(statSync(path.join(allowed.home, "Projects", "Archive")).isDirectory(), true);

        const denied = yield* setUp({ roots: ["~/Projects"], archiveFolder: "~/Projects/Archive" });

        assert.match(yield* denied.create("~/Projects/Archive"), { _tag: "Failed" });
        assert.equal(existsSync(path.join(denied.home, "Projects", "Archive")), false);
      }),
    ),
  );
});
