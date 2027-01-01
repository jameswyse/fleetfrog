import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";

import { fleet } from "../../actions/testActionTargets.ts";
import { live } from "../../fleet/testFleet.ts";
import { revealSearch } from "../../overview/revealSearch.ts";
import { LocalWorkPage } from "./LocalWorkPage.ts";

test("switching to compact rows only changes the Local work row height", () => {
  const scene = HtmlScene.start(LocalWorkPage, { route: AppRoute.LocalWork(), owner: null })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", live(fleet))
    .keepPending("session")
    .keepPending("layout")
    .expectMount(keepTabInView({ current: "Local work" }))
    .expectMount(revealSearch({}));

  scene.click(HtmlLocator.role("button", { name: "Compact" }));
  assert.deepEqual(scene.pending[0]?.command.args, { patch: { localWork: { compact: true } } });
});
