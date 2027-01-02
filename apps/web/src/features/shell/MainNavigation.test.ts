import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";

import { MainNavigation } from "./MainNavigation.ts";

const links = HtmlLocator.role("link", { name: /./ });
const menu = HtmlLocator.role("navigation", { name: "Main" });

for (const [account, pages] of [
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
      "/settings/about",
    ],
  ],
  [
    "user",
    [
      "/projects",
      "/library",
      "/skills",
      "/repos",
      "/sessions",
      "/usage",
      "/limits",
      "/insights",
      "/settings/about",
    ],
  ],
  ["Open", ["/fleet", "/repos", "/containers", "/settings/about"]],
] as const) {
  test(`the menu lists only the pages open to ${account} access`, () => {
    const scene = HtmlScene.start(MainNavigation, { route: AppRoute.Repositories(), account });
    const shown = scene.all(links.pipe(Locator.inside(menu)));

    assert.deepEqual(
      shown.map(({ attrs }) => attrs?.href),
      [...pages],
    );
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

    const current = scene
      .all(links.pipe(Locator.inside(menu)))
      .filter(({ attrs }) => attrs?.["aria-current"] === "page");

    assert.deepEqual(current.map(Locator.textOf), ["Skills"]);
  }
});
