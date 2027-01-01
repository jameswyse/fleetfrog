import { Effect, Queue, Stream } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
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

      const file = list?.items[0]?.files[0];
      assert(file);

      const read = (headers: typeof hub.asMachine) =>
        hub.agent.ReadSkillContents({ checksum: file.checksum }, headers);

      assert.match(
        new TextDecoder().decode((yield* read(hub.asMachine)) ?? undefined),
        /Cut above a bud/,
      );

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
      assert.deepEqual(yield* read, []);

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
      const [shown, ...others] = yield* read;
      assert.match(shown, {
        machineId: hub.machineId,
        report: { version: 2, items: [{ state: { files: ["notes.md"] } }] },
      });
      assert.equal(others.length, 0);

      const cookie = yield* hub.signIn("neighbour", "admin");
      const theirs = yield* makeClient({ url: hub.url, headers: { cookie } });
      assert.deepEqual(yield* theirs("ReadMachineSkills", {}), []);
    }),
  ),
);
