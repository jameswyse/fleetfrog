import { Effect, Exit } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { maximumSkillBytes, maximumSkillFiles } from "@fleetfrog/protocol/skills/skillSet";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { entry, skillsFor, skillsInstallation, write } from "./testSkills.ts";

const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect);

test(
  "a published version holds every skill, and later edits wait in the draft",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine, hub, cookie } = yield* skillsInstallation;
      assert.deepEqual(yield* mine.read, {
        published: null,
        draft: [],
        versions: [],
        requests: [],
      });

      yield* mine.edit(
        "prune",
        write({ "SKILL.md": entry("prune"), "scripts/cut.sh": "#!/bin/sh\n" }, "scripts/cut.sh"),
      );
      yield* mine.edit("AGENTS.md", write({ "AGENTS.md": "Be kind to the trees.\n" }));
      assert.match(yield* mine.read, {
        published: null,
        draft: [
          { name: "AGENTS.md", editedBy: null },
          { name: "prune", item: { description: "How to prune." } },
        ],
      });
      assert.match(yield* mine.publish(), { number: 1, changed: ["AGENTS.md", "prune"] });

      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Cut above a bud.") }));
      const { published, draft, versions } = yield* mine.read;
      assert.equal(published?.items.length, 2);
      assert.match(draft, [
        {
          name: "prune",
          item: {
            files: [
              { path: "SKILL.md", executable: false },
              { path: "scripts/cut.sh", executable: true },
            ],
          },
        },
      ]);
      assert.equal(versions.length, 1);
      assert.match(yield* mine.publish(), { number: 2, changed: ["prune"] });

      const first = yield* mine.client("ReadSkillVersion", { version: 1 });
      const old = first.items.find(({ name }) => name === "prune")?.files[0];
      assert(old);
      const oldText = yield* mine.client("ReadSkillFile", { checksum: old.checksum });
      assert.match(new TextDecoder().decode(oldText), /Water the trees\.\n$/);

      const { entries } = yield* hub.readActivity(cookie, { filter: { kinds: ["Skills"] } });
      assert.equal(entries.length, 2);
    }),
  ),
);

test(
  "publishing some changes leaves the others in the draft",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine } = yield* skillsInstallation;
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      yield* mine.edit("graft", write({ "SKILL.md": entry("graft") }));
      yield* mine.publish("prune");
      const { published, draft } = yield* mine.read;
      assert.match(published?.items, [{ name: "prune" }]);
      assert.match(draft, [{ name: "graft" }]);
      assert.match(yield* mine.text("graft", "SKILL.md"), /Water the trees\./);
    }),
  ),
);

test(
  "an edit or publish based on an older draft is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine } = yield* skillsInstallation;
      const { checksum } = yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Newer.") }));

      for (const late of [
        mine.client("EditSkillsDraft", {
          name: "prune",
          checksum,
          edit: write({ "SKILL.md": entry("prune", "Older.") }),
        }),
        mine.client("PublishSkills", { after: null, changes: [{ name: "prune", checksum }] }),
      ]) {
        assert.equal((yield* refusal(late))._tag, "ActionChanged");
      }

      assert.match(yield* mine.text("prune", "SKILL.md"), /Newer\./);

      const draft = (yield* mine.read).draft.map(({ name, item }) => ({
        name,
        checksum: item?.checksum ?? null,
      }));

      const [change] = draft;
      assert(change);
      yield* mine.publish();
      assert.equal(
        (yield* refusal(mine.client("PublishSkills", { after: null, changes: [change] })))._tag,
        "ActionChanged",
      );
    }),
  ),
);

test(
  "undoing an edit, by hand or by discarding it, empties the draft",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine, hub } = yield* skillsInstallation;
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      yield* mine.publish();

      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Typo") }));
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      assert.deepEqual((yield* mine.read).draft, []);

      yield* mine.edit("prune", { _tag: "RemoveItem" });
      assert.match((yield* mine.read).draft, [{ name: "prune", item: null }]);
      assert.match(yield* refusal(mine.edit("prune", write({ "SKILL.md": entry("prune") }))), {
        reason: "prune is removed in the draft. Discard that change first.",
      });
      assert.match((yield* mine.read).draft, [{ name: "prune", item: null }]);
      yield* mine.edit("prune", { _tag: "DiscardChange" });
      assert.deepEqual((yield* mine.read).draft, []);

      yield* mine.edit("prune", { _tag: "RemoveItem" });
      yield* mine.publish();
      assert.deepEqual((yield* mine.read).published?.items, []);

      const kept = yield* hub.sql`select count(*)::int as files from skill_contents`;
      assert.deepEqual(kept, [{ files: 1 }]);
    }),
  ),
);

test(
  "restoring an earlier version publishes it again and keeps unpublished edits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine } = yield* skillsInstallation;
      yield* mine.edit(
        "prune",
        write({ "SKILL.md": entry("prune", "One."), "tools.md": "Secateurs" }),
      );
      yield* mine.publish();
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Two.") }));
      yield* mine.edit("graft", write({ "SKILL.md": entry("graft") }));
      yield* mine.publish();
      yield* mine.edit("prune", write({ "tools.md": "Secateurs and a saw" }));
      yield* mine.edit("graft", write({ "SKILL.md": entry("graft", "Use wax.") }));

      assert.match(yield* mine.client("RestoreSkills", { after: 2, version: 1 }), {
        number: 3,
        restoredFrom: 1,
      });
      const { published, draft } = yield* mine.read;
      assert.match(published?.items, [{ name: "prune" }]);
      assert.match(draft, [{ name: "graft" }, { name: "prune" }]);
      assert.match(yield* mine.text("prune", "SKILL.md"), /One\./);
      assert.equal(yield* mine.text("prune", "tools.md"), "Secateurs and a saw");
      assert.match(yield* mine.text("graft", "SKILL.md"), /Use wax\./);

      assert.equal(
        (yield* refusal(mine.client("RestoreSkills", { after: 2, version: 1 })))._tag,
        "ActionChanged",
      );

      for (const version of [1, 9]) {
        assert.equal(
          (yield* refusal(mine.client("RestoreSkills", { after: 3, version })))._tag,
          "InvalidAction",
        );
      }
    }),
  ),
);

test(
  "a skill needs a readable SKILL.md, and an instruction file is only itself",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine } = yield* skillsInstallation;

      const tooMany = Object.fromEntries(
        Array.from({ length: maximumSkillFiles }, (_, index) => [`notes/${index}.md`, "x"]),
      );

      const manyFields = Array.from({ length: 20_000 }, (_, index) => `field${index}: 1\n`).join(
        "",
      );

      for (const [name, files] of [
        ["prune", { "README.md": "No entry file" }],
        ["prune", { "SKILL.md": "No fields" }],
        ["prune", { "SKILL.md": "---\nname: prune\n---\n" }],
        ["prune", { "SKILL.md": "---\nname: [\n---\n" }],
        ["prune", { "SKILL.md": '---\nname: prune\ndescription: "a\\0b"\n---\n' }],
        ["prune", { "SKILL.md": '---\nname: prune\ndescription: "a\\uD800b"\n---\n' }],
        ["prune", { "SKILL.md": entry("prune").replace("---\n", `---\n${manyFields}`) }],
        ["prune", { "SKILL.md": entry("prune"), "skill.md": "Same name on a Mac" }],
        ["prune", { "SKILL.md": entry("prune"), ...tooMany }],
        ["AGENTS.md", { "AGENTS.md": "Fine", "notes.md": "Not fine" }],
      ] as const) {
        assert.match(yield* refusal(mine.edit(name, write(files))), { _tag: "InvalidAction" });
      }

      assert.match(
        yield* refusal(mine.edit("AGENTS.md", write({ "AGENTS.md": "#!/bin/sh" }, "AGENTS.md"))),
        { _tag: "InvalidAction" },
      );

      const binary = {
        _tag: "ChangeFiles" as const,
        write: [{ path: "AGENTS.md", contents: new Uint8Array([0xff, 0xfe, 0x00]) }],
        remove: [],
      };

      assert.match(yield* refusal(mine.edit("AGENTS.md", binary)), { reason: /UTF-8/ });
      assert.deepEqual((yield* mine.read).draft, []);
    }),
  ),
);

test(
  "a skill stays within 16 MiB across several edits and keeps files byte for byte",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine } = yield* skillsInstallation;
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      const part = 1_400_000;
      const bytes = Uint8Array.from({ length: part }, (_, index) => index % 256);

      const add = (path: string) =>
        mine.edit("prune", { _tag: "ChangeFiles", write: [{ path, contents: bytes }], remove: [] });

      const fits = Math.floor(maximumSkillBytes / part);

      for (let index = 0; index < fits; index++) {
        yield* add(`model-${index}.bin`);
      }

      assert.match(yield* refusal(add("one-more.bin")), { reason: /16 MiB/ });

      const file = (yield* mine.read).draft[0]?.item?.files.find(
        ({ path }) => path === "model-0.bin",
      );

      assert(file);
      const read = yield* mine.client("ReadSkillFile", { checksum: file.checksum });
      assert(Buffer.from(read).equals(Buffer.from(bytes)));
    }),
  ),
);

test(
  "a file too large for one request arrives in pieces, and replaced contents aren't kept",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine, hub } = yield* skillsInstallation;
      const kept = hub.sql`select checksum from skill_contents`;
      const piece = Uint8Array.from({ length: 1_400_000 }, (_, index) => index % 251);

      const send = (append: boolean) =>
        mine.edit("prune", {
          _tag: "ChangeFiles",
          write: [{ path: "model.bin", contents: piece, append }],
          remove: [],
        });

      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      yield* send(false);
      yield* send(true);
      yield* send(true);

      const twice = { path: "model.bin", contents: piece, append: true };
      assert.equal(
        Exit.isFailure(
          yield* Effect.exit(
            mine.edit("prune", { _tag: "ChangeFiles", write: [twice, twice], remove: [] }),
          ),
        ),
        true,
      );

      const files = (yield* mine.read).draft[0]?.item?.files ?? [];
      const model = files.find(({ path }) => path === "model.bin");
      assert(model);
      const read = yield* mine.client("ReadSkillFile", { checksum: model.checksum });
      assert(Buffer.from(read).equals(Buffer.concat([piece, piece, piece])));
      assert.deepEqual(
        new Set((yield* kept).map(({ checksum }) => checksum)),
        new Set(files.map(({ checksum }) => checksum)),
      );

      yield* mine.publish();
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune", "Changed.") }));
      yield* mine.edit("prune", { _tag: "DiscardChange" });
      assert.equal((yield* kept).length, 2);
    }),
  ),
);

test(
  "people see only their own skills, and a client needs every project to read them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { mine, agent, hub, cookie, allow } = yield* skillsInstallation;
      yield* mine.edit("prune", write({ "SKILL.md": entry("prune") }));
      yield* mine.publish();
      const checksum = (yield* mine.read).published?.items[0]?.files[0]?.checksum;
      assert(checksum);

      const other = skillsFor(
        yield* makeClient({ url: hub.url, headers: { cookie: yield* hub.signIn("other") } }),
      );

      assert.deepEqual(yield* other.read, {
        published: null,
        draft: [],
        versions: [],
        requests: [],
      });
      assert.equal(
        (yield* refusal(other.client("ReadSkillFile", { checksum })))._tag,
        "InvalidAction",
      );

      assert.equal((yield* agent.read).published?.number, 1);
      const edit = write({ "SKILL.md": entry("prune", "From an agent") });
      assert.equal((yield* refusal(agent.edit("prune", edit)))._tag, "Denied");
      yield* allow(true);
      yield* agent.edit("prune", edit);
      assert.match((yield* mine.read).draft, [{ name: "prune", editedBy: "Workshop" }]);
      yield* mine.edit("prune", { _tag: "RemoveItem" });
      assert.match((yield* mine.read).draft, [{ name: "prune", item: null, editedBy: null }]);
      yield* mine.edit("prune", { _tag: "DiscardChange" });
      yield* agent.edit("prune", edit);

      for (const publish of [
        agent.publish(),
        agent.client("RestoreSkills", { after: 1, version: 1 }),
      ]) {
        assert.equal((yield* refusal(publish))._tag, "Denied");
      }

      const project = crypto.randomUUID();
      yield* mine.client("Create", {
        projectId: project,
        commandId: crypto.randomUUID(),
        name: "Orchard",
      });
      const limited = skillsFor((yield* hub.grant(cookie, "read", [project])).client);
      assert.equal((yield* refusal(limited.read))._tag, "Denied");
    }),
  ),
);
