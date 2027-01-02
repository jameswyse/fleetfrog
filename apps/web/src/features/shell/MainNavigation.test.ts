import { Effect } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MainNavigation } from "./MainNavigation.ts";

const links = HtmlLocator.role("link", { name: /./ }).pipe(
  Locator.inside(HtmlLocator.role("navigation", { name: "Main" })),
);

const pagesOpenTo = [
  [
    "admin",
    [
      "/fleet",
      "/projects",
      "/library",
      "/skills",
      "/repos",
      "/containers",
      "/sessions",
      "/usage",
      "/limits",
      "/insights",
    ],
  ],
  [
    "user",
    ["/projects", "/library", "/skills", "/repos", "/sessions", "/usage", "/limits", "/insights"],
  ],
  ["Open", ["/fleet", "/repos", "/containers"]],
] as const;

for (const [account, pages] of pagesOpenTo) {
  test(`the links list only the pages open to ${account} access, and leave Settings to its icon`, () => {
    const scene = HtmlScene.start(MainNavigation, { route: AppRoute.Repositories(), account });

    assert.deepEqual(
      scene.all(links).map(({ attrs }) => attrs?.href),
      [...pages],
    );
  });

  test(
    `the menu that replaces the links on a narrow screen ends with Settings (${account})`,
    testEffect(() =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MainNavigation, {
          route: AppRoute.Repositories(),
          account,
        });

        yield* play.click(HtmlLocator.role("button", { name: "Repos, menu" }));

        const listed = play.root.all(links).map(({ attrs }) => attrs?.href);

        assert.deepEqual(listed.slice(pages.length), [...pages, "/settings/about"]);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

for (const route of [AppRoute.About(), AppRoute.Account(), AppRoute.Running()]) {
  test(`the menu is named after Settings on ${AppRoute.printPath(route)}`, () => {
    const scene = HtmlScene.start(MainNavigation, { route, account: "user" });

    assert(scene.query(HtmlLocator.role("button", { name: "Settings, menu" })));
  });
}

test("the menu marks Skills as the current page on every page under it", () => {
  for (const route of [
    AppRoute.Skills(),
    AppRoute.SkillsReview(),
    AppRoute.SkillsMachines(),
    AppRoute.SkillsVersion({ params: { version: 2 } }),
    AppRoute.Skill({ params: { name: "mulch" } }),
  ]) {
    const scene = HtmlScene.start(MainNavigation, { route, account: "user" });

    const current = scene.all(links).filter(({ attrs }) => attrs?.["aria-current"] === "page");

    assert.deepEqual(current.map(Locator.textOf), ["Skills"]);
  }
});
