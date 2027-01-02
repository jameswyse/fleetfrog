import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schedule } from "effect";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

const home = Effect.acquireRelease(
  Effect.sync(() => realpathSync(mkdtempSync(path.join(tmpdir(), "fleetfrog-folders-")))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true })),
);

const large = Uint8Array.from({ length: 600_000 }, (_, index) => index % 251);

test(
  "a machine shows the safe files of the folders it allows, and changes nothing in them",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { machineId, libraryFolders } = hub;
      const admin = { headers: { cookie: yield* hub.signIn("admin") } };

      const folder = yield* home;
      const at = (file: string) => path.join(folder, file);
      const shared = at("Garden");
      const other = at("Shed");
      mkdirSync(at("config"));
      chmodSync(at("config"), 0o700);
      mkdirSync(path.join(shared, "plans"), { recursive: true });
      mkdirSync(path.join(shared, "node_modules/left-pad"), { recursive: true });
      mkdirSync(other);
      writeFileSync(path.join(shared, "notes.md"), "Water the ferns.\n");
      writeFileSync(path.join(shared, "plans/spring.txt"), "Sow the peas.\n");
      writeFileSync(path.join(shared, "seeds.bin"), large);
      writeFileSync(path.join(shared, ".env"), "TOKEN=made-up\n");
      writeFileSync(path.join(shared, "id_rsa"), "made-up key\n");
      writeFileSync(path.join(shared, "node_modules/.modules.yaml"), "");
      writeFileSync(path.join(shared, "node_modules/left-pad/index.js"), "");
      writeFileSync(at("diary.txt"), "Not in the folder.\n");
      symlinkSync(at("diary.txt"), path.join(shared, "diary.txt"));
      writeFileSync(path.join(other, "tools.txt"), "Trowel.\n");

      const onDisk = () =>
        readdirSync(shared, { recursive: true, withFileTypes: true })
          .map((entry) => {
            const file = path.join(entry.parentPath, entry.name);

            return `${file} ${entry.isFile() ? statSync(file).mtimeMs : ""}`;
          })
          .toSorted();

      const before = onDisk();

      const agentUrl = yield* hub.serveAgents;
      writeFileSync(
        at("config/agent.json"),
        JSON.stringify({
          agentUrl: agentUrl.replace("http", "ws"),
          machineId,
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

      const list = (root: string, inside = "") =>
        libraryFolders.read(machineId, { _tag: "List", folder: root, path: inside, after: 0 });

      const read = (inside: string, offset = 0, stamp?: string) =>
        libraryFolders.read(machineId, {
          _tag: "Read",
          folder: shared,
          path: inside,
          offset,
          ...(stamp !== undefined && { stamp }),
        });

      const shown = hub.feed
        .current("admin", true)
        .pipe(
          Effect.map(
            (fleet) => fleet.machines.find(({ id }) => id === machineId)?.libraryFolders ?? null,
          ),
        );

      const shows = (folders: ReadonlyArray<string> | null) =>
        shown.pipe(
          Effect.repeat({
            until: (found) => JSON.stringify(found) === JSON.stringify(folders),
            schedule: Schedule.spaced("100 millis"),
          }),
          Effect.timeout("10 seconds"),
        );

      const allow = (...args: ReadonlyArray<string>) => {
        const allowed = spawnSync(cliPath, ["agent", "allow", ...args], { env, input: "y\n" });
        assert.equal(allowed.status, 0, allowed.stderr.toString());
      };

      assert.deepEqual(yield* list(shared), { _tag: "Offline" });

      allow("management");
      allow("library-folders", shared);
      yield* ChildProcess.make(cliPath, ["agent", "run"], { env, stdout: "ignore" });
      yield* shows([shared]);

      const member = (yield* hub.feed.current("user", true)).machines.find(
        ({ id }) => id === machineId,
      );

      assert.deepEqual(member?.libraryFolders, []);
      assert.match(member?.connection, { capabilities: { libraryFolders: [] } });

      const listed = yield* list(shared);
      assert.match(listed, {
        _tag: "Listed",
        next: null,
        entries: [
          { name: "plans", size: null },
          { name: "notes.md", size: 17 },
          { name: "seeds.bin", size: large.byteLength },
        ],
      });
      assert.match(yield* list(shared, "plans"), {
        _tag: "Listed",
        entries: [{ name: "spring.txt", size: 14 }],
      });

      const notes = yield* read("notes.md");
      assert(notes._tag === "Read");
      assert.equal(new TextDecoder().decode(notes.bytes), "Water the ferns.\n");

      const pieces: Array<Uint8Array> = [];
      let stamp: string | undefined;

      for (let offset = 0; offset < large.byteLength;) {
        const piece = yield* read("seeds.bin", offset, stamp);
        assert(piece._tag === "Read");
        assert(piece.bytes.byteLength > 0);
        pieces.push(piece.bytes);
        offset += piece.bytes.byteLength;
        stamp = piece.stamp;
      }

      assert.deepEqual(Buffer.concat(pieces), Buffer.from(large));

      for (const hidden of [
        ".env",
        "id_rsa",
        "diary.txt",
        "../diary.txt",
        "plans/../../diary.txt",
        "node_modules/left-pad/index.js",
        folder + "/diary.txt",
      ]) {
        assert.match(yield* read(hidden), { _tag: "Failed" }, hidden);
      }

      assert.deepEqual(yield* list(other), { _tag: "Failed", problem: "NotShared" });
      assert.deepEqual(yield* list(folder), { _tag: "Failed", problem: "NotShared" });

      const revisions = hub.agents.online.pipe(
        Effect.map((agents) => agents.get(machineId)?.capabilities.settings?.revision),
      );

      let used: string | undefined;

      const manage = Effect.fnUntraced(function* (
        operation:
          | { readonly _tag: "ShowInLibrary"; readonly path: string }
          | { readonly _tag: "HideFromLibrary"; readonly path: string },
      ) {
        const revision = yield* revisions.pipe(
          Effect.repeat({
            until: (found) => found !== undefined && found !== used,
            schedule: Schedule.spaced("100 millis"),
          }),
          Effect.timeout("10 seconds"),
        );

        assert(revision !== undefined);
        const result = yield* hub.dashboard.ManageAgent({ machineId, revision, operation }, admin);

        if (result.problem === null) {
          used = revision;
        }

        return result;
      });

      assert.match(yield* manage({ _tag: "ShowInLibrary", path: other }), { problem: null });
      yield* shows([shared, other]);
      assert.match(yield* list(other), { _tag: "Listed", entries: [{ name: "tools.txt" }] });

      assert.match(yield* manage({ _tag: "ShowInLibrary", path: folder }), {
        problem: /can't be shown/,
      });
      assert.match(yield* manage({ _tag: "ShowInLibrary", path: "/usr/share" }), {
        problem: /inside the home folder/,
      });

      yield* shows([shared, other]);
      yield* manage({ _tag: "HideFromLibrary", path: other });
      yield* shows([shared]);
      assert.deepEqual(yield* list(other), { _tag: "Failed", problem: "NotShared" });
      yield* manage({ _tag: "HideFromLibrary", path: shared });
      yield* shows(null);
      assert.deepEqual(yield* list(shared), { _tag: "Failed", problem: "NotAllowed" });

      assert.deepEqual(onDisk(), before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
);
