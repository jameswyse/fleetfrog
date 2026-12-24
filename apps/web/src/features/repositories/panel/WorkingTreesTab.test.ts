import { DateTime } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { admin } from "#/rpc/testDashboard.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { StartBatch, startBatch } from "../../actions/StartBatch.ts";
import {
  checkout,
  checkoutWith,
  featureCheckout,
  machine,
  mainGit,
  repository,
} from "../../actions/testActionTargets.ts";
import { TidyBranchesDialog } from "../../branches/TidyBranchesDialog.ts";
import { CleanUpWorktreesDialog } from "../../cleanup/CleanUpWorktreesDialog.ts";
import { WorkingTreesTab } from "./WorkingTreesTab.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const anotherMachine = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a09");

const props = {
  repository,
  machine,
  receivedAt: machine.pairedAt,
  selectedPath: checkout.path,
  ignoredBranches: [],
};

const withFeature = (feature: typeof checkout) => ({
  ...props,
  repository: {
    ...repository,
    checkouts: [checkout, feature].map((item) => ({ machineId: machine.id, checkout: item })),
  },
});

const session = {
  _tag: "Open",
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
} as const;

const runs = { active: [], activeBatches: [], latest: [] };

test("a suggested pull runs on the worktree that is behind even when a different one is open", () => {
  const feature = checkoutWith(
    {
      ...mainGit,
      head: {
        _tag: "Branch",
        name: "feature",
        upstream: { name: "origin/feature", ahead: 0, behind: 3, gone: false },
      },
    },
    featureCheckout.path,
    featureCheckout.worktree,
  );

  const scene = HtmlScene.start(WorkingTreesTab, withFeature(feature))
    .loaded("session", session)
    .loaded("runs", runs);

  assert(scene.query(Locator.text("3 commits behind")));
  scene.click(button("Pull")).expectExact(
    startBatch({
      _tag: "Pull",
      targets: [{ machineId: machine.id, repositoryKey: repository.key, path: feature.path }],
      scope: { _tag: "Checkout", machineId: machine.id, path: feature.path },
    }),
  );
  assert.equal(scene.get(button("Pull")).attrs?.disabled, "");
  const warning = new HubRequestUnconfirmed({});
  scene.fail(StartBatch, warning).props(props);
  assert(scene.query(Locator.text(warning.message)));
});

test("changing selection reopens the detail and reveals the selected worktree in a collapsed group", () => {
  const feature = checkoutWith(
    {
      ...mainGit,
      head: {
        _tag: "Branch",
        name: "feature",
        upstream: { name: "origin/feature", ahead: 0, behind: 0, gone: true },
      },
    },
    featureCheckout.path,
    featureCheckout.worktree,
  );

  const initial = withFeature(feature);

  const scene = HtmlScene.start(WorkingTreesTab, initial)
    .loaded("session", session)
    .loaded("runs", runs);

  scene.click(button(/^current/));
  assert.equal(scene.get(button(/^current/)).attrs?.["aria-expanded"], "false");
  const group = button(/^Remote deleted/);
  scene.click(group).click(group);
  assert.equal(scene.query(button(/^feature/)), undefined);
  scene.props({ ...initial, selectedPath: feature.path });
  assert.equal(scene.get(button(/^feature/)).attrs?.["aria-expanded"], "true");
});

test("clean-up keeps the chosen worktree but withdraws its merge evidence after a fresh scan", () => {
  const feature = checkoutWith(
    {
      ...mainGit,
      head: { _tag: "Branch", name: "feature", upstream: null },
      lastCommit: { sha: "merged", subject: "Done", committedAt: machine.pairedAt },
    },
    featureCheckout.path,
    featureCheckout.worktree,
  );

  const initial = withFeature({
    ...feature,
    github: {
      defaultBranch: "main",
      remoteSha: "main-sha",
      trackingSha: null,
      pullRequests: [],
      mergedPullRequests: [
        {
          branch: "feature",
          sha: "merged",
          number: 12,
          url: "https://github.com/acme/shop/pull/12",
        },
      ],
      checkedAt: machine.pairedAt,
    },
  });

  const scene = HtmlScene.start(WorkingTreesTab, initial)
    .loaded("session", session)
    .loaded("runs", runs);

  const target = [
    { path: feature.path, mainPath: checkout.path, branch: "feature", sha: "merged" },
  ];

  scene.loaded("session", {
    ...session,
    _tag: "SignedIn",
    methods: { passwords: true, provider: null, tailscale: null },
    user: { ...admin, role: "user" },
  });
  assert.equal(scene.query(button("Clean up…")), undefined);
  scene.loaded("session", session);
  scene.click(Locator.inside(Locator.attr("aria-label", "Suggested actions"), button("Clean up…")));
  const review = () => Scene.children(scene.view, CleanUpWorktreesDialog)[0]?.props;
  assert.deepEqual(review(), { machine, worktrees: target, finished: target });
  scene.props({
    ...initial,
    repository: { ...repository, checkouts: initial.repository.checkouts.slice(1) },
  });
  assert.deepEqual(review(), { machine, worktrees: target, finished: target });
  assert(
    scene.query(
      Locator.inside(Locator.attr("aria-label", "Suggested actions"), button("Clean up…")),
    ),
  );
  scene.props(props);
  assert.deepEqual(review(), { machine, worktrees: target, finished: [] });
});

test("tidy keeps the linked worktree selected when the main checkout disappears", () => {
  const linked = { machineId: machine.id, checkout: featureCheckout };
  const unreadable = { ...checkout, status: { _tag: "Failed", message: "busy" } as const };

  const scene = HtmlScene.start(WorkingTreesTab, {
    ...props,
    repository: {
      ...repository,
      checkouts: [{ machineId: machine.id, checkout: unreadable }, linked],
    },
  })
    .loaded("session", session)
    .loaded("runs", runs);

  scene.click(button("Delete local…"));
  const latest = { ...repository, checkouts: [linked] };
  scene.props({ ...props, repository: latest });
  assert.match(Scene.children(scene.view, TidyBranchesDialog)[0]?.props, {
    repository: latest,
    checkout: featureCheckout,
    initiallyChosen: ["local"],
  });
});

test("a branch shows its own pull request, not one from another fork's branch of the same name", () => {
  const pull = (number: number, title: string, branch: string) => ({
    number,
    title,
    url: `https://github.com/acme/shop/pull/${number}`,
    branch,
    draft: false,
  });

  const checkedWith = (...pullRequests: ReadonlyArray<ReturnType<typeof pull>>) => ({
    ...checkout,
    github: {
      defaultBranch: "main",
      remoteSha: "main-sha",
      trackingSha: null,
      pullRequests,
      mergedPullRequests: [],
      checkedAt: machine.pairedAt,
    },
  });

  const show = (options: Partial<typeof repository>) =>
    HtmlScene.start(WorkingTreesTab, { ...props, repository: { ...repository, ...options } })
      .loaded("session", session)
      .loaded("runs", runs);

  const mine = checkedWith(pull(12, "Old title", "current"));

  const read = show({
    checkouts: [{ machineId: machine.id, checkout: mine }],
    github: {
      key: repository.key,
      onlyOwn: false,
      readAt: DateTime.add(machine.pairedAt, { minutes: 5 }),
      pullRequests: [pull(13, "Theirs", "current"), pull(12, "New title", "gardener:current")],
    },
  });

  assert(read.query(HtmlLocator.role("link", { name: /New title/ })));
  assert.equal(read.query(HtmlLocator.role("link", { name: /Theirs/ })), undefined);

  const unread = show({
    checkouts: [
      { machineId: machine.id, checkout: checkedWith() },
      { machineId: anotherMachine, checkout: mine },
    ],
  });

  assert.equal(unread.query(HtmlLocator.role("link", { name: /Old title/ })), undefined);
});
