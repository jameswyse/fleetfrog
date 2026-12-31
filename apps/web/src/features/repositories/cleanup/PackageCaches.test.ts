import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { machine } from "../../actions/testActionTargets.ts";
import { button } from "../../cleanup/testCleanupDialog.ts";
import { fileSize } from "../folderSize.ts";
import { PackageCaches, CleanCaches, MeasureCaches, focusCacheReview } from "./PackageCaches.ts";

const host = { machine: machine.id, name: "Maple" };

const pnpm = {
  tool: "pnpm",
  version: "12.30.1",
  path: "/store/v11",
  otherPaths: ["/cache/pnpm"],
  bytes: 6_000_000_000,
  stamp: "a".repeat(64),
} as const;

const go = {
  ...pnpm,
  tool: "go",
  bytes: 1_000_000_000,
  version: "go1.26.8",
  path: "/cache/go-build",
  otherPaths: [],
  stamp: "b".repeat(64),
} as const;

const box = HtmlLocator.role("checkbox", { name: "Maple, pnpm store" });
const start = () => HtmlScene.start(PackageCaches, { hosts: [host] });

test("cache sizes stay separate from savings and the review only includes checked caches", () => {
  const scene = start().resolve(MeasureCaches, { _tag: "Measured", caches: [pnpm, go] });
  assert(!HtmlLocator.checked(scene.get(box)));
  assert(
    !HtmlLocator.checked(
      scene.get(HtmlLocator.role("checkbox", { name: "Maple, Go build cache" })),
    ),
  );
  assert(scene.query(Locator.text(fileSize(pnpm.bytes))));
  assert(scene.query(Locator.text(fileSize(go.bytes))));
  scene
    .click(box)
    .click(button("Review 1 cache"))
    .emitted({ _tag: "Reviewing", open: true })
    .resolve(focusCacheReview, { found: true });
  assert(scene.query(Locator.text(fileSize(pnpm.bytes))));
  assert(!scene.query(Locator.text(fileSize(go.bytes))));
  assert(scene.query(Locator.text("pnpm store prune")));
  assert(!scene.query(Locator.text("go clean -cache")));
  assert(scene.query(Locator.text("Step 3 of 3")));
  scene.click(button("Remove unused packages"));
  assert(!scene.query(Locator.text("Step 3 of 3")));
  scene
    .resolve(CleanCaches, [
      {
        item: { ...host, cache: pnpm },
        result: { _tag: "Skipped", message: "The store changed. Scan again." },
      },
    ])
    .resolve(focusCacheReview, { found: true });
  assert(!scene.query(Locator.text("Step 3 of 3")));
  assert(scene.query(Locator.text("Skipped. The store changed. Scan again.")));
  assert(!scene.query(button("Remove unused packages")));
  scene.click(button("Done")).emitted({ _tag: "Done" });
});

test("a busy store shows how to fix it and cannot be selected", () => {
  const scene = start().resolve(MeasureCaches, {
    _tag: "Measured",
    caches: [{ ...pnpm, blocked: "Run pnpm install in /src/orchard first." }],
  });

  assert(scene.query(Locator.text("Run pnpm install in /src/orchard first.")));
  assert.equal(scene.get(box).attrs?.disabled, "");
  assert.equal(scene.get(button("Review caches")).attrs?.disabled, "");
  scene
    .click(button("Measure Maple again"))
    .resolve(MeasureCaches, { _tag: "Measured", caches: [pnpm] });
  assert(!HtmlLocator.checked(scene.get(box)));
});

test("results use measured sizes, including zero, and omit a missing second reading", () => {
  for (const result of [{ _tag: "Cleaned", nowBytes: 0 }, { _tag: "Cleaned" }] as const) {
    const scene = start().resolve(MeasureCaches, { _tag: "Measured", caches: [pnpm] });
    scene
      .click(box)
      .click(button("Review 1 cache"))
      .emitted({ _tag: "Reviewing", open: true })
      .resolve(focusCacheReview, { found: true });
    scene
      .click(button("Remove unused packages"))
      .resolve(CleanCaches, [{ item: { ...host, cache: pnpm }, result }])
      .resolve(focusCacheReview, { found: true });
    assert(scene.query(Locator.text("Unused packages removed")));
    assert.equal(Boolean(scene.query(Locator.text(fileSize(pnpm.bytes)))), "nowBytes" in result);
    assert.equal(Boolean(scene.query(Locator.text("0 bytes"))), "nowBytes" in result);
  }
});

test("losing the only machine during review returns to Measure", () => {
  const scene = start().resolve(MeasureCaches, { _tag: "Measured", caches: [pnpm] });
  scene
    .click(box)
    .click(button("Review 1 cache"))
    .emitted({ _tag: "Reviewing", open: true })
    .resolve(focusCacheReview, { found: true });
  assert(scene.query(button("Remove unused packages")));
  scene.props({ hosts: [] }).emitted({ _tag: "Done" });
});

test("a disconnect keeps the results of a cleanup that has already started", () => {
  const scene = start().resolve(MeasureCaches, { _tag: "Measured", caches: [pnpm, go] });
  scene
    .click(box)
    .click(HtmlLocator.role("checkbox", { name: "Maple, Go build cache" }))
    .click(button("Review 2 caches"))
    .emitted({ _tag: "Reviewing", open: true })
    .resolve(focusCacheReview, { found: true });
  scene
    .click(button("Clean up 2 caches"))
    .resolve(CleanCaches, [
      { item: { ...host, cache: pnpm }, result: { _tag: "Cleaned", nowBytes: 0 } },
      {
        item: { ...host, cache: go },
        result: { _tag: "Skipped", message: "Try again.", nowBytes: 2_000_000_000 },
      },
    ])
    .resolve(focusCacheReview, { found: true });
  scene.props({ hosts: [] });
  assert(scene.query(Locator.text("Unused packages removed")));
  assert(scene.query(Locator.text("Skipped. Try again.")));
  assert(scene.query(Locator.text("1 GB")));
  assert(scene.query(Locator.text("2 GB")));
  scene.click(button("Done")).emitted({ _tag: "Done" });
});
