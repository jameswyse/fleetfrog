import { Effect, Queue, Stream } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { pieceBytes } from "./skillStorage.ts";
import { entry, skillsFor, write } from "./testSkills.ts";

import type { WantedSkills } from "@fleetfrog/protocol/skills/installedSkills";

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const cookie = yield* hub.signIn("owner", "user");
  const mine = skillsFor(yield* makeClient({ url: hub.url, headers: { cookie } }));
  yield* hub.sql`update machines set owner=(select id from users limit 1)`;

  return { hub, mine };
});

test(
  "a connected machine hears about each published version and can read only its account's files",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, mine } = yield* setup;
      assert.equal(yield* hub.agent.ReadSkillList({}, hub.asMachine), null);
      const [fixture] = demoMachines;
      assert(fixture);

      const wanted = yield* Queue.unbounded<WantedSkills>();
      yield* hub.agent
        .Connect(
          {
            info: machineInfo(fixture, hub.now, "1.0.0"),
            capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
          },
          hub.asMachine,
        )
        .pipe(
          Stream.runForEach((command) =>
            command._tag === "Configure" && command.skills
              ? Queue.offer(wanted, command.skills)
              : Effect.void,
          ),
          Effect.forkScoped,
        );

      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      const first = yield* mine.publish();
      assert.deepEqual(yield* Queue.take(wanted), { version: 1, checksum: first.checksum });
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Cut above a bud.") }));
      const second = yield* mine.publish();
      assert.deepEqual(yield* Queue.take(wanted), { version: 2, checksum: second.checksum });
      const list = yield* hub.agent.ReadSkillList({}, hub.asMachine);
      assert.match(list, { version: 2, checksum: second.checksum, items: [{ name: "prune" }] });
      yield* mine.client("RestoreSkills", { after: 2, version: 1 });
      assert.deepEqual(yield* Queue.take(wanted), { version: 3, checksum: first.checksum });

      const long = "Sharpen the blade. ".repeat(20_000);
      yield* mine.edit("prune", write({ "notes.txt": long }));
      yield* mine.publish();
      const files = (yield* hub.agent.ReadSkillList({}, hub.asMachine))?.items[0]?.files;
      const file = files?.find(({ path }) => path === "notes.txt");
      assert(file);

      const read = (headers: typeof hub.asMachine, offset = 0) =>
        hub.agent.ReadSkillContents({ checksum: file.checksum, offset }, headers);

      const pieces = [];

      for (let offset = 0; offset < file.size; offset += pieces.at(-1)?.byteLength ?? 0) {
        const piece = yield* read(hub.asMachine, offset);
        assert(piece && piece.byteLength > 0 && piece.byteLength <= pieceBytes);
        pieces.push(piece);
      }

      assert.equal(pieces.length, Math.ceil(file.size / pieceBytes));
      assert.equal(new TextDecoder().decode(Buffer.concat(pieces)), long);
      assert.equal((yield* read(hub.asMachine, file.size))?.byteLength, 0);

      yield* mine.edit("prune", write({ "draft.txt": "Not published yet." }));

      const drafted = (yield* mine.read).draft[0]?.item?.files.find(
        ({ path }) => path === "draft.txt",
      );

      assert(drafted);

      const readDrafted = hub.agent
        .ReadSkillContents({ checksum: drafted.checksum, offset: 0 }, hub.asMachine)
        .pipe(Effect.map((piece) => piece && new TextDecoder().decode(piece)));

      assert.equal(yield* readDrafted, null);
      yield* mine.publish();
      assert.equal(yield* readDrafted, "Not published yet.");

      yield* hub.signIn("neighbour", "admin");
      const { machineId, token } = yield* hub.addMachine;
      yield* hub.sql`update machines set owner=(select id from users where display_name='neighbour')
        where id=${machineId}`;
      const theirs = { headers: { authorization: `Bearer ${token}` } };
      assert.equal(yield* read(theirs), null);
      assert.equal(yield* hub.agent.ReadSkillList({}, theirs), null);
    }),
  ),
);

test(
  "the newest report from each machine is shown to the account it belongs to",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, mine } = yield* setup;
      const read = mine.client("ReadMachineSkills", {});
      assert.deepEqual(yield* read, { machines: [hub.machineId], reports: [] });

      const report = (version: number, files: readonly string[]) =>
        hub.agent.ReportSkills(
          {
            report: {
              version,
              checksum: "a".repeat(64),
              items: [
                {
                  name: "prune",
                  installed: null,
                  state: { _tag: "Edited", files },
                  extras: [],
                  unlinked: [],
                },
              ],
              overrides: [],
            },
          },
          hub.asMachine,
        );

      yield* report(1, ["SKILL.md"]);
      yield* report(2, ["notes.md"]);

      const {
        machines,
        reports: [shown, ...others],
      } = yield* read;

      assert.deepEqual(machines, [hub.machineId]);
      assert.match(shown, {
        machineId: hub.machineId,
        report: { version: 2, items: [{ state: { files: ["notes.md"] } }] },
      });
      assert.equal(others.length, 0);

      const cookie = yield* hub.signIn("neighbour", "admin");
      const theirs = yield* makeClient({ url: hub.url, headers: { cookie } });
      assert.deepEqual(yield* theirs("ReadMachineSkills", {}), { machines: [], reports: [] });

      const { machineId } = yield* hub.addMachine;
      yield* hub.sql`update machines set owner=(select id from users where display_name='neighbour')
        where id=${machineId}`;
      assert.deepEqual(yield* theirs("ReadMachineSkills", {}), {
        machines: [machineId],
        reports: [],
      });
      assert.deepEqual((yield* read).machines, [hub.machineId]);
    }),
  ),
);
