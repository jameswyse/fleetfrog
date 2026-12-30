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
import { revealCurrent } from "../../overview/OverviewSidebar.ts";
import { phoneWidth } from "../../overview/phoneDetails.ts";
import { WorkingTreesTab } from "./WorkingTreesTab.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const anotherMachine = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a09");

const currentFolder = revealCurrent({
  current: checkout.path,
  loaded: true,
  listed: true,
  searching: false,
});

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

test("the checkout shows unfetched GitHub commits only on the matching upstream", () => {
  const show = (name: string, remoteSha: string, behind = 0) => {
    const copy = checkoutWith({
      ...mainGit,
      head: {
        _tag: "Branch",
        name,
        upstream: { name: `origin/${name}`, ahead: 0, behind, gone: false },
      },
    });

    assert(copy.github);

    const entry = {
      machineId: machine.id,
      checkout: { ...copy, github: { ...copy.github, remoteSha } },
    };

    return HtmlScene.start(WorkingTreesTab, {
      ...props,
      repository: { ...repository, checkouts: [entry] },
    })
      .loaded("session", session)
      .loaded("runs", runs)
      .expectMount(currentFolder);
  };

  const notice = Locator.text("New commits on GitHub, not fetched yet");
  const moved = show("main", "new-sha");
  assert(moved.query(notice));
  moved.mediaQuery(phoneWidth, true);
  assert(moved.query(notice));
  assert.equal(moved.query(Locator.text("Up to date")), undefined);
  assert(show("main", "new-sha", 2).query(Locator.text("2 to pull")));
  assert(show("main", "main-sha").query(Locator.text("up to date")));
  assert(show("feature", "new-sha").query(Locator.text("up to date")));
});

test("the changes total explains how many files are untracked", () => {
  const dirty = checkoutWith({
    ...mainGit,
    changed: {
      items: [{ path: "tracked", originalPath: null, staged: ".", unstaged: "M" }],
      total: 1,
    },
    untracked: { items: ["notes"], total: 1 },
  });

  const scene = HtmlScene.start(WorkingTreesTab, {
    ...props,
    repository: { ...repository, checkouts: [{ machineId: machine.id, checkout: dirty }] },
  });

  assert(scene.query(Locator.text("including 1 untracked file")));
});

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
    .loaded("runs", runs)
    .expectMount(currentFolder);

  assert(scene.query(Locator.text("3 commits behind")));
  scene.click(button("Pull")).expectExact(
    startBatch({
      _tag: "Pull",
      targets: [{ machineId: machine.id, repositoryKey: repository.key, path: feature.path }],
      scope: { _tag: "Checkout", machineId: machine.id, path: feature.path },
    }),
  );
  assert.equal(scene.get(button("Pull")).attrs?.disabled, "");
  scene.fail(StartBatch, new HubRequestUnconfirmed({}));
  assert.equal(scene.get(button("Pull")).attrs?.disabled, undefined);
});

test("selecting a folder keeps one detail visible and opens its group", () => {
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
    .loaded("runs", runs)
    .expectMount(currentFolder);

  assert.equal(scene.get(button(/^current/)).attrs?.["aria-current"], "true");
  const group = button(/^Remote deleted/);
  scene.click(group).click(group);
  assert.equal(scene.query(button(/^feature/)), undefined);
  scene.props({ ...initial, selectedPath: feature.path });
  assert.equal(scene.get(button(/^feature/)).attrs?.["aria-current"], "true");
});

function mergedWorktree() {
  const feature = checkoutWith(
    {
      ...mainGit,
      head: { _tag: "Branch", name: "feature", upstream: null },
      lastCommit: { sha: "merged", subject: "Done", committedAt: machine.pairedAt },
    },
    featureCheckout.path,
    featureCheckout.worktree,
  );

  return withFeature({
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
}

test("a phone shows the merged pull request for a worktree without an upstream", () => {
  const scene = HtmlScene.start(WorkingTreesTab, {
    ...mergedWorktree(),
    selectedPath: featureCheckout.path,
  })
    .loaded("session", session)
    .loaded("runs", runs)
    .expectMount(
      revealCurrent({
        current: featureCheckout.path,
        loaded: true,
        listed: true,
        searching: false,
      }),
    )
    .mediaQuery(phoneWidth, true);

  const folder = Locator.attr("aria-label", "Selected folder");
  assert(scene.query(Locator.inside(folder, Locator.text("Merged #12"))));
  assert.equal(scene.query(Locator.inside(folder, Locator.text("No upstream"))), undefined);
});

test("clean-up keeps the chosen worktree but withdraws its merge evidence after a fresh scan", () => {
  const initial = mergedWorktree();

  const scene = HtmlScene.start(WorkingTreesTab, initial)
    .loaded("session", session)
    .loaded("runs", runs)
    .expectMount(currentFolder);

  const target = [
    { path: featureCheckout.path, mainPath: checkout.path, branch: "feature", sha: "merged" },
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
    .loaded("runs", runs)
    .expectMount(currentFolder);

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
      .loaded("runs", runs)
      .expectMount(currentFolder);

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
