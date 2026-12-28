import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { RepositoryPicker } from "./RepositoryPicker.ts";
import { snapshot, other } from "./testProjects.ts";

test("linking an existing project checks keys and sends only the selected repositories", () => {
  const repositories = ["api", "app", "legacy", "lamp", "pond", "pump", "seed", "shed", "vine"].map(
    (label) => ({
      label,
      key:
        label === "legacy"
          ? "remote:example.test/" + "x".repeat(2048)
          : "remote:example.test/" + label,
    }),
  );

  const scene = HtmlScene.start(RepositoryPicker, {
    snapshot: { ...snapshot, repositories },
    projectId: other,
    blocked: false,
  });

  assert(
    scene.query(
      Locator.and(HtmlLocator.role("checkbox", { name: /legacy/ }), Locator.attr("disabled")),
    ),
  );
  scene
    .click(HtmlLocator.role("checkbox", { name: /api/ }))
    .emitted({ _tag: "ChangedDraft", dirty: true })
    .type(HtmlLocator.role("searchbox", { name: "Search repos" }), "APP");
  scene
    .keydown(HtmlLocator.role("searchbox", { name: "Search repos" }), "Enter")
    .expectDefaultPrevented();
  assert.equal(scene.query(HtmlLocator.role("checkbox", { name: /api/ })), undefined);
  scene
    .click(HtmlLocator.role("checkbox", { name: /app/ }))
    .emitted({ _tag: "ChangedDraft", dirty: true })
    .click(HtmlLocator.role("button", { name: "Link repos" }));

  scene.emitted({
    _tag: "Submitted",
    submission: { _tag: "Links", keys: ["remote:example.test/api", "remote:example.test/app"] },
  });
});

test("the search shows above eight rows, counting a chosen repository that went away", () => {
  const repositories = ["api", "app", "docs", "lamp", "pond", "pump", "seed", "shed", "vine"].map(
    (label) => ({ label, key: "remote:example.test/" + label }),
  );

  const props = { snapshot: { ...snapshot, repositories }, projectId: other, blocked: false };
  const search = HtmlLocator.role("searchbox", { name: "Search repos" });
  const scene = HtmlScene.start(RepositoryPicker, props);

  scene
    .click(HtmlLocator.role("checkbox", { name: /api/ }))
    .emitted({ _tag: "ChangedDraft", dirty: true })
    .props({ ...props, snapshot: { ...snapshot, repositories: repositories.slice(1) } });
  assert(scene.query(search));

  scene.click(HtmlLocator.role("checkbox", { name: /Unavailable/ }));
  assert.equal(scene.query(search), undefined);
});
