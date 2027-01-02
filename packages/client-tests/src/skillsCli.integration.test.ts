import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Option, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess } from "./testCli.ts";

const folder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "fleetfrog-skills-cli-"))),
  (made) => Effect.sync(() => rmSync(made, { recursive: true })),
);

const skill = (body: string) => `---\nname: prune\ndescription: How to prune.\n---\n\n${body}\n`;

const decodeAnswer = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject));

const checksumIn = Schema.decodeUnknownSync(Schema.Struct({ checksum: Schema.String }));

const requestIn = Schema.decodeUnknownSync(
  Schema.Struct({ result: Schema.Struct({ requestId: Schema.String }) }),
);

const setup = Effect.gen(function* () {
  const hub = yield* installation;
  const cookie = yield* hub.signIn("owner", "user");
  const owner = yield* makeClient({ url: hub.url, headers: { cookie } });
  const grant = yield* hub.grant(cookie, "read");
  const found = (yield* owner("ListGrants", {})).find(({ id }) => id === grant.id);

  yield* owner("Update", {
    id: grant.id,
    revision: found?.revision ?? 0,
    label: "Workshop",
    historyRead: false,
    projects: "all",
    skillsEdit: true,
  });

  const runAll = Effect.fnUntraced(function* (args: readonly string[]) {
    const child = yield* cliProcess(args, { env: grant.env });

    const [output, errors, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );

    return { output, errors, exitCode };
  }, Effect.scoped);

  const run = (...args: readonly string[]) => runAll(args);

  const answer = Effect.fnUntraced(function* (...args: readonly string[]) {
    const { output, errors, exitCode } = yield* run(...args);
    assert.equal<number>(exitCode, 0, errors);

    return decodeAnswer(output);
  });

  const checksumOf = Effect.fnUntraced(function* (name: string) {
    return checksumIn(yield* answer("skills", "show", name)).checksum;
  });

  return { hub, cookie, owner, run, answer, checksumOf };
});

test(
  "the CLI drafts a skill from local files, and the draft is published once it's approved",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, cookie, owner, run, answer, checksumOf } = yield* setup;
      const made = yield* folder;
      const entry = path.join(made, "SKILL.md");
      const script = path.join(made, "cut.sh");
      writeFileSync(entry, skill("Cut above the bud."));
      writeFileSync(script, "echo cut\n");

      assert.match(yield* answer("skills"), { published: null, items: [] });
      const written = yield* answer("skills", "write", "prune", entry);
      assert.equal(written["checksum"], yield* checksumOf("prune"));

      const unchecked = yield* run("skills", "write", "prune", script, "--path", "scripts/cut.sh");
      assert.equal<number>(unchecked.exitCode, 2, unchecked.errors);
      assert.match(unchecked.errors, /skills-show/);

      const typed = yield* answer("skills", "write", "graft", "--text", skill("Join two stems."));
      assert.equal(typed["checksum"], yield* checksumOf("graft"));
      yield* answer("skills", "remove", "graft", "--checksum", yield* checksumOf("graft"));

      const both = yield* run("skills", "write", "prune", entry, "--text", "Other");
      assert(both.exitCode !== 0);
      assert.match(both.errors, /not both/);

      yield* answer(
        "skills",
        "write",
        "prune",
        script,
        "--path",
        "scripts/cut.sh",
        "--executable",
        "--checksum",
        yield* checksumOf("prune"),
      );

      assert.match(yield* answer("skills", "show", "prune", "--path", "scripts/cut.sh"), {
        state: "new in the draft",
        files: [{ path: "SKILL.md" }, { path: "scripts/cut.sh", executable: true }],
        content: { text: "echo cut\n" },
      });

      const asked = yield* answer("skills", "publish", "--names", "prune");
      assert.match(asked, { applied: "ApprovalRequested", result: { state: "Waiting" } });
      const { requestId } = requestIn(asked).result;
      assert.match((yield* owner("ReadSkills", {})).requests, [
        { id: requestId, client: "Workshop", names: ["prune"] },
      ]);

      const options = { headers: { cookie } };

      const shown = yield* hub.dashboard
        .WatchApproval({ id: requestId }, options)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert(shown._tag === "Waiting");
      yield* hub.dashboard.Approve({ id: requestId, revision: shown.revision }, options);

      assert.match(yield* answer("skills"), {
        published: { version: 1 },
        draftChanges: 0,
        items: [{ name: "prune", state: "published", files: 2 }],
      });

      yield* answer(
        "skills",
        "remove",
        "prune",
        "--path",
        "scripts/cut.sh",
        "--checksum",
        yield* checksumOf("prune"),
      );
      assert.match(yield* answer("skills", "show", "prune"), {
        state: "edited in the draft",
        files: [{ path: "SKILL.md" }],
      });
      assert.match(yield* answer("skills", "show", "prune", "--version", "1"), {
        version: 1,
        files: [{ path: "SKILL.md" }, { path: "scripts/cut.sh" }],
      });

      yield* answer("skills", "discard", "prune", "--checksum", yield* checksumOf("prune"));
      assert.match(yield* answer("skills"), { draftChanges: 0, items: [{ state: "published" }] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
