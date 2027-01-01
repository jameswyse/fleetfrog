import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schedule } from "effect";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

const home = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "fleetfrog-skills-"))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true })),
);

const skill = (body: string) => `---\nname: prune\ndescription: How to prune.\n---\n\n${body}\n`;
const large = Uint8Array.from({ length: 1_400_000 }, (_, index) => index % 251);

test(
  "published skills and instructions reach a machine that allows them, and edits there are kept",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const cookie = yield* hub.signIn("owner");
      const client = yield* makeClient({ url: hub.url, headers: { cookie } });
      yield* hub.sql`update machines set owner=(select id from users limit 1)`;

      const folder = yield* home;
      const at = (file: string) => path.join(folder, file);
      const read = (file: string) => readFileSync(at(file), "utf8");
      mkdirSync(at("config"));
      chmodSync(at("config"), 0o700);
      mkdirSync(at(".codex"));
      mkdirSync(at(".agents/skills/mine"), { recursive: true });
      writeFileSync(at(".agents/skills/mine/SKILL.md"), "Not FleetFrog's");

      const agentUrl = yield* hub.serveAgents;
      writeFileSync(
        at("config/agent.json"),
        JSON.stringify({
          agentUrl: agentUrl.replace("http", "ws"),
          machineId: hub.machineId,
          token: hub.token,
        }),
        { mode: 0o600 },
      );
      writeFileSync(at("config/menu-bar.json"), '{"visible":false}');

      const env = {
        PATH: "/usr/bin:/bin",
        HOME: folder,
        XDG_STATE_HOME: folder,
        FLEETFROG_INSTANCE: "client-tests",
        FLEETFROG_CONFIG_DIR: at("config"),
      };

      const edit = Effect.fnUntraced(function* (
        name: string,
        file: string,
        contents: Uint8Array,
        options: { readonly append?: boolean; readonly executable?: boolean } = {},
      ) {
        const { published, draft } = yield* client("ReadSkills", {});
        const change = draft.find((each) => each.name === name);
        const item = change ? change.item : published?.items.find((each) => each.name === name);

        return yield* client("EditSkillsDraft", {
          name,
          checksum: item?.checksum ?? null,
          edit: {
            _tag: "ChangeFiles",
            write: [{ path: file, contents, ...options }],
            remove: [],
          },
        });
      });

      const publish = Effect.gen(function* () {
        const { published, draft } = yield* client("ReadSkills", {});

        const [first, ...others] = draft.map(({ name, item }) => ({
          name,
          checksum: item?.checksum ?? null,
        }));

        assert(first);

        return yield* client("PublishSkills", {
          after: published?.number ?? null,
          changes: [first, ...others],
        });
      });

      const reportOf = (version: number) =>
        client("ReadMachineSkills", {}).pipe(
          Effect.map(({ reports: [machine] }) => machine?.report),
          Effect.repeat({
            until: (report) => report?.version === version,
            schedule: Schedule.spaced("100 millis"),
          }),
          Effect.timeout("10 seconds"),
        );

      const text = (value: string) => new TextEncoder().encode(value);
      yield* edit("prune", "SKILL.md", text(skill("Cut above a bud.")));
      yield* edit("prune", "scripts/cut.sh", text("#!/bin/sh\n"), { executable: true });
      yield* edit("prune", "model.bin", large);

      for (let piece = 1; piece < 10; piece++) {
        yield* edit("prune", "model.bin", large, { append: true });
      }

      yield* edit("AGENTS.md", "AGENTS.md", text("Be kind to the trees.\n"));
      yield* publish;

      const allowed = spawnSync(cliPath, ["agent", "allow", "skills"], { env, input: "y\n" });
      assert.equal(allowed.status, 0, allowed.stderr.toString());
      yield* ChildProcess.make(cliPath, ["agent", "run"], { env, stdout: "ignore" });

      const first = yield* reportOf(1);
      assert.match(first, {
        items: [
          { name: "AGENTS.md", state: { _tag: "Installed" }, unlinked: [] },
          { name: "prune", state: { _tag: "Installed" }, unlinked: [] },
        ],
      });
      assert.match(read(".agents/skills/prune/SKILL.md"), /Cut above a bud/);
      assert.equal(statSync(at(".agents/skills/prune/scripts/cut.sh")).mode & 0o111, 0o111);
      assert.equal(statSync(at(".agents/skills/prune/model.bin")).size, large.byteLength * 10);
      assert.match(read(".claude/skills/prune/SKILL.md"), /Cut above a bud/);
      assert.equal(readlinkSync(at(".codex/AGENTS.md")), at(".agents/AGENTS.md"));
      assert.equal(read(".codex/AGENTS.md"), "Be kind to the trees.\n");

      yield* edit("AGENTS.md", "AGENTS.md", text("Water them too.\n"));
      yield* publish;
      yield* reportOf(2);
      assert.equal(read(".codex/AGENTS.md"), "Water them too.\n");

      writeFileSync(at(".agents/skills/prune/SKILL.md"), skill("My own words."));
      yield* edit("prune", "SKILL.md", text(skill("Cut below a bud.")));
      yield* publish;
      const third = yield* reportOf(3);
      assert.match(
        third?.items.find(({ name }) => name === "prune"),
        {
          state: { _tag: "Edited", files: ["SKILL.md"] },
        },
      );
      assert.match(read(".agents/skills/prune/SKILL.md"), /My own words/);
      assert.equal(read(".agents/skills/mine/SKILL.md"), "Not FleetFrog's");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
);
