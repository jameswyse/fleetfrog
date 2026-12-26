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
      "/repos",
      "/sessions",
      "/usage",
      "/limits",
      "/insights",
      "/settings/scanning",
    ],
  ],
  [
    "user",
    [
      "/projects",
      "/library",
      "/repos",
      "/sessions",
      "/usage",
      "/limits",
      "/insights",
      "/settings/clients",
    ],
  ],
  ["Open", ["/fleet", "/repos", "/settings/scanning"]],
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
