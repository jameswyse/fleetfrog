import { Context, Effect, Layer, Option, Predicate } from "effect";
import { Router } from "effect/ui";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { redirectFor } from "./redirectFor.ts";
import { AppRoute, routing } from "./routes.ts";

function parse(url: string) {
  return Option.getOrThrow(AppRoute.parse(url));
}

test("only admins and open dashboards can see folder sizes", () => {
  const route = parse("/repos/clean-up?age=30&show=worktrees&sort=oldest");
  assert.equal(route._tag, "CleanUp");
  assert.deepEqual(route.search, { age: "30", show: "worktrees", sort: "oldest" });
  assert.equal(redirectFor(route, "Open"), null);
  assert.equal(redirectFor(route, "admin"), null);
  assert.deepEqual(redirectFor(route, "user"), {
    _tag: "Denied",
    fallback: AppRoute.Repositories(),
  });
});

test("only signed-in admins can open Sync to T3 Code, and a project's address still opens it", () => {
  const route = parse("/projects/sync-to-t3-code");
  assert.equal(route._tag, "SyncToT3Code");
  assert.equal(redirectFor(route, "admin"), null);
  assert.equal(redirectFor(route, "Open"), "/fleet");
  assert.deepEqual(redirectFor(route, "user"), {
    _tag: "Denied",
    fallback: AppRoute.Repositories(),
  });
  assert.equal(parse("/projects/aaaaaaaa-0000-4000-8000-000000000001")._tag, "Project");
});

test("a signed-out audit log link returns to its filters after sign-in", () => {
  const route = parse("/settings/audit-log/running?outcomes=%5B%22Failed%22%2C%22Skipped%22%5D");
  assert.equal(route._tag, "Running");
  assert.deepEqual(route.search, { outcomes: ["Failed", "Skipped"] });
  const login = redirectFor(route, "SignedOut");
  assert(Predicate.isString(login));
  const target = redirectFor(parse(login), "user");
  assert(Predicate.isString(target));
  assert.deepEqual(parse(target), route);
});

test("links to the old Activity pages keep their filters and open entry, whoever follows them", () => {
  const batch = "bbbbbbbb-0000-4000-8000-000000000001";
  const query = `?outcomes=%5B%22Failed%22%5D&batch=${batch}`;

  for (const access of ["admin", "user", "Open"] as const) {
    for (const [old, next, tag] of [
      ["/activity", "/settings/audit-log", "AuditLog"],
      ["/activity/running", "/settings/audit-log/running", "Running"],
    ] as const) {
      const target = redirectFor(parse(old + query), access);
      assert(Predicate.isString(target));
      assert(target.startsWith(next + "?"));
      const route = parse(target);
      assert.equal(route._tag, tag);
      assert.deepEqual(route.search, { outcomes: ["Failed"], batch });
      assert.equal(redirectFor(route, access), null);
    }
  }
});

test("every Skills page has an address that opens it again with its choices", () => {
  const machine = "f5e72945-9dfe-4537-9617-cd0af1b41e7c";

  for (const [route, url] of [
    [AppRoute.Skills(), "/skills"],
    [
      AppRoute.Skills({ search: { q: "123", show: "unused", sort: "fewest", all: ["yours"] } }),
      "/skills?q=%22123%22&show=unused&sort=fewest&all=%5B%22yours%22%5D",
    ],
    [AppRoute.SkillsDraft({ search: { view: "formatted" } }), "/skills/draft?view=formatted"],
    [AppRoute.SkillsReview(), "/skills/draft/publish"],
    [
      AppRoute.SkillsMachines({ search: { show: "attention", machine: MachineId.make(machine) } }),
      `/skills/machines?show=attention&machine=${machine}`,
    ],
    [AppRoute.SkillsVersions(), "/skills/versions"],
    [AppRoute.SkillsVersion({ params: { version: 12 } }), "/skills/versions/12"],
    [AppRoute.Skill({ params: { name: "AGENTS.md" } }), "/skills/set/AGENTS.md"],
    [
      AppRoute.Skill({
        params: { name: "mulch" },
        search: { file: "references/how to.md", version: 2 },
      }),
      "/skills/set/mulch?file=references%2Fhow+to.md&version=2",
    ],
    [AppRoute.SkillEdit({ params: { name: "mulch", "*": "" } }), "/skills/set/mulch/edit"],
    [
      AppRoute.SkillEdit({ params: { name: "mulch", "*": "references/how to.md" } }),
      "/skills/set/mulch/edit/references/how%20to.md",
    ],
    [
      AppRoute.SkillUpdate({ params: { name: "mulch" }, search: { view: "formatted" } }),
      "/skills/set/mulch/update?view=formatted",
    ],
  ] as const) {
    assert.equal(AppRoute.print(route), url);
    assert.deepEqual(parse(url), route);
  }

  for (const file of ["123", "true", "null", "1.0"]) {
    const route = AppRoute.Skill({ params: { name: "mulch" }, search: { file } });
    assert.deepEqual(parse(AppRoute.print(route)), route);
  }

  assert.deepEqual(parse("/skills?show=garbage&sort=fewest").search, { sort: "fewest" });
  assert.equal(parse("/skills/versions/0")._tag, "NotFound");
  assert.equal(parse("/skills/set/Not%20a%20skill")._tag, "NotFound");
});

test("only people who sign in can open Skills, and a signed-out link returns to it", () => {
  for (const path of [
    "/skills",
    "/skills/draft",
    "/skills/draft/publish",
    "/skills/machines",
    "/skills/versions",
    "/skills/versions/2",
    "/skills/set/mulch?file=references%2Fnotes.md",
    "/skills/set/mulch/update",
  ]) {
    for (const role of ["admin", "user"] as const) {
      assert.equal(redirectFor(parse(path), role), null);
      const login = redirectFor(parse(path), "SignedOut");
      assert(Predicate.isString(login));
      assert.equal(redirectFor(parse(login), role), path);
    }

    assert.equal(redirectFor(parse(path), "Open"), "/fleet");
  }
});

test("a login return URL stays on this dashboard and cannot loop back to login", () => {
  for (const redirect of ["//other.example", "https://other.example/", "/login?redirect=/"]) {
    assert.equal(redirectFor(AppRoute.Login({ search: { redirect } }), "admin"), "/fleet");
  }
});

test("FleetFrog opens on Fleet, or on Repos for people who can't see Fleet", () => {
  const login = redirectFor(parse("/"), "SignedOut");
  assert(Predicate.isString(login));

  for (const route of [parse("/"), parse(login)]) {
    assert.equal(redirectFor(route, "admin"), "/fleet");
    assert.equal(redirectFor(route, "Open"), "/fleet");
    assert.equal(redirectFor(route, "user"), "/repos");
  }
});

test("a hub nobody can sign in to opens only the set-up page, which a signed-out person can also open", () => {
  for (const path of ["/", "/login", "/projects", "/settings/authentication"]) {
    assert.equal(redirectFor(parse(path), "NotSetUp"), "/set-up");
  }

  assert.equal(redirectFor(parse("/set-up"), "NotSetUp"), null);
  assert.equal(redirectFor(parse("/set-up"), "SignedOut"), null);
  assert.equal(redirectFor(parse("/set-up"), "admin"), "/fleet");
  assert.equal(redirectFor(parse("/set-up"), "user"), "/repos");
});

test("an open hub sends people away from settings that need an admin to sign in", () => {
  for (const path of [
    "/settings/authentication",
    "/settings/authentication/users",
    "/settings/authentication/oidc",
  ]) {
    assert.equal(redirectFor(parse(path), "Open"), "/fleet");
    assert.equal(redirectFor(parse(path), "admin"), null);
  }
});

test("a signed-in owner can open projects, sessions, usage, limits and insights without administration access", () => {
  for (const path of [
    "/sessions",
    "/usage",
    "/limits",
    "/insights",
    "/settings/clients",
    "/settings/library",
    "/projects",
  ]) {
    assert.equal(redirectFor(parse(path), "user"), null);
    assert.equal(redirectFor(parse(path), "Open"), "/fleet");
  }

  assert.equal(redirectFor(parse("/settings"), "user"), "/settings/about");
  assert.equal(redirectFor(parse("/settings"), "admin"), "/settings/about");
  assert.equal(redirectFor(parse("/settings"), "Open"), "/settings/about");
  assert.equal(redirectFor(parse("/settings/about"), "user"), null);

  for (const path of [
    "/settings/backups",
    "/settings/github",
    "/settings/boat",
    "/settings/exe-dev",
    "/settings/fly",
    "/settings/tailscale",
    "/settings/sessions",
  ]) {
    assert.equal(redirectFor(parse(path), "admin"), null);
    assert.equal(redirectFor(parse(path), "Open"), "/fleet");
  }

  for (const path of [
    "/settings/backups",
    "/settings/github",
    "/settings/boat",
    "/settings/exe-dev",
    "/settings/fly",
    "/settings/tailscale",
    "/settings/sessions",
    "/settings/scanning",
    "/settings/authentication/users",
    "/fleet",
    "/fleet/pair",
    "/fleet/f5e72945-9dfe-4537-9617-cd0af1b41e7c",
    "/repos/archive",
  ]) {
    assert.deepEqual(redirectFor(parse(path), "user"), {
      _tag: "Denied",
      fallback: AppRoute.Repositories(),
    });
    assert.equal(redirectFor(parse(path), "admin"), null);
  }
});

test(
  "an old link to the activity or usage view opens Repos with its other choices",
  testEffect(() =>
    Effect.gen(function* () {
      for (const mode of ["activity", "usage"]) {
        const url = `/repos?mode=${mode}&filter=changes&q=api`;
        assert.deepEqual(
          parse(url),
          AppRoute.Repositories({ search: { filter: "changes", q: "api" } }),
        );

        const context = yield* Layer.build(
          Router.memory({ ...routing, url }).pipe(Layer.provide(TestHost.layer())),
        );

        assert.equal(
          Context.get(context, Router.Router).location().url,
          "/repos?filter=changes&q=api",
        );
      }
    }),
  ),
);

test("the pairing form takes precedence over a machine detail route", () => {
  assert.equal(parse("/fleet/pair")._tag, "Pair");
  const machineId = "f5e72945-9dfe-4537-9617-cd0af1b41e7c";
  assert.deepEqual(parse("/fleet/" + machineId).params, { machineId });
});

test("repository links preserve numeric and quoted search text", () => {
  assert.deepEqual(parse("/repos?q=%22123%22").search, { q: "123" });

  for (const q of ["123", '"123"', "true", "null", "fleetfrog"]) {
    const href = AppRoute.Repositories.href({ search: { q } });
    assert.deepEqual(parse(href).search, { q });
  }
});

test("a sign-in round trip keeps the fragment on the original page", () => {
  const login = redirectFor(parse("/sessions"), "SignedOut", "#content");
  assert(Predicate.isString(login));
  assert.equal(redirectFor(parse(login), "user"), "/sessions#content");
});

test("a failed session lookup does not discard a private page link", () => {
  assert.equal(redirectFor(parse("/projects"), "Unreachable"), null);
});

test("repository links ignore an unknown tab and keep the search", () => {
  const route = parse("/repos?q=fleetfrog&tab=unknown");
  assert.equal(route._tag, "Repositories");
  assert.deepEqual(route.search, { q: "fleetfrog" });
  assert.deepEqual(parse("/repos?tab=about").search, { tab: "about" });
});

test("a link with an invalid project ID opens the page without it, or no page when it names the project", () => {
  assert.deepEqual(parse("/history?list=garbage").search, {});
  assert.deepEqual(parse("/history?list=all").search, { list: "all" });
  assert.equal(parse("/projects/garbage")._tag, "NotFound");
});

test("links to the old history pages open the same session, project or settings", () => {
  const project = "f036d74d-b741-4c46-a7ea-cf941322049a";
  const session = "a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a01";
  const projects = "/sessions?projects=" + encodeURIComponent(JSON.stringify([project]));

  for (const [old, next] of [
    ["/history", "/sessions"],
    ["/history?list=all", "/sessions"],
    [`/history?list=${project}`, projects],
    [`/history?session=${session}`, `/sessions/${session}`],
    [`/history?list=all&session=${session}&from=40&event=47`, `/sessions/${session}?at=47`],
    [`/history?session=${session}&from=40`, `/sessions/${session}?at=40`],
  ] as const) {
    assert.equal(redirectFor(parse(old), "user"), next);
  }

  assert.equal(redirectFor(parse("/history?view=sources"), "admin"), "/settings/sessions");
  assert.equal(redirectFor(parse(`/projects/${project}`), "user"), null);
  assert.equal(redirectFor(parse("/history"), "Open"), "/fleet");
});

test("links to the old Cleanup, Library trash and versions pages open the page that replaced them", () => {
  for (const [old, next] of [
    ["/cleanup", "/trash"],
    ["/cleanup/trash", "/trash"],
    ["/cleanup/archive", "/repos/archive"],
    ["/fleet/versions", "/fleet?compare=true"],
    ["/library/trash", "/trash#library"],
  ] as const) {
    for (const access of ["admin", "user", "Open"] as const) {
      assert.equal(redirectFor(parse(old), access), next);
    }

    const login = redirectFor(parse(old), "SignedOut");
    assert(Predicate.isString(login));
    assert.equal(redirectFor(parse(login), "user"), old);
  }
});

test("Trash opens for everyone, with or without sign-in", () => {
  for (const access of ["admin", "user", "Open"] as const) {
    assert.equal(redirectFor(parse("/trash"), access), null);
  }
});

test("a usage link can ask for work without a project or a known model, and drops filters it can't read", () => {
  assert.deepEqual(parse("/usage?project=none&model=none").search, { project: null, model: null });
  assert.deepEqual(
    parse("/usage?by=model&project=garbage&agent=garbage&from=2026-02-30&model=swift").search,
    { by: "model", model: "swift" },
  );

  const route = AppRoute.Usage({ search: { project: null, model: null } });
  assert.deepEqual(parse(AppRoute.print(route)), route);
});

test("a client's sign-in request survives signing in to the dashboard unchanged", () => {
  const search = {
    response_type: "code",
    client_id: "eyJhIjoxfQ",
    redirect_uri: "https://client.example.test/callback?next=%2Fa&b=c",
    code_challenge: "a_challenge-1",
    code_challenge_method: "S256",
    state: "1234567890123456789012+/=&%20 é",
    resource: "https://hub.example.test/mcp",
  };

  for (const state of [search.state, "0123", "true", '"quoted"', "{}"]) {
    const request = { ...search, state };
    const route = parse(`/oauth/authorize?${new URLSearchParams(request).toString()}&scope=all`);
    const login = redirectFor(route, "SignedOut");
    assert(Predicate.isString(login));

    for (const role of ["admin", "user"] as const) {
      const target = redirectFor(parse(login), role);
      assert(Predicate.isString(target));
      const returned = parse(target);
      assert.equal(returned._tag, "ClientSignIn");
      assert.deepEqual(returned.search, request);
      assert.equal(redirectFor(returned, role), null);
    }
  }
});

test("an approval link survives signing in, whatever the person's role", () => {
  const path = "/approve/6a1f1f0e-7a5b-4c56-8a9c-0d3c5c0e6f11";
  const login = redirectFor(parse(path), "SignedOut");
  assert(Predicate.isString(login));

  for (const role of ["admin", "user"] as const) {
    assert.equal(redirectFor(parse(login), role), path);
    assert.equal(redirectFor(parse(path), role), null);
  }
});

test("a project Usage link ignores an invalid model without losing the tab or range", () => {
  const path = "/projects/f036d74d-b741-4c46-a7ea-cf941322049a";
  assert.deepEqual(
    parse(path + "?tab=usage&range=week&model=GPT%205"),
    parse(path + "?tab=usage&range=week"),
  );
});

test("a link to a project's usage by tokens from before the tabs opens its Usage tab", () => {
  const path = "/projects/f036d74d-b741-4c46-a7ea-cf941322049a";
  const target = redirectFor(parse(path + "?measure=tokens"), "admin");
  assert(Predicate.isString(target));
  assert.deepEqual(parse(target).search, { measure: "tokens", tab: "usage" });
  assert.equal(redirectFor(parse(target), "admin"), null);
  assert.equal(redirectFor(parse(path), "admin"), null);
});

test("an old link to a machine's disk chart still opens the machine", () => {
  const route = parse("/fleet/aaaaaaaa-0000-4000-8000-000000000000?metric=disk&range=week");
  assert.equal(route._tag, "Machine");
  assert.deepEqual(route.search, { range: "week" });
});

test("only admins can open Alerts, and a hub without sign-in lets anyone", () => {
  const route = parse("/alerts?alert=eeeeeeee-0000-4000-8000-000000000001");
  assert.equal(redirectFor(route, "admin"), null);
  assert.equal(redirectFor(route, "Open"), null);
  assert.match(redirectFor(route, "user"), { _tag: "Denied" });
});

test("the Containers page is restricted to fleet admins when sign-in is on", () => {
  const route = parse("/containers?kind=volumes&machine=eeeeeeee-0000-4000-8000-000000000001");
  assert.match(route, {
    _tag: "Containers",
    search: { kind: "volumes", machine: "eeeeeeee-0000-4000-8000-000000000001" },
  });
  assert.equal(redirectFor(route, "admin"), null);
  assert.equal(redirectFor(route, "Open"), null);
  assert.match(redirectFor(route, "user"), { _tag: "Denied" });
});

const nonce = "n".repeat(43);

const connectLink = (search: Readonly<Record<string, string>> = {}) =>
  "/fleet/connect?" +
  String(
    new URLSearchParams({
      name: "studio",
      hub: "https://hub.example",
      port: "49152",
      challenge: nonce,
      state: nonce,
      expires: "1788220800000",
      ...search,
    }),
  );

test("a machine's request survives signing in, and reaches people who can't approve it", () => {
  const route = parse(connectLink({ name: "Ada & Grace's studio" }));
  assert.match(route, { _tag: "ConnectMachine", search: { name: "Ada & Grace's studio" } });
  const login = redirectFor(route, "SignedOut");
  assert(Predicate.isString(login));

  for (const access of ["admin", "user", "Open"] as const) {
    const target = redirectFor(parse(login), access);
    assert(Predicate.isString(target));
    assert.deepEqual(parse(target), route);
    assert.equal(redirectFor(route, access), null);
  }
});

test("a machine's request can't hide what it's called, or send the answer anywhere but a port on this computer", () => {
  const hostile = [
    { name: "" },
    { name: "a".repeat(65) },
    { name: "lap\ntop" },
    { name: "lap\u202Etop" },
    { port: "0" },
    { port: "65536" },
    { port: "80.5" },
    { port: "80@evil.example" },
    { port: "evil.example" },
    { challenge: "short" },
    { state: nonce + "&code=x" },
  ];

  for (const search of hostile) {
    const route = Option.getOrNull(AppRoute.parse(connectLink(search)));
    assert(route?._tag !== "ConnectMachine", JSON.stringify(search));
  }
});
