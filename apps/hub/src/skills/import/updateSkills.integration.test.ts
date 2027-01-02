import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { write } from "../testSkills.ts";
import { chosen, reason, skill, withRepositories } from "./testImportHub.ts";
import { archiveOf, type TestRepository } from "./testSkillRepository.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { SkillSources } from "@fleetfrog/protocol/skills/skillUpdate";

const first = "1".repeat(40);
const second = "2".repeat(40);
const third = "3".repeat(40);
const fourth = "4".repeat(40);
const fifth = "5".repeat(40);
const sixth = "6".repeat(40);

const winter = skill("prune", "Cut in winter.\nSharpen the blade.\nWear gloves.");
const lateWinter = skill("prune", "Cut in late winter.\nSharpen the blade.\nWear gloves.");

const original = {
  "README.md": "Tools.\n",
  "skills/prune/SKILL.md": winter,
  "skills/prune/notes.md": "Dry days only.\n",
  "skills/prune/tips.md": "Start at the top.\n",
};

const renamed = { ...original, "README.md": "Tools for the orchard.\n" };

const revised = {
  ...renamed,
  "skills/prune/SKILL.md": lateWinter,
  "skills/prune/notes.md": "Dry, still days only.\n",
  "skills/prune/cut.sh": { text: "#!/bin/sh\n", executable: true as const },
};

const frosted = { ...revised, "skills/prune/notes.md": "Never in frost.\n" };

const orchard = async () => {
  const tools: TestRepository = {
    refs: {
      main: first,
      [first]: first,
      [second]: second,
      [third]: third,
      [fourth]: fourth,
      [fifth]: fifth,
      [sixth]: sixth,
    },
    archives: {
      [first]: await archiveOf(original),
      [second]: await archiveOf(renamed),
      [third]: await archiveOf(revised),
      [fourth]: await archiveOf(frosted),
      [fifth]: await archiveOf({ "README.md": "Moved away.\n" }),
      [sixth]: await archiveOf({
        ...frosted,
        "skills/prune/lost.md": { link: `${"x".repeat(120)}\u0000y` },
      }),
    },
  };

  return { "orchard/tools": tools };
};

const bring = Effect.fnUntraced(function* (client: Client) {
  const found = yield* client("FindRepositorySkills", { repository: "orchard/tools" });
  yield* client("ImportSkills", chosen(found, "skills/prune"));
});

const checked = (client: Client) =>
  Effect.map(client("CheckSkillSources", {}), ({ sources }) =>
    sources.map(({ name, source, failure, update }) => ({
      name,
      from: source.commit,
      failure,
      update,
    })),
  );

const updates = ({ sources }: SkillSources) => sources.map(({ update }) => update);

const apply = Effect.fnUntraced(function* (
  client: Client,
  choices: ReadonlyArray<
    | { readonly path: string; readonly take: "mine" | "theirs" }
    | { readonly path: string; readonly text: string }
  > = [],
) {
  const { current, update } = yield* client("ReadSkillUpdate", { name: "prune" });

  return yield* client("ApplySkillUpdate", {
    name: "prune",
    checksum: current.checksum,
    commit: update.source?.commit ?? "",
    choices: choices.map((choice) =>
      "text" in choice
        ? { path: choice.path, contents: new TextEncoder().encode(choice.text) }
        : choice,
    ),
  });
});

test(
  "a skill has an update only when its own files change, and applying it moves the draft to the new copy",
  liveEffect(() =>
    withRepositories(orchard, ({ client, mine, agent, repositories, requests }) =>
      Effect.gen(function* () {
        const { refs } = repositories["orchard/tools"];
        const downloads = () => requests.filter(({ url }) => url.includes("codeload")).length;

        yield* bring(client);
        yield* mine.publish();

        const before = downloads();
        const upToDate = [{ name: "prune", from: first, failure: null, update: null }];

        assert.deepEqual(yield* checked(client), upToDate);
        assert.equal(downloads(), before);

        refs["main"] = second;
        assert.deepEqual(yield* checked(client), upToDate);

        refs["main"] = third;
        assert.deepEqual(yield* checked(client), [
          { name: "prune", from: first, failure: null, update: third },
        ]);
        assert.deepEqual((yield* mine.read).draft, []);

        const review = yield* client("ReadSkillUpdate", { name: "prune" });

        assert.match(review, {
          current: { source: { commit: first } },
          base: { source: { commit: first } },
          update: {
            source: { commit: third },
            files: [
              { path: "SKILL.md" },
              { path: "cut.sh", executable: true },
              { path: "notes.md" },
              { path: "tips.md" },
            ],
          },
        });

        yield* apply(client);
        assert.match((yield* mine.read).draft, [
          { name: "prune", item: { source: { commit: third }, files: review.update.files } },
        ]);
        assert.equal(yield* mine.text("prune", "SKILL.md"), lateWinter);
        assert.match((yield* client("ReadSkillSources", {})).sources, [
          { source: { commit: third }, failure: null, update: null },
        ]);
        assert.equal(
          yield* reason(client("ReadSkillUpdate", { name: "prune" })),
          "prune has no update to review.",
        );

        yield* mine.edit("prune", { _tag: "DiscardChange" });
        assert.match((yield* client("ReadSkillSources", {})).sources, [
          { source: { commit: first }, update: third },
        ]);

        yield* apply(client);
        yield* mine.publish();
        assert.match(yield* mine.read, {
          published: { items: [{ name: "prune", source: { commit: third } }] },
          draft: [],
        });
        assert.deepEqual(yield* checked(client), [
          { name: "prune", from: third, failure: null, update: null },
        ]);

        assert.equal(yield* reason(agent("ReadSkillSources", {})), "Denied");
        assert.equal(yield* reason(agent("CheckSkillSources", {})), "Denied");
        assert.equal(yield* reason(agent("ReadSkillUpdate", { name: "prune" })), "Denied");
      }),
    ),
  ),
);

test(
  "edits are kept when an update is applied, and a file both sides changed waits for a choice",
  liveEffect(() =>
    withRepositories(orchard, ({ client, mine, repositories }) =>
      Effect.gen(function* () {
        const { refs } = repositories["orchard/tools"];

        const thickGloves = skill(
          "prune",
          "Cut in winter.\nSharpen the blade.\nWear thick gloves.",
        );

        const both = skill("prune", "Cut in late winter.\nSharpen the blade.\nWear thick gloves.");

        yield* bring(client);
        yield* mine.edit(
          "prune",
          write({
            "SKILL.md": thickGloves,
            "tips.md": "Start at the bottom.\n",
            "ladder.md": "Tie it off.\n",
          }),
        );

        refs["main"] = third;
        yield* checked(client);

        const { current } = yield* client("ReadSkillUpdate", { name: "prune" });
        const asked = { name: "prune", checksum: current.checksum, commit: third, choices: [] };

        assert.equal(yield* reason(apply(client)), "Choose what to keep for SKILL.md.");
        assert.equal(
          yield* reason(client("ApplySkillUpdate", { ...asked, checksum: "0".repeat(64) })),
          "ActionChanged",
        );
        assert.equal(
          yield* reason(client("ApplySkillUpdate", { ...asked, commit: fourth })),
          "ActionChanged",
        );
        assert.equal(yield* mine.text("prune", "SKILL.md"), thickGloves);

        yield* apply(client, [{ path: "SKILL.md", text: both }]);
        assert.equal(yield* reason(client("ApplySkillUpdate", asked)), "ActionChanged");
        assert.match((yield* mine.read).draft, [
          {
            item: {
              source: { commit: third },
              files: [
                { path: "SKILL.md" },
                { path: "cut.sh", executable: true },
                { path: "ladder.md" },
                { path: "notes.md" },
                { path: "tips.md" },
              ],
            },
          },
        ]);
        assert.equal(yield* mine.text("prune", "SKILL.md"), both);
        assert.equal(yield* mine.text("prune", "notes.md"), "Dry, still days only.\n");
        assert.equal(yield* mine.text("prune", "tips.md"), "Start at the bottom.\n");
        assert.equal(yield* mine.text("prune", "ladder.md"), "Tie it off.\n");

        yield* mine.edit("prune", write({ "notes.md": "Dry days, and not too cold.\n" }));
        refs["main"] = fourth;
        yield* checked(client);
        assert.equal(yield* reason(apply(client)), "Choose what to keep for notes.md.");

        yield* apply(client, [{ path: "notes.md", take: "theirs" }]);
        assert.equal(yield* mine.text("prune", "notes.md"), "Never in frost.\n");
        assert.equal(yield* mine.text("prune", "SKILL.md"), both);
        assert.match((yield* mine.read).draft, [{ item: { source: { commit: fourth } } }]);
      }),
    ),
  ),
);

test(
  "a file both sides added keeps whether the chosen copy can run",
  liveEffect(() =>
    withRepositories(orchard, ({ client, mine, repositories }) =>
      Effect.gen(function* () {
        const { refs } = repositories["orchard/tools"];

        yield* bring(client);
        yield* mine.edit("prune", write({ "cut.sh": "echo mine\n" }));

        refs["main"] = third;
        yield* checked(client);

        assert.equal(
          yield* reason(apply(client, [{ path: "cut.sh", text: "echo both\n" }])),
          "Keep your copy of cut.sh or take the repository’s. Only one of them can run, so they can’t be combined.",
        );

        yield* apply(client, [{ path: "cut.sh", take: "theirs" }]);
        assert.equal(yield* mine.text("prune", "cut.sh"), "#!/bin/sh\n");
        assert.match((yield* mine.read).draft, [
          { item: { files: [{}, { path: "cut.sh", executable: true }, {}, {}] } },
        ]);
      }),
    ),
  ),
);

test(
  "an update outlasts a removal that is discarded, and a discarded import leaves no check behind",
  liveEffect(() =>
    withRepositories(orchard, ({ client, mine, repositories, checkOldest, checks }) =>
      Effect.gen(function* () {
        const { refs } = repositories["orchard/tools"];

        yield* bring(client);
        yield* mine.edit("prune", { _tag: "DiscardChange" });
        assert.equal(yield* checks, 1);

        yield* checkOldest;
        assert.equal(yield* checks, 0);

        yield* bring(client);
        yield* mine.publish();

        refs["main"] = third;
        yield* checked(client);

        yield* mine.edit("prune", { _tag: "RemoveItem" });
        yield* checkOldest;
        assert.deepEqual(yield* checked(client), []);

        yield* mine.edit("prune", { _tag: "DiscardChange" });
        assert.deepEqual(yield* client("ReadSkillSources", {}).pipe(Effect.map(updates)), [third]);

        yield* mine.edit("prune", { _tag: "RemoveItem" });
        yield* mine.publish();
        assert.equal(yield* checks, 1);

        yield* checkOldest;
        assert.equal(yield* checks, 0);
      }),
    ),
  ),
);

test(
  "a source that can't be checked says why, and the copy it has still works",
  liveEffect(() =>
    withRepositories(orchard, ({ client, mine, repositories, limited }) =>
      Effect.gen(function* () {
        const { refs } = repositories["orchard/tools"];

        const found = (failure: string | null, update: string | null) => [
          { name: "prune", from: first, failure, update },
        ];

        const has = (checksum: string | undefined) =>
          Effect.map(
            Effect.exit(client("ReadSkillFile", { checksum: checksum ?? "" })),
            ({ _tag }) => _tag,
          );

        yield* bring(client);
        yield* mine.publish();

        refs["main"] = third;
        assert.deepEqual(yield* checked(client), found(null, third));

        const { update } = yield* client("ReadSkillUpdate", { name: "prune" });
        const stillDays = update.files.find(({ path }) => path === "notes.md")?.checksum;
        assert.equal(yield* has(stillDays), "Success");

        refs["main"] = fourth;
        assert.deepEqual(yield* checked(client), found(null, fourth));
        assert.equal(yield* has(stillDays), "Failure");

        limited.now = true;
        assert.deepEqual(
          yield* checked(client),
          found("GitHub limits how much a hub can read without a token. Try again later.", fourth),
        );

        limited.now = false;
        refs["main"] = fifth;
        assert.deepEqual(
          yield* checked(client),
          found("There’s no longer a skill at skills/prune in orchard/tools.", fourth),
        );

        delete refs["main"];
        assert.deepEqual(
          yield* checked(client),
          found("orchard/tools has no branch, tag or commit called main.", fourth),
        );

        refs["main"] = sixth;
        assert.deepEqual(
          yield* checked(client),
          found(
            `The newer copy can’t be used. skills/prune/lost.md links to skills/prune/${"x".repeat(120)}y, which isn’t in the repository.`,
            fourth,
          ),
        );

        assert.equal(yield* mine.text("prune", "SKILL.md"), winter);
        yield* apply(client);
        assert.equal(yield* mine.text("prune", "notes.md"), "Never in frost.\n");
      }),
    ),
  ),
);

test(
  "restoring an earlier version keeps an update waiting in the draft whole",
  liveEffect(() =>
    withRepositories(
      async () => {
        const made = await orchard();
        const { archives } = made["orchard/tools"];

        archives[second] = await archiveOf({
          ...original,
          "skills/prune/tips.md": "Start at the bottom.\n",
        });
        archives[third] = await archiveOf({
          ...original,
          "skills/prune/tips.md": "Start at the bottom.\n",
          "skills/prune/SKILL.md": lateWinter,
        });

        return made;
      },
      ({ client, mine, repositories }) =>
        Effect.gen(function* () {
          const { refs } = repositories["orchard/tools"];

          yield* bring(client);
          yield* mine.publish();

          refs["main"] = second;
          yield* checked(client);
          yield* apply(client);
          yield* mine.publish();

          refs["main"] = third;
          yield* checked(client);
          yield* apply(client);

          yield* client("RestoreSkills", { after: 2, version: 1 });
          assert.match(yield* mine.read, {
            published: { number: 3, items: [{ source: { commit: first } }] },
            draft: [{ name: "prune", item: { source: { commit: third } } }],
          });
          assert.equal(yield* mine.text("prune", "tips.md"), "Start at the bottom.\n");
          assert.equal(yield* mine.text("prune", "SKILL.md"), lateWinter);
        }),
    ),
  ),
);
