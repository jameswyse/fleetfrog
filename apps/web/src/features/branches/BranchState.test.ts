import { DateTime, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LocalBranch, MergedPullRequest, Upstream } from "@fleetfrog/protocol/domain/checkout";

import { BranchState, SyncGlyphs, UpstreamState } from "./BranchState.ts";

const at = DateTime.makeUnsafe("2026-09-26T00:00:00Z");

function branch(
  name: string,
  options: {
    readonly tip?: {
      readonly sha?: string;
      readonly merged?: boolean;
      readonly pushed?: boolean;
      readonly localCommits?: number;
    } | null;
    readonly upstream?: Upstream | null;
  } = {},
): LocalBranch {
  const tip =
    options.tip === null
      ? null
      : {
          sha: options.tip?.sha ?? `${name}-sha`,
          subject: "Work",
          committedAt: at,
          merged: options.tip?.merged ?? false,
          pushed: options.tip?.pushed ?? options.tip?.merged ?? false,
          localCommits:
            options.tip?.localCommits ??
            (options.tip?.pushed === true || options.tip?.merged === true ? 0 : 2),
        };

  return { name, upstream: options.upstream ?? null, tip };
}

const mergedPullRequests: ReadonlyArray<MergedPullRequest> = [
  {
    number: 7,
    url: "https://github.com/acme/shop/pull/7",
    branch: "squashed",
    sha: "squashed-sha",
  },
];

const BranchStateView = Html.component({
  name: "BranchStateView",
  props: Schema.Struct({
    branch: LocalBranch,
    merged: Schema.Array(MergedPullRequest),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => BranchState(h, h.props),
});

const UpstreamStateView = Html.component({
  name: "UpstreamStateView",
  props: Schema.Struct({ upstream: Schema.NullOr(Upstream) }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => UpstreamState(h, h.props),
});

const SyncGlyphsView = Html.component({
  name: "SyncGlyphsView",
  props: Schema.Struct({ ahead: Schema.Number, behind: Schema.Number }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => h.span(SyncGlyphs(h, h.props)),
});

test("branch state names a merged branch or merged pull request", () => {
  const merged = HtmlScene.start(BranchStateView, {
    branch: branch("main", { tip: { merged: true } }),
    merged: mergedPullRequests,
  });

  assert(merged.query(Locator.text("Merged", { exact: true })));

  const pulled = HtmlScene.start(BranchStateView, {
    branch: branch("squashed", { tip: { pushed: true } }),
    merged: mergedPullRequests,
  });

  assert(pulled.query(Locator.text("Merged #7", { exact: true })));
});

test("branch state counts local commits until a branch is pushed", () => {
  const local = HtmlScene.start(BranchStateView, {
    branch: branch("local", { tip: { pushed: false, localCommits: 3 } }),
    merged: mergedPullRequests,
  });

  assert(local.query(Locator.text("3 unpushed", { exact: true })));

  const pushed = HtmlScene.start(BranchStateView, {
    branch: branch("pushed", { tip: { pushed: true } }),
    merged: mergedPullRequests,
  });

  assert(pushed.query(Locator.text("No upstream", { exact: true })));
});

test("upstream state explains missing, deleted and up-to-date upstreams", () => {
  const missing = HtmlScene.start(UpstreamStateView, { upstream: null });
  assert(missing.query(Locator.text("No upstream", { exact: true })));

  const deleted = HtmlScene.start(UpstreamStateView, {
    upstream: { name: "origin/main", ahead: 0, behind: 0, gone: true },
  });

  assert(deleted.query(Locator.text("Remote deleted", { exact: true })));

  const current = HtmlScene.start(UpstreamStateView, {
    upstream: { name: "origin/main", ahead: 0, behind: 0, gone: false },
  });

  const upToDate = current.get(Locator.attr("title", "Up to date with origin/main"));

  assert.equal(Locator.textOf(upToDate), "✓Up to date with origin/main");
});

test("sync glyphs announce the commits to push and pull with plural wording", () => {
  const scene = HtmlScene.start(SyncGlyphsView, { ahead: 2, behind: 1 });
  const push = scene.get(Locator.attr("title", "2 commits to push"));
  const pull = scene.get(Locator.attr("title", "1 commit to pull"));

  assert.equal(Locator.textOf(push), "↑22 commits to push");
  assert.equal(Locator.textOf(pull), "↓11 commit to pull");

  const none = HtmlScene.start(SyncGlyphsView, { ahead: 0, behind: 0 });
  assert.equal(none.query(Locator.attr("title", /commit/)), undefined);
});
