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
    .type(HtmlLocator.role("searchbox", { name: "Search repos" }), "APP");
  assert.equal(scene.query(HtmlLocator.role("checkbox", { name: /api/ })), undefined);
  scene
    .click(HtmlLocator.role("checkbox", { name: /app/ }))
    .click(HtmlLocator.role("button", { name: "Link repos" }));

  scene.emitted({
    _tag: "Submitted",
    submission: { _tag: "Links", keys: ["remote:example.test/api", "remote:example.test/app"] },
  });
});
