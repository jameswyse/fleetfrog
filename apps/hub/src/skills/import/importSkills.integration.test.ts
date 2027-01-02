import { Effect, type Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../../client/testInstallation.ts";
import { testGithub } from "../../github/testGithub.ts";
import { skillsFor, write } from "../testSkills.ts";
import { archiveOf, testSkillRepositories, type TestRepository } from "./testSkillRepository.ts";

import type { RepositorySkills } from "@fleetfrog/protocol/skills/skillImport";

const first = "1".repeat(40);
const second = "2".repeat(40);
const token = "github_pat_seed";

const skill = (name: string, body = "Water the trees.") =>
  `---\nname: ${name}\ndescription: How to ${name}.\n---\n\n${body}\n`;

const tools = async (): Promise<TestRepository> => ({
  refs: { main: first, [first]: first, "release/1": second, [second]: second },
  archives: {
    [first]: await archiveOf({
      "README.md": "Tools for the orchard.\n",
      "shared/soil.md": "Loam drains well.\n",
      "skills/prune/SKILL.md": skill("prune"),
      "skills/prune/scripts/cut.sh": { text: "#!/bin/sh\n", executable: true },
      "skills/prune/soil.md": { link: "../../shared/soil.md" },
      "skills/graft/SKILL.md": skill("graft"),
      "skills/Sow Seeds/SKILL.md": skill("Sow Seeds"),
      "other/prune/SKILL.md": skill("prune", "Cut in winter."),
      "broken/SKILL.md": skill("broken"),
      "broken/pipe": { special: true },
    }),
    [second]: await archiveOf({ "skills/prune/SKILL.md": skill("prune", "Cut above a bud.") }),
  },
});

const withRepositories = <A, E, R>(
  make: () => Promise<Record<string, TestRepository>>,
  body: (
    hub: {
      readonly client: Client;
      readonly mine: ReturnType<typeof skillsFor>;
      readonly agent: Client;
      readonly connect: Effect.Effect<unknown, { readonly _tag: string }>;
      readonly demoted: Effect.Effect<Client, { readonly _tag: string }, Scope.Scope>;
    } & Pick<ReturnType<typeof testSkillRepositories>, "requests" | "limited">,
  ) => Effect.Effect<A, E, R>,
  role: "admin" | "user" = "admin",
) =>
  Effect.gen(function* () {
    const github = testGithub(new Map([[token, "orchard"]]), new Map());

    const stub = testSkillRepositories(yield* Effect.promise(make), (input, init) =>
      String(input instanceof Request ? input.url : input).startsWith("https://api.github.com/")
        ? github.fetch(input, init)
        : globalThis.fetch(input, init),
    );

    return yield* Effect.gen(function* () {
      const hub = yield* installation;
      const cookie = yield* hub.signIn("owner", role);
      const client = yield* makeClient({ url: hub.url, headers: { cookie } });
      const grant = yield* hub.grant(cookie, "read");

      const connect = hub.dashboard.ConnectGithub(
        { owner: GithubOwner.make("orchard"), token },
        { headers: { cookie } },
      );

      const demoted = Effect.gen(function* () {
        const email = Email.make("owner@example.test");

        const { id: userId } = yield* Effect.flatMap(
          hub.users.findByEmail(email),
          Effect.fromOption,
        );

        yield* hub.signIn("keeper");
        yield* hub.users.update({
          userId,
          email,
          displayName: "owner",
          role: "user",
          actorId: null,
        });

        return yield* makeClient({
          url: hub.url,
          headers: { cookie: `${hub.sessions.cookie}=${yield* hub.sessions.start(userId)}` },
        });
      });

      return yield* body({
        client,
        mine: skillsFor(client),
        agent: grant.client,
        connect,
        demoted,
        requests: stub.requests,
        limited: stub.limited,
      });
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, stub.fetch));
  });

const reason = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), (refusal) =>
    "reason" in refusal ? refusal.reason : refusal._tag,
  );

const chosen = (
  { repository, ref, commit }: RepositorySkills,
  ...paths: [string, ...string[]]
) => ({ repository, ref, commit, paths });

test(
  "the chosen skills of a public repository are copied into the draft with where they came from",
  liveEffect(() =>
    withRepositories(
      async () => ({ "orchard/tools": await tools() }),
      ({ client, mine, requests }) =>
        Effect.gen(function* () {
          const found = yield* client("FindRepositorySkills", { repository: "Orchard/Tools" });

          assert.deepEqual(found, {
            repository: "orchard/tools",
            ref: "main",
            commit: first,
            skills: [
              {
                path: "skills/prune",
                name: "prune",
                description: "How to prune.",
                files: 3,
                size: 93,
                problem: null,
              },
              {
                path: "skills/graft",
                name: "graft",
                description: "How to graft.",
                files: 1,
                size: 65,
                problem: null,
              },
              {
                path: "skills/Sow Seeds",
                name: "Sow Seeds",
                description: "How to Sow Seeds.",
                files: 1,
                size: 73,
                problem:
                  "Its name, Sow Seeds, can’t be used. A name has lowercase letters, numbers and single hyphens.",
              },
              {
                path: "other/prune",
                name: "prune",
                description: "How to prune.",
                files: 1,
                size: 63,
                problem: null,
              },
              {
                path: "broken",
                name: "broken",
                description: null,
                files: 0,
                size: 0,
                problem: "broken/pipe isn’t a file, a folder or a link, so it can’t be copied.",
              },
            ],
          });

          assert.deepEqual(
            yield* client("ImportSkills", chosen(found, "skills/prune", "skills/graft")),
            { imported: ["prune", "graft"] },
          );

          const source = { repository: "orchard/tools", ref: "main", commit: first };

          assert.match((yield* mine.read).draft, [
            {
              name: "graft",
              editedBy: null,
              item: { source: { ...source, path: "skills/graft" } },
            },
            {
              name: "prune",
              item: {
                description: "How to prune.",
                source: { ...source, path: "skills/prune" },
                files: [
                  { path: "SKILL.md", executable: false },
                  { path: "scripts/cut.sh", executable: true },
                  { path: "soil.md", executable: false },
                ],
              },
            },
          ]);
          assert.equal(yield* mine.text("prune", "soil.md"), "Loam drains well.\n");
          assert.equal(yield* mine.text("prune", "scripts/cut.sh"), "#!/bin/sh\n");
          assert.deepEqual([...new Set(requests.map(({ token: sent }) => sent))], [null]);
          assert.equal(requests.filter(({ url }) => url.includes("codeload")).length, 2);
        }),
    ),
  ),
);

const almanac = skill("almanac", "Plant by the moon. ".repeat(40));
const frost = `date,frost\n${"01/06,yes\n".repeat(200)}`;

test(
  "a skill at the top of a repository brings its linked and larger files, and leaves the skills inside it",
  liveEffect(() =>
    withRepositories(
      async () => ({
        "orchard/almanac": {
          refs: { main: first, [first]: first },
          archives: {
            [first]: await archiveOf({
              "SKILL.md": { link: "docs/almanac.md" },
              "docs/almanac.md": almanac,
              "tables/frost.csv": frost,
              "skills/prune/SKILL.md": skill("prune"),
              "skills/prune/notes.md": "Cut on a dry day.\n".repeat(100),
            }),
          },
        },
      }),
      ({ client, mine, requests }) =>
        Effect.gen(function* () {
          const found = yield* client("FindRepositorySkills", { repository: "orchard/almanac" });

          assert.deepEqual(found.skills, [
            {
              path: "",
              name: "almanac",
              description: "How to almanac.",
              files: 3,
              size: 3637,
              problem: null,
            },
            {
              path: "skills/prune",
              name: "prune",
              description: "How to prune.",
              files: 2,
              size: 1865,
              problem: null,
            },
          ]);

          assert.deepEqual(yield* client("ImportSkills", chosen(found, "")), {
            imported: ["almanac"],
          });
          assert.match((yield* mine.read).draft, [
            {
              name: "almanac",
              item: {
                source: { repository: "orchard/almanac", path: "" },
                files: [
                  { path: "SKILL.md" },
                  { path: "docs/almanac.md" },
                  { path: "tables/frost.csv" },
                ],
              },
            },
          ]);
          assert.equal(yield* mine.text("almanac", "SKILL.md"), almanac);
          assert.equal(yield* mine.text("almanac", "tables/frost.csv"), frost);
          assert.equal(requests.filter(({ url }) => url.includes("codeload")).length, 4);
        }),
    ),
  ),
);

test(
  "a branch, tag or commit can be chosen, and the import reads exactly that commit",
  liveEffect(() =>
    withRepositories(
      async () => ({ "orchard/tools": await tools() }),
      ({ client, mine }) =>
        Effect.gen(function* () {
          const found = yield* client("FindRepositorySkills", {
            repository: "orchard/tools",
            ref: "release/1",
          });

          assert.match(found, { ref: "release/1", commit: second, skills: [{ name: "prune" }] });
          yield* client("ImportSkills", chosen(found, "skills/prune"));
          assert.match(yield* mine.text("prune", "SKILL.md"), /Cut above a bud\./);

          assert.equal(
            yield* reason(
              client("FindRepositorySkills", { repository: "orchard/tools", ref: "spring" }),
            ),
            "orchard/tools has no branch, tag or commit called spring.",
          );
        }),
    ),
  ),
);

test(
  "a private repository is read with the token its owner's admin saved, and the download never gets the token",
  liveEffect(() =>
    withRepositories(
      async () => ({
        "orchard/cellar": { ...(await tools()), token },
        "orchard/vault": { ...(await tools()), token, contents: false },
        "meadow/hives": { ...(await tools()), token: "github_pat_bee" },
      }),
      ({ client, connect, requests }) =>
        Effect.gen(function* () {
          assert.equal(
            yield* reason(client("FindRepositorySkills", { repository: "orchard/cellar" })),
            "GitHub has no public repository called orchard/cellar. To import from a private one, save a token for orchard in Settings › GitHub.",
          );

          yield* connect;
          const found = yield* client("FindRepositorySkills", { repository: "orchard/cellar" });
          yield* client("ImportSkills", chosen(found, "skills/graft"));

          assert.equal(
            yield* reason(client("FindRepositorySkills", { repository: "orchard/vault" })),
            "GitHub won’t let the token saved for orchard read this repository’s files. Check that the token has read access to Contents and that its organisation has approved it.",
          );

          assert.equal(
            yield* reason(client("FindRepositorySkills", { repository: "meadow/hives" })),
            "GitHub has no public repository called meadow/hives. To import from a private one, save a token for meadow in Settings › GitHub.",
          );

          const sent = (part: string) => [
            ...new Set(
              requests.flatMap(({ url, token: used }) => (url.includes(part) ? [used] : [])),
            ),
          ];

          assert.deepEqual(sent("api.github.com/repos/orchard/"), [null, token]);
          assert.deepEqual(sent("api.github.com/repos/meadow/"), [null]);
          assert.deepEqual(sent("codeload.github.com"), [null]);
        }),
    ),
  ),
);

test(
  "someone who isn't an admin is told that only an admin can import from a private repository",
  liveEffect(() =>
    withRepositories(
      async () => ({ "orchard/cellar": { ...(await tools()), token } }),
      ({ client }) =>
        Effect.gen(function* () {
          assert.equal(
            yield* reason(client("FindRepositorySkills", { repository: "orchard/cellar" })),
            "GitHub has no public repository called orchard/cellar. Only an admin can import from a private one.",
          );
        }),
      "user",
    ),
  ),
);

test(
  "an admin who saved a token and is no longer an admin can't read a private repository with it",
  liveEffect(() =>
    withRepositories(
      async () => ({
        "orchard/cellar": { ...(await tools()), token },
        "meadow/tools": await tools(),
      }),
      ({ client, connect, demoted, requests }) =>
        Effect.gen(function* () {
          yield* connect;
          const found = yield* client("FindRepositorySkills", { repository: "orchard/cellar" });
          const later = yield* demoted;
          const sentBefore = requests.length;

          const refusal =
            "GitHub has no public repository called orchard/cellar. Only an admin can import from a private one.";

          assert.equal(
            yield* reason(later("FindRepositorySkills", { repository: "orchard/cellar" })),
            refusal,
          );
          assert.equal(
            yield* reason(later("ImportSkills", chosen(found, "skills/graft"))),
            refusal,
          );

          const open = yield* later("FindRepositorySkills", { repository: "meadow/tools" });

          assert.deepEqual(yield* later("ImportSkills", chosen(open, "skills/graft")), {
            imported: ["graft"],
          });
          assert.deepEqual(
            [...new Set(requests.slice(sentBefore).map(({ token: sent }) => sent))],
            [null],
          );
        }),
    ),
  ),
);

test(
  "an import that can't be stored whole changes nothing and says why",
  liveEffect(() =>
    withRepositories(
      async () => ({ "orchard/tools": await tools() }),
      ({ client, mine, agent }) =>
        Effect.gen(function* () {
          const found = yield* client("FindRepositorySkills", { repository: "orchard/tools" });

          const bring = (...paths: [string, ...string[]]) =>
            reason(client("ImportSkills", chosen(found, ...paths)));

          assert.equal(
            yield* bring("skills/graft", "skills/Sow Seeds"),
            "Sow Seeds can’t be imported. Its name, Sow Seeds, can’t be used. A name has lowercase letters, numbers and single hyphens.",
          );
          assert.equal(
            yield* bring("skills/prune", "other/prune"),
            "Two of the chosen skills are called prune. Import one of them.",
          );
          assert.equal(yield* bring("skills"), "There’s no skill at skills in orchard/tools.");
          assert.deepEqual((yield* mine.read).draft, []);

          yield* mine.edit("graft", write({ "SKILL.md": skill("graft") }));
          assert.equal(
            yield* bring("skills/prune", "skills/graft"),
            "The set already has a skill called graft. To replace it, remove it and publish, then import this one.",
          );
          assert.match((yield* mine.read).draft, [{ name: "graft" }]);
          yield* mine.publish();
          yield* mine.edit("graft", { _tag: "RemoveItem" });
          assert.equal(
            yield* bring("skills/graft"),
            "graft is removed in the draft. Publish that change, then import this one.",
          );
          assert.match((yield* mine.read).draft, [{ name: "graft", item: null }]);

          assert.equal(
            yield* reason(agent("FindRepositorySkills", { repository: "orchard/tools" })),
            "Denied",
          );
          assert.equal(
            yield* reason(agent("ImportSkills", chosen(found, "skills/prune"))),
            "Denied",
          );
        }),
    ),
  ),
);

test(
  "the imported files are kept while the skill is edited, and go when the import is discarded",
  liveEffect(() =>
    withRepositories(
      async () => ({ "orchard/tools": await tools() }),
      ({ client, mine }) =>
        Effect.gen(function* () {
          const found = yield* client("FindRepositorySkills", { repository: "orchard/tools" });
          yield* client("ImportSkills", chosen(found, "skills/prune"));

          const imported = (yield* mine.read).draft[0]?.item?.files ?? [];
          assert.equal(imported.length, 3);

          const kept = Effect.forEach(imported, ({ checksum }) =>
            Effect.map(Effect.exit(client("ReadSkillFile", { checksum })), ({ _tag }) => _tag),
          );

          yield* mine.edit("prune", write({ "SKILL.md": skill("prune", "Cut in spring.") }));
          yield* mine.edit("prune", {
            _tag: "ChangeFiles",
            write: [],
            remove: ["soil.md", "scripts/cut.sh"],
          });
          assert.deepEqual(yield* kept, ["Success", "Success", "Success"]);

          yield* mine.edit("prune", { _tag: "DiscardChange" });
          assert.deepEqual((yield* mine.read).draft, []);
          assert.deepEqual(yield* kept, ["Failure", "Failure", "Failure"]);
        }),
    ),
  ),
);

test(
  "a repository GitHub can't send is refused with what went wrong",
  liveEffect(() =>
    withRepositories(
      async () => {
        const ready = await tools();

        return {
          "orchard/tools": ready,
          "orchard/shed": { ...ready, movedFrom: "orchard/barn" },
          "orchard/mirror": { ...ready, archiveHost: "example.test" },
          "orchard/torn": {
            ...ready,
            archives: { [first]: new TextEncoder().encode("not a tarball") },
          },
        };
      },
      ({ client, limited }) =>
        Effect.gen(function* () {
          const find = (repository: string) =>
            reason(client("FindRepositorySkills", { repository }));

          assert.equal(
            yield* find("orchard/barn"),
            "orchard/barn has moved on GitHub. Enter its new name.",
          );
          assert.equal(
            yield* find("orchard/mirror"),
            "GitHub’s answer couldn’t be read. Try again later.",
          );
          assert.equal(
            yield* find("orchard/torn"),
            "GitHub’s copy of orchard/torn couldn’t be read. Try again later.",
          );
          limited.now = true;
          assert.equal(
            yield* find("orchard/tools"),
            "GitHub limits how much a hub can read without a token. Try again later.",
          );
        }),
    ),
  ),
);
