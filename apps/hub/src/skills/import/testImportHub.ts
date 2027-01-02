import { Effect, type Scope } from "effect";
import { FetchHttpClient } from "effect/http";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { Email } from "@fleetfrog/protocol/domain/user";

import { installation } from "../../client/testInstallation.ts";
import { testGithub } from "../../github/testGithub.ts";
import { skillsFor } from "../testSkills.ts";
import { testSkillRepositories, type TestRepository } from "./testSkillRepository.ts";

import type { RepositorySkills } from "@fleetfrog/protocol/skills/skillImport";

export const token = "github_pat_seed";

export const skill = (name: string, body = "Water the trees.") =>
  `---\nname: ${name}\ndescription: How to ${name}.\n---\n\n${body}\n`;

export const withRepositories = <A, E, R, Repositories extends Record<string, TestRepository>>(
  make: () => Promise<Repositories>,
  body: (
    hub: {
      readonly client: Client;
      readonly mine: ReturnType<typeof skillsFor>;
      readonly agent: Client;
      readonly connect: Effect.Effect<unknown, { readonly _tag: string }>;
      readonly demoted: Effect.Effect<Client, { readonly _tag: string }, Scope.Scope>;
      readonly repositories: Repositories;
      readonly checkOldest: Effect.Effect<unknown, { readonly _tag: string }>;
      readonly checks: Effect.Effect<number, { readonly _tag: string }>;
    } & Pick<ReturnType<typeof testSkillRepositories>, "requests" | "limited">,
  ) => Effect.Effect<A, E, R>,
  role: "admin" | "user" = "admin",
) =>
  Effect.gen(function* () {
    const github = testGithub(new Map([[token, "orchard"]]), new Map());

    const repositories = yield* Effect.promise(make);

    const stub = testSkillRepositories(repositories, (input, init) =>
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
        repositories,
        checkOldest: hub.checkOldestSkillSource,
        checks: Effect.map(hub.sql`select 1 from skill_source_checks`, ({ length }) => length),
        requests: stub.requests,
        limited: stub.limited,
      });
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, stub.fetch));
  });

export const reason = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), (refusal) =>
    "reason" in refusal ? refusal.reason : refusal._tag,
  );

export const chosen = (
  { repository, ref, commit }: RepositorySkills,
  ...paths: [string, ...string[]]
) => ({ repository, ref, commit, paths });
