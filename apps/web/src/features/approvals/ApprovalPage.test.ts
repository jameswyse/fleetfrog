import { DateTime, Redacted, Schema } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { admin } from "#/rpc/testDashboard.ts";
import {
  Approval,
  type ApprovalFindings,
  type FoundItems,
} from "@fleetfrog/protocol/dashboard/approvals";
import { RequestedSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import { ActionOutcome, SkipReason } from "@fleetfrog/protocol/domain/action";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { libraryFolderWarnings } from "@fleetfrog/protocol/domain/agentSettings";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { ApprovalAction } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { fleet, live, statsOnly } from "../fleet/testFleet.ts";
import { focusQuestion, SignOut, SignOutOutcome } from "../shell/SignOut.ts";
import { skillFile, skillItem, skillText } from "../skills/testSkills.ts";
import {
  ApprovalMessage,
  ApprovalPage,
  copyToken,
  Decide,
  focusLoss,
  focusOutcome,
  focusPage,
} from "./ApprovalPage.ts";

const id = "6a1f1f0e-7a5b-4c56-8a9c-0d3c5c0e6f11";
const at = DateTime.makeUnsafe("2026-05-04T04:00:00Z");

const asked = {
  action: "Discard",
  name: "orchard",
  machine: "workshop",
  client: "Notebook",
} as const;

type Discard = Extract<ApprovalFindings, { _tag: "Discard" }>;

const changed = (path: string, isNew = false) => ({ path, kind: "Changed", isNew }) as const;

const discard = (change: Partial<Discard> = {}): Discard => ({
  _tag: "Discard",
  machineId: MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001"),
  machine: "workshop",
  repositoryKey: RepositoryKey.make("github.com/meadow/orchard"),
  path: "~/code/orchard",
  branch: "feat/irrigation",
  switchTo: null,
  files: [
    { path: "notes/", kind: "UntrackedFolder", isNew: false },
    { path: "scripts/calibrate.ts", kind: "Untracked", isNew: false },
    changed("src/valves.ts"),
  ],
  untrackedKept: 0,
  unpushedCommits: 3,
  ...change,
});

const waiting = (change: Partial<typeof Approval.cases.Waiting.Type> = {}) =>
  Approval.cases.Waiting.make({
    ...asked,
    reason: "Start again from the last commit.",
    requestedAt: at,
    expiresAt: DateTime.add(at, { hours: 24 }),
    revision: "first",
    findings: discard(),
    checking: false,
    problem: null,
    ...change,
  });

const batchId = BatchId.make("0f6e5e1c-54a5-4be5-9d0e-4c1b7f3a2d10");
const decided = { ...asked, decidedAt: at };
const approved = { ...decided, revision: "first" };
const running = Approval.cases.Running.make({ ...approved, batchId });

const finished = (outcome: ActionOutcome) =>
  Approval.cases.Finished.make({
    ...approved,
    batchId,
    outcome,
    done: outcome._tag === "Succeeded" ? 1 : 0,
    kept: outcome._tag === "Succeeded" ? 0 : 1,
  });

const discarded = finished(
  ActionOutcome.cases.Succeeded.make({ result: { _tag: "Discarded", files: 3 } }),
);

const page = () =>
  HtmlScene.start(ApprovalPage, { id, user: admin })
    .resolve(focusPage, { found: true })
    .loaded("fleet", { status: "Live", snapshot: null })
    .loaded("now", DateTime.toEpochMillis(at));

type Scene = ReturnType<typeof page>;

const show = (scene: Scene, value: Approval) => scene.loaded("approval", { _tag: "Ready", value });

const open = (value: Approval) => show(page(), value);

const button = (name: string) => HtmlLocator.role("button", { name });

const dangerButton = (label: string) =>
  Locator.and(button(label), Locator.className("bg-danger-soft"));

const title = (name: string) => HtmlLocator.role("heading", { name, level: 1 });
const approve = button("Approve and discard");
const seen = (scene: Scene, text: string) => scene.query(Locator.text(text)) !== undefined;

const isOff = (scene: Scene, name: string) =>
  scene.get(button(name)).attrs?.["aria-disabled"] === "true";

const approval = (revision = "first") => Decide.make({ id, approve: { revision } });

test("the page leads with what would go and keeps the agent's words apart", () => {
  const scene = open(waiting());

  for (const text of [
    "2 files and 1 folder will be discarded",
    "2 are untracked, so Git has no copy of them.",
    "notes/",
    "scripts/calibrate.ts",
    "The 3 unpushed commits stay on feat/irrigation.",
    "~/code/orchard",
    "In Notebook's words",
    "Approve only if you asked Notebook for this.",
    admin.email,
  ]) {
    assert(seen(scene, text), text);
  }

  assert(scene.query(title("Discard changes in orchard on workshop?")));
  assert.equal(
    Locator.textOf(scene.get(Locator.tag("blockquote"))),
    "Start again from the last commit.",
  );
});

test("the footer says when each pending request expires", () => {
  for (const action of ApprovalAction.literals) {
    const scene = open(waiting({ action, findings: null }));
    assert(seen(scene, "Request expires "), action);
  }
});

test("approving sends what the person reviewed, once", () => {
  const scene = open(waiting()).click(approve).expectExact(approval()).keepPending(Decide);
  assert(seen(scene, "Sending your approval…"));
  scene.click(approve).expectIgnored().click(button("Decline")).expectIgnored();
});

test("a change while the page is open keeps the list still and stops the approval", () => {
  const next = waiting({
    revision: "second",
    findings: discard({ files: [changed("src/zones.ts", true), changed("src/valves.ts")] }),
  });

  const scene = show(open(waiting()), next);
  assert(seen(scene, "This request just changed."));
  assert(seen(scene, "scripts/calibrate.ts"));
  assert(!seen(scene, "src/zones.ts"));
  assert(isOff(scene, "Approve and discard"));
  assert(!isOff(scene, "Decline"));

  scene.click(button("Show what changed")).resolve(focusLoss, { found: true });
  assert(seen(scene, "src/zones.ts"));
  assert(!seen(scene, "scripts/calibrate.ts"));
  assert(seen(scene, "1 file is new since Notebook asked."));
  scene.click(approve).expectExact(approval("second"));
});

test("an approval the hub refuses because something changed asks for another review", () => {
  const scene = open(waiting())
    .click(approve)
    .resolve(Decide, ApprovalMessage.Answered({ approval: waiting({ revision: "second" }) }));

  assert(seen(scene, "This request just changed."));
  assert(isOff(scene, "Approve and discard"));
});

test("a request that can't run now can still be declined", () => {
  const problem = "workshop is offline. Reconnect it first.";
  const scene = open(waiting({ problem }));
  assert(seen(scene, problem));
  assert(isOff(scene, "Approve and discard"));
  scene.click(button("Decline")).expectExact(Decide.make({ id, approve: null }));
});

test("nothing can be decided while FleetFrog isn't answering", () => {
  const scene = open(waiting()).loaded("fleet", { status: "Reconnecting", snapshot: null });
  assert(seen(scene, "FleetFrog isn't answering. Reconnecting…"));
  assert(isOff(scene, "Approve and discard"));
  assert(isOff(scene, "Decline"));
  assert(seen(scene, "scripts/calibrate.ts"));
});

test("an unconfirmed answer says so and can be sent again", () => {
  const reason = "FleetFrog didn't confirm your answer.";

  const scene = open(waiting()).click(approve).resolve(Decide, ApprovalMessage.Failed({ reason }));

  assert(seen(scene, reason));
  scene.click(approve).expectExact(approval());
});

test("the list stays in place while the discard runs and finishes", () => {
  const scene = open(waiting())
    .click(approve)
    .resolve(Decide, ApprovalMessage.Answered({ approval: running }))
    .resolve(focusOutcome, { found: true });

  assert(scene.query(title("Discarding changes in orchard on workshop")));
  assert(seen(scene, "scripts/calibrate.ts"));
  assert(seen(scene, "Discarding on workshop…"));
  assert.equal(scene.query(approve), undefined);

  show(scene, waiting());
  assert.equal(scene.query(approve), undefined);

  show(scene, discarded);
  assert(scene.query(title("Discarded changes in orchard on workshop")));
  assert(seen(scene, "2 files and 1 folder were discarded"));
  assert(scene.query(HtmlLocator.role("link", { name: "Open Trash" })));
});

test("another tab never lists files that weren't what was approved", () => {
  const scene = show(
    show(open(waiting()), waiting({ revision: "second" })),
    Approval.cases.Finished.make({ ...discarded, revision: "second" }),
  ).resolve(focusPage, { found: true });

  assert(scene.query(title("Discarded changes in orchard on workshop")));
  assert(!seen(scene, "scripts/calibrate.ts"));
});

test("a change that also blocks the request can still be reviewed", () => {
  const problem = "workshop is offline. Reconnect it first.";
  const scene = show(open(waiting()), waiting({ revision: "second", problem }));
  assert(seen(scene, problem));
  scene.click(button("Show what changed")).resolve(focusLoss, { found: true });
  assert(isOff(scene, "Approve and discard"));
});

test("a discard that stopped safely says so, and one that may have started says to check", () => {
  const nothing = [
    ActionOutcome.cases.MachineOffline.make({}),
    ActionOutcome.cases.Skipped.make({ reason: SkipReason.cases.ChangedSinceInspection.make({}) }),
    ActionOutcome.cases.Skipped.make({ reason: SkipReason.cases.NoChanges.make({}) }),
  ];

  for (const outcome of nothing) {
    assert(open(finished(outcome)).query(title("Nothing was discarded")), outcome._tag);
  }

  const unclear = [
    ActionOutcome.cases.Interrupted.make({}),
    ActionOutcome.cases.Cancelled.make({}),
    ActionOutcome.cases.Failed.make({ message: "git reset failed" }),
  ];

  for (const outcome of unclear) {
    const scene = open(finished(outcome));
    assert(scene.query(title("Check orchard on workshop")), outcome._tag);
    assert(seen(scene, "Some changes may already be in the Trash."));
  }
});

test("a link opened after the decision says how it ended and offers no buttons", () => {
  for (const [value, heading] of [
    [running, "Discarding changes in orchard on workshop"],
    [discarded, "Discarded changes in orchard on workshop"],
    [Approval.cases.Declined.make(decided), "Request declined"],
    [Approval.cases.Expired.make({ ...asked, expiresAt: at }), "This request expired"],
  ] as const) {
    const scene = open(value);
    assert(scene.query(title(heading)), heading);
    assert(!seen(scene, "Request expires"), heading);
    assert.equal(scene.query(approve), undefined);
    assert.equal(scene.query(button("Decline")), undefined);
  }
});

test("somebody else's request and a missing one look the same", () => {
  const scene = open(Approval.cases.Missing.make({}));
  assert(scene.query(title("Nothing to approve here")));
  assert(scene.query(button("Sign in with another account")));
});

test("switching accounts asks about unsaved drafts before signing out", () => {
  const owner = admin.id;
  const drafts = [{ key: "report", value: "Draft" }];

  const question = open(Approval.cases.Missing.make({}))
    .click(button("Sign in with another account"))
    .resolve(
      SignOut.make({ owner, answer: null, known: [] }),
      SignOutOutcome.Ask({ question: { kind: "Stored", drafts, answer: null } }),
    )
    .resolve(focusQuestion, { found: true });

  assert(seen(question, "You have an unsaved Library draft."));
  assert.equal(question.query(button("Sign in with another account")), undefined);

  const failed = question
    .click(button("Discard and sign out"))
    .resolve(
      SignOut.make({ owner, answer: "Discard", known: drafts }),
      SignOutOutcome.Ask({ question: { kind: "Failed", drafts, answer: null } }),
    )
    .resolve(focusQuestion, { found: true });

  assert(seen(failed, "Couldn't discard your draft."));

  failed
    .click(button("Sign out anyway"))
    .resolve(SignOut.make({ owner, answer: "Keep", known: drafts }), SignOutOutcome.SignedOut());
});

test("switching accounts needs a separate choice to lose an edit with no stored copy", () => {
  const owner = admin.id;
  const drafts = [{ key: "report", value: "New text" }];

  const ask = () =>
    open(Approval.cases.Missing.make({}))
      .click(button("Sign in with another account"))
      .resolve(
        SignOut.make({ owner, answer: null, known: [] }),
        SignOutOutcome.Ask({ question: { kind: "Unkept", drafts, answer: null } }),
      )
      .resolve(focusQuestion, { found: true });

  const question = ask();

  assert(seen(question, "Your latest Library edit isn’t saved."));
  assert(question.click(button("Keep editing")).query(button("Sign in with another account")));

  ask()
    .click(button("Discard edit and sign out"))
    .resolve(
      SignOut.make({ owner, answer: "DiscardEdit", known: drafts }),
      SignOutOutcome.SignedOut(),
    );
});

test("nothing can be approved while sign-in is off", () => {
  const scene = HtmlScene.start(ApprovalPage, { id, user: null }).resolve(focusPage, {
    found: true,
  });

  assert(seen(scene, "Turn on sign-in to approve requests"));
});

test("switching branches says what stays, and where commits on no branch go", () => {
  const files = [changed("src/valves.ts")];

  const onBranch = open(
    waiting({ findings: discard({ files, switchTo: "main", untrackedKept: 2 }) }),
  );

  assert(onBranch.query(title("Discard changes in orchard on workshop and switch to main?")));
  assert(seen(onBranch, "2 untracked files and folders stay where they are."));
  assert(!seen(onBranch, "Commits that aren't on a branch"));

  const detached = open(waiting({ findings: discard({ files, switchTo: "main", branch: null }) }));
  assert(seen(detached, "1 file and 3 unpushed commits will be discarded"));
  assert(seen(detached, "Commits that aren't on a branch go there too."));
  assert(!seen(detached, "unpushed commits stay"));
});

test("declined and expired deletion requests don't claim the item is still in the Library", () => {
  const item = {
    ...asked,
    action: "DeleteLibraryItem",
    name: "Pump wiring",
    machine: null,
  } as const;

  for (const request of [
    Approval.cases.Declined.make({ ...item, decidedAt: at }),
    Approval.cases.Expired.make({ ...item, expiresAt: at }),
  ]) {
    const scene = open(request);
    assert(seen(scene, "This request didn't delete the item"));
    assert(!seen(scene, "still in the Library"));
  }
});

test("deleting a Library item lists every version and says it can't be undone", () => {
  const version = {
    kind: "file",
    file: "wiring.pdf",
    files: 1,
    size: 1_200_000,
    trashed: false,
    isNew: false,
  } as const;

  const item = {
    action: "DeleteLibraryItem",
    name: "Pump wiring",
    machine: null,
    findings: {
      _tag: "DeleteLibraryItem",
      item: "4f4a9c22-0b1e-4a55-9a37-1fbb8d2f3c01",
      versions: [
        { ...version, version: 2 },
        { ...version, version: 1, trashed: true },
      ],
    },
  } as const;

  const scene = open(waiting(item));
  assert(scene.query(title("Permanently delete Pump wiring?")));

  for (const text of [
    "2 versions will be erased",
    "You can't undo this.",
    "Version 1, wiring.pdf",
    "1.2 MB, in the Trash",
  ]) {
    assert(seen(scene, text), text);
  }

  scene
    .click(button("Delete Library item"))
    .expectExact(approval())
    .resolve(
      Decide,
      ApprovalMessage.Answered({
        approval: Approval.cases.Finished.make({
          ...approved,
          action: item.action,
          name: item.name,
          machine: null,
          batchId: null,
          outcome: null,
          done: 1,
          kept: 0,
        }),
      }),
    )
    .resolve(focusOutcome, { found: true });

  assert(scene.query(title("Permanently deleted Pump wiring")));
  assert.equal(scene.query(HtmlLocator.role("link", { name: "Pump wiring" })), undefined);
});

const folder = {
  machineId: MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001"),
  machine: "workshop",
  repositoryKey: RepositoryKey.make("github.com/meadow/orchard"),
  path: "~/code/orchard",
  changedSinceAsked: false,
};

const found = (
  kind: FoundItems["kind"],
  items: ReadonlyArray<Partial<FoundItems["items"][number]> & { readonly name: string }>,
  total = items.length,
): FoundItems => ({ kind, total, items: items.map((item) => ({ isNew: false, ...item })) });

const copy = (
  change: Partial<Extract<ApprovalFindings, { _tag: "DeleteCopy" }>> = {},
): ApprovalFindings => ({
  _tag: "DeleteCopy",
  ...folder,
  sizeBytes: 48_000_000,
  remote: { _tag: "Fetched" },
  unpushedCommits: 3,
  submodules: 0,
  brokenWorktrees: 0,
  operation: null,
  lost: [
    found("UnpushedBranch", [{ name: "feat/irrigation", commits: 3 }]),
    found("CommitOnNoBranch", [{ name: "a1b2c3d Try a rain sensor" }]),
    found("NewFile", [{ name: "notes.md" }]),
    found("IgnoredFile", [{ name: ".env", sizeBytes: 1200 }], 4),
    found("Stash", [{ name: "On main: half a trellis" }]),
  ],
  caches: found("Cache", [{ name: "node_modules/", sizeBytes: 40_000_000 }]),
  ...change,
});

const trashing = () =>
  waiting({
    action: "Trash",
    findings: {
      _tag: "Trash",
      ...folder,
      linkedWorktrees: 1,
      emptyTrashDays: 7,
      caches: found("Cache", [{ name: "node_modules", sizeBytes: 40_000_000 }]),
    },
  });

test("trashing with cache deletion distinguishes what can be restored", () => {
  const scene = open(trashing());
  assert(scene.query(title("Move orchard on workshop to the Trash and delete its caches?")));
  assert(seen(scene, "1 linked worktree"));
  assert(seen(scene, "after 7 days"));
  assert(seen(scene, "You can't restore anything in the cache folders."));
  assert(seen(scene, "node_modules"));
  assert(scene.query(button("Trash and delete caches")));
});

test("approvals name the clones that would break", () => {
  const borrowingClones = { items: ["~/shed"], total: 1 };
  const trash = trashing();
  assert(trash.findings?._tag === "Trash");

  const moving = open({ ...trash, findings: { ...trash.findings, borrowingClones } });
  const clone = "This breaks another clone that borrows its Git history";
  assert(seen(moving, `${clone}, until you restore it: ~/shed`));
  assert(moving.query(button("Trash and delete caches")));

  const deleting = open(waiting({ action: "DeleteCopy", findings: copy({ borrowingClones }) }));
  assert(seen(deleting, `${clone}, and you can't undo it: ~/shed`));
  deleting.click(button("Delete copy")).expectExact(approval());
});

test("the open Trash approval shows the same cache result as the reopened link", () => {
  for (const [freedBytes, message] of [
    [0, "No cache space was freed."],
    [40000000, "of caches. Restoring the copy won't bring those files back."],
  ] as const) {
    const done = Approval.cases.Finished.make({
      ...discarded,
      action: "Trash",
      outcome: ActionOutcome.cases.Succeeded.make({ result: { _tag: "Trashed", freedBytes } }),
    });

    const scene = show(
      open(trashing()),
      Approval.cases.Running.make({ ...running, action: "Trash" }),
    ).resolve(focusOutcome, { found: true });

    assert(!seen(scene, "You can't restore anything in the cache folders."));
    const completed = show(scene, done).resolve(focusPage, { found: true });

    for (const result of [completed, open(done)]) {
      assert(seen(result, message), message);
      assert(!seen(result, "You can't restore anything in the cache folders."));
      assert(result.query(HtmlLocator.role("link", { name: "Open Trash" })));
    }
  }
});

test("deleting a copy leads with everything only it has, by name", () => {
  const scene = open(waiting({ action: "DeleteCopy", findings: copy() }));
  assert(scene.query(title("Permanently delete orchard on workshop?")));

  for (const text of [
    "3 unpushed commits, 5 files and folders and 1 stash will be lost for good",
    "You can't undo this. Nothing goes to the Trash.",
    "feat/irrigation",
    "Unpushed commits on no branch",
    "a1b2c3d Try a rain sensor",
    "notes.md",
    ".env",
    "and 3 more",
    "On main: half a trellis",
    "Caches go too, and tools rebuild them: node_modules/ (40 MB).",
  ]) {
    assert(seen(scene, text), text);
  }

  scene.click(button("Delete copy")).expectExact(approval());

  const caches = found("Cache", [{ name: "node_modules/", sizeBytes: 40_000_000 }], 150);
  const many = open(waiting({ action: "DeleteCopy", findings: copy({ caches }) }));
  assert(seen(many, "node_modules/ and 149 more (at least 40 MB)."));
});

test("a copy with nothing of its own says what FleetFrog found, and what it couldn't check", () => {
  const empty = { lost: [], unpushedCommits: 0 };
  const lead = "FleetFrog found nothing that's only in this copy";
  assert(seen(open(waiting({ action: "DeleteCopy", findings: copy(empty) })), lead));

  for (const [unchecked, note] of [
    [
      { remote: { _tag: "Unreachable", message: "No route to host" } },
      "didn't check whether tags are pushed",
    ],
    [{ submodules: 1 }, "FleetFrog didn't check its branches and changes."],
    [{ operation: "rebase" }, "in progress here."],
  ] as const) {
    const scene = open(
      waiting({ action: "DeleteCopy", findings: copy({ ...empty, ...unchecked }) }),
    );

    assert(seen(scene, lead));
    assert(seen(scene, note), note);
  }

  const alone = open(
    waiting({
      action: "DeleteCopy",
      findings: copy({ remote: { _tag: "NoRemote" }, unpushedCommits: 9 }),
    }),
  );

  assert(seen(alone, "It has no remote, so every commit and tag is only here."));
});

test("a folder is checked before it can be approved, and the page says when it changed", () => {
  const unchecked = waiting({
    action: "DeleteCopy",
    findings: null,
    checking: true,
    problem: "You can approve this once FleetFrog has finished checking.",
  });

  const scene = open(unchecked);
  assert(seen(scene, "Checking what this folder holds now."));
  assert.equal(scene.query(button("Delete copy")), undefined);

  show(
    scene,
    waiting({
      action: "DeleteCopy",
      revision: "second",
      findings: copy({
        changedSinceAsked: true,
        lost: [found("NewFile", [{ name: "harvest.csv", isNew: true }])],
      }),
    }),
  );

  assert(!seen(scene, "Checking what this folder holds now."));
  assert(seen(scene, "harvest.csv"));
  assert(
    seen(
      scene,
      "This folder has changed since Notebook asked, so what it told you may be out of date. New items are marked.",
    ),
  );
  scene.click(button("Delete copy")).expectExact(approval("second"));
});

test("removing a worktree keeps what goes for good apart from what can be put back", () => {
  const findings: ApprovalFindings = {
    _tag: "RemoveWorktree",
    ...folder,
    branch: "pruning",
    changes: [found("ChangedFile", [{ name: "src/shears.ts" }])],
    changesGoTo: "Stash",
    lost: [found("IgnoredFile", [{ name: ".env", sizeBytes: 1200 }])],
    caches: null,
    detachedCommits: 0,
    locked: "on a USB drive",
    missing: null,
  };

  const scene = open(waiting({ action: "RemoveWorktree", name: "orchard-pruning", findings }));
  assert(scene.query(title("Remove the worktree orchard-pruning on workshop?")));

  for (const text of [
    "1 file or folder will be lost for good",
    "These changes go to a new stash in the repo, so you can get them back:",
    "src/shears.ts",
    "Its branch, pruning, stays in the repo.",
    "It's locked against removal (“on a USB drive”). This removes it anyway.",
  ]) {
    assert(seen(scene, text), text);
  }

  scene.click(button("Remove worktree")).expectExact(approval());
});

test("emptying the Trash lists each item, and says how many went if some stayed", () => {
  const item = {
    machine: "workshop",
    repository: "orchard",
    branch: null,
    folder: null,
    commit: null,
    sizeBytes: null,
    trashedAt: at,
    worktrees: [],
  };

  const findings: ApprovalFindings = {
    _tag: "EmptyTrash",
    alreadyGone: 1,
    items: [
      {
        ...item,
        kind: "Checkout",
        name: "~/code/orchard-old",
        branch: "main",
        commit: "f00dcaf Fix the gate",
        sizeBytes: 8_000_000,
        worktrees: ["~/code/orchard-fix"],
      },
      {
        ...item,
        kind: "Stash",
        name: "On main: old fence",
        folder: "~/code/orchard",
        commit: "beefbee",
      },
    ],
  };

  const name = "2 items in the Trash";
  const scene = open(waiting({ action: "EmptyTrash", name, findings }));
  assert(scene.query(title("Permanently delete 2 items in the Trash on workshop?")));

  for (const text of [
    "1 copy and 1 stash will be deleted for good",
    "Copy, on main, at f00dcaf Fix the gate, 8 MB, with worktree ~/code/orchard-fix, trashed 4 May 2026, ",
    "Stash from orchard, in ~/code/orchard, at beefbee, trashed",
    "FleetFrog can't list what's inside a copy in the Trash.",
    "FleetFrog can't find 1 item Notebook asked about, so it isn't included.",
  ]) {
    assert(seen(scene, text), text);
  }

  const partly = open(
    Approval.cases.Finished.make({
      ...finished(ActionOutcome.cases.MachineOffline.make({})),
      action: "EmptyTrash",
      name,
      done: 1,
    }),
  );

  assert(partly.query(title("1 of 2 items deleted")));
  assert(seen(partly, "FleetFrog couldn't confirm that the other one was deleted."));
});

test("what to do before deciding on the Trash goes once it's approved", () => {
  const findings: ApprovalFindings = {
    _tag: "EmptyTrash",
    alreadyGone: 0,
    items: [
      {
        kind: "Checkout",
        name: "~/code/orchard-old",
        machine: "workshop",
        repository: "orchard",
        branch: "main",
        folder: null,
        commit: null,
        sizeBytes: 8_000_000,
        trashedAt: at,
        worktrees: [],
      },
    ],
  };

  const about = { action: "EmptyTrash", name: "orchard-old" } as const;
  const scene = open(waiting({ ...about, findings }));
  assert(seen(scene, "decline this and restore it first"));

  scene
    .click(button("Delete permanently"))
    .resolve(Decide, ApprovalMessage.Answered({ approval: { ...running, ...about } }))
    .resolve(focusOutcome, { found: true });

  assert(!seen(scene, "decline this and restore it first"));
});

test("emptying the Trash automatically lists what goes first and says it keeps going", () => {
  const item = {
    kind: "Checkout",
    machine: "workshop",
    repository: "orchard",
    branch: null,
    folder: null,
    commit: null,
    sizeBytes: 8_000_000,
    trashedAt: at,
    worktrees: [],
  } as const;

  const findings = {
    _tag: "EmptyTrashAutomatically",
    days: 30,
    was: null,
    now: [{ ...item, name: "~/code/orchard-old" }],
    soon: [{ ...item, name: "~/code/pond", goesAt: DateTime.add(at, { days: 3 }) }],
    later: 2,
    held: [{ ...item, machine: "shed", name: "~/code/reeds" }],
    offline: ["shed"],
    repositoriesOff: ["barn"],
    changedSinceAsked: true,
  } satisfies ApprovalFindings;

  const about = {
    action: "EmptyTrashAutomatically",
    name: "after 30 days",
    machine: null,
  } as const;

  const scene = open(waiting({ ...about, findings }));
  assert(scene.query(title("Empty the Trash automatically after 30 days?")));

  for (const text of [
    "1 copy (8 MB) will be deleted for good straight away",
    "From then on, FleetFrog deletes every copy 30 days after it goes to the Trash, without asking again.",
    "old enough on 7 May 2026",
    "1 more copy will be old enough within 7 days.",
    "2 more copies in the Trash go later, 30 days after being trashed.",
    "8 MB, workshop, trashed",
    "Waiting for their machine",
    "shed is offline. Its copies can't go until it reconnects.",
    "barn has Repositories off, so any copies in its Trash stay until that's turned on.",
    "Each copy goes with the branches and stashes inside it.",
    "This setting has changed since",
    "Copies stay until someone empties the Trash",
    "decline this and restore it first",
  ]) {
    assert(seen(scene, text), text);
  }

  const saved = Approval.cases.Finished.make({
    ...approved,
    ...about,
    batchId: null,
    outcome: null,
    done: 1,
    kept: 0,
  });

  scene
    .click(button("Set 30-day retention"))
    .resolve(Decide, ApprovalMessage.Answered({ approval: saved }))
    .resolve(focusOutcome, { found: true });

  assert(seen(scene, "The setting is saved"));
  assert(seen(scene, "1 copy (8 MB) will be deleted for good straight away"));
  assert(open(saved).query(title("The Trash now empties automatically after 30 days")));

  const quiet = {
    ...findings,
    was: 90,
    now: [],
    held: [],
    soon: [],
    later: 0,
    offline: [],
    repositoriesOff: [],
    changedSinceAsked: false,
  } as const;

  const nothing = open(waiting({ ...about, findings: quiet }));
  assert(seen(nothing, "Nothing is old enough to delete yet"));
  assert(seen(nothing, "Copies go after 90 days"));
  assert(!seen(nothing, "restore it first"));
  assert(!seen(nothing, "offline"));
  assert(!seen(nothing, "Repositories off"));
  assert(!seen(nothing, "has changed since"));

  const unreachable = open(waiting({ ...about, findings: { ...findings, now: [] } }));
  assert(seen(unreachable, "1 copy (8 MB) is old enough to delete for good"));

  const both = { ...findings, offline: ["workshop", "shed"] } as const;
  const waitingForTwo = open(waiting({ ...about, findings: both }));
  assert(seen(waitingForTwo, "are offline. Their copies can't go until they reconnect."));
});

test("removing a machine says what FleetFrog forgets, what stays and how to get it back", () => {
  const about = { action: "RemoveMachine", name: "workshop", machine: null } as const;

  const findings: ApprovalFindings = {
    _tag: "RemoveMachine",
    machine: "workshop",
    hostname: "workshop.lan",
    online: false,
    lastSeenAt: null,
    purpose: "server",
    group: "Shed",
    links: ["Weather (https://weather.example)"],
    repoFolders: ["~/code"],
    archiveFolder: null,
    changedSinceAsked: true,
    copies: 3,
    repositories: 1,
  };

  const scene = open(waiting({ ...about, findings }));
  assert(scene.query(title("Remove workshop from FleetFrog?")));

  for (const text of [
    "Its settings and performance history will be deleted for good",
    "This machine has changed since",
    "To use workshop with FleetFrog again, you have to pair it again.",
    "Shed",
    "Weather (https://weather.example)",
    "~/code",
    "Repos stops listing its 3 copies of 1 repo.",
    "Every file on the machine stays, and so do sessions already collected.",
    "workshop.lan",
    "Never",
  ]) {
    assert(seen(scene, text), text);
  }

  assert(scene.query(button("Remove machine")));

  const declined = open(Approval.cases.Declined.make({ ...decided, ...about }));
  assert(seen(declined, "workshop is still in FleetFrog"));
});

test("a sync to T3 Code lists every change, and says what is left when it doesn't finish", () => {
  const about = { action: "SyncToT3Code", name: "“Orchard”", machine: null } as const;
  const birch = MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001");

  const findings: ApprovalFindings = {
    _tag: "SyncToT3Code",
    machines: [{ machineId: birch, label: "Birch" }],
    changes: [{ machineId: birch, keys: ["update", "archive"] }],
    projects: [
      {
        projectId: "aaaaaaaa-0000-4000-8000-0000000000a1",
        name: "Orchard",
        icon: "leaf",
        color: "green",
        machines: [
          {
            machineId: birch,
            changes: [
              {
                _tag: "Update",
                key: "update",
                chosen: true,
                renamedFrom: "orchard-api",
                icon: false,
                folders: [{ path: "/code/orchard-web", repository: "orchard-web" }],
                restores: false,
                holdsOtherRepositories: false,
              },
              {
                _tag: "Archive",
                key: "archive",
                chosen: true,
                title: "old-web",
                folders: ["/code/orchard-web"],
                unfinished: true,
                ownSettings: null,
              },
            ],
          },
        ],
      },
    ],
  };

  const request = waiting({ ...about, findings });
  const scene = open(request);
  assert(scene.query(title("Sync “Orchard” to T3 Code?")));

  for (const text of [
    "What will change",
    "Old projects are archived, not deleted. To bring one back, open Settings › Projects in T3 Code.",
    "Birch",
    "Rename from “orchard-api” and add 1 folder",
    "Archive “old-web”",
    "Unfinished threads stay under this project.",
    "Any custom settings stay with the archived project.",
  ]) {
    assert(seen(scene, text), text);
  }

  assert(scene.query(button("Approve and sync")));
  assert(!scene.query(dangerButton("Approve and sync")));
  assert(!scene.query(Locator.className("truncate")), "a long project name shows in full");

  const answered = { ...approved, ...about, batchId: null };
  const active = show(scene, Approval.cases.Running.make(answered));
  assert(seen(active, "Syncing…"));

  const result = { ...answered, outcome: null, done: 1, kept: 0 };
  assert(seen(show(active, Approval.cases.Finished.make(result)), "Synced to T3 Code"));

  const incomplete = open(
    Approval.cases.Finished.make({
      ...result,
      outcome: { _tag: "Failed", message: "Birch: FleetFrog couldn't confirm 1 change." },
      done: 0,
    }),
  );

  assert(incomplete.query(title("Check the sync")));
  assert(seen(incomplete, "Birch: FleetFrog couldn't confirm 1 change."));

  const declined = open(Approval.cases.Declined.make({ ...decided, ...about }));
  assert(seen(declined, "This request didn't change T3 Code"));
});

test("a refused project deletion tells the owner the project remains", () => {
  const scene = open(
    Approval.cases.Finished.make({
      ...approved,
      action: "DeleteProject",
      machine: null,
      batchId: null,
      done: 0,
      kept: 0,
      outcome: ActionOutcome.cases.Failed.make({ message: "The project is still there." }),
    }),
  );

  scene.get(title("Nothing was deleted"));
  assert(seen(scene, "The project is still there."));
  assert(seen(scene, "Ask Notebook again if you still want this."));
  assert(!seen(scene, "Check the folder"));
});

test("personal deletion requests distinguish what goes from what stays", () => {
  const recordedAt = "2026-05-04T04:00:00.000Z";

  const review = (name: string, findings: ApprovalFindings) =>
    open(waiting({ action: findings._tag, name, findings, reason: null, machine: null }));

  const project = review("Orchard", {
    _tag: "DeleteProject",
    projectId: id,
    openProblems: ["Pressure drops"],
    closedProblems: 2,
    links: ["example.test/pond"],
    references: [],
    items: 3,
  });

  project.get(title("Permanently delete the project “Orchard”?"));
  assert(project.query(dangerButton("Delete project")));
  assert(seen(project, "Pressure drops"));
  assert(seen(project, "example.test/pond"));

  const problem = review("Pressure drops", {
    _tag: "DeleteRecord",
    projectId: id,
    recordId: id,
    project: "Orchard",
    reports: 3,
    mergedTitles: ["Low pressure", "Check the valves"],
    updateTexts: ["Read the pump manual"],
    recordedAt,
  });

  assert(problem.query(dangerButton("Delete problem")));
  assert(seen(problem, "1 update will be lost for good"));
  assert(seen(problem, "Read the pump manual"));
  assert(seen(problem, "Low pressure"));
  assert(seen(problem, "Check the valves"));

  const session = review(id, {
    _tag: "DeleteSession",
    session: SessionId.make(id),
    title: "Check the valves",
    startedAt: recordedAt,
    copies: 1,
    subagents: 2,
    events: 18,
  });

  assert(session.query(dangerButton("Delete session")));
  session.get(title("Permanently delete the session “Check the valves”?"));
  assert(
    seen(
      session,
      "The session, 1 other copy, 2 subagents and their token counts will be lost for good",
    ),
  );

  const comment = review("Drawing", {
    _tag: "DeleteLibraryComment",
    item: id,
    text: "Check the valve",
    version: 2,
  });

  comment.get(title("Permanently delete the comment on “Drawing”?"));
  assert(comment.query(dangerButton("Delete comment")));
  assert(seen(comment, "Check the valve"));
  assert(seen(comment, "On version 2"));
  assert(seen(comment, "The comment will be lost for good"));

  const version = review("Drawing · version 2", {
    _tag: "DeleteLibraryVersion",
    item: id,
    version: 2,
    files: [{ path: "valve.svg", size: 140 }],
    remaining: [1],
  });

  assert(version.query(dangerButton("Delete version")));

  assert(seen(version, "valve.svg"));
  assert(seen(version, "The other versions stay. The item opens at version 1."));
});

const backups = {
  endpoint: "https://s3.example.test",
  bucket: "orchard",
  folder: null,
  region: "us-east-1",
  every: "day",
  hour: 4,
  timeZone: "Australia/Brisbane",
  keep: 7,
  keepDaily: 7,
  keepWeekly: 0,
  keepMonthly: 0,
  keepYearly: 0,
} as const;

type Settings = Extract<ApprovalFindings, { _tag: "ChangeSettings" }>;

const reviewSettings = (
  change: Settings["change"],
  overrides: Partial<Settings> = {},
  name = "Save backup settings",
) =>
  open(
    waiting({
      action: "ChangeSettings",
      name,
      machine: null,
      reason: null,
      findings: {
        _tag: "ChangeSettings",
        changedSinceAsked: false,
        connected: false,
        ignored: 0,
        login: null,
        encrypted: true,
        backups,
        change,
        ...overrides,
      },
    }),
  );

const retentionWarning =
  "Backups can count towards multiple limits. Older backups may be deleted now.";

test("approving a new pairing code for a Windows machine asks for the Windows command", () => {
  const scene = reviewSettings(
    { _tag: "ReconnectMachine", input: { machineId: statsOnly.id, reconnect: true } },
    {},
    "Pair a machine again",
  );

  assert(isOff(scene, "Approve"));
  scene.loaded("fleet", live({ ...fleet, machines: [statsOnly] }));
  assert(!isOff(scene, "Approve"));
  scene.click(button("Approve")).expectExact(
    Decide.make({
      id,
      approve: { revision: "first" },
      createToken: true,
      platform: "windows",
    }),
  );
});

test("an agent exclusion shows every invisible character in the requested path", () => {
  const review = reviewSettings({
    _tag: "ChangeAgent",
    input: {
      machineId: MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001"),
      revision: "current",
      operation: { _tag: "Exclude", path: " /My Work/\u200bnotes\t " },
    },
  });

  assert(seen(review, "\\u{20}/My Work/\\u{200b}notes\\u{9}\\u{20}"));
});

test("showing a folder in the Library says who can read it and lists the folders it turns back on", () => {
  const reviewed = (transferFolders?: ReadonlyArray<string>) =>
    reviewSettings(
      {
        _tag: "ChangeAgent",
        input: {
          machineId: MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001"),
          revision: "current",
          operation: { _tag: "ShowInLibrary", path: "/home/kit/Garden" },
        },
      },
      transferFolders && { transferFolders },
    );

  const { ShowInLibrary, turnsOn, turnsOnSaved } = libraryFolderWarnings;
  const on = reviewed();
  assert(seen(on, "/home/kit/Garden"));
  assert(seen(on, ShowInLibrary));
  assert(!seen(on, turnsOn));
  assert(!seen(on, "Past and future sessions here can be sent to the hub."));
  assert(seen(reviewed([]), `${ShowInLibrary} ${turnsOn}`));
  const saved = reviewed(["/home/kit/Plans"]);
  assert(seen(saved, `${ShowInLibrary} ${turnsOnSaved}`));
  assert(seen(saved, "/home/kit/Plans"));
});

test("turning on showing folders in the Library lists the saved folders", () => {
  const review = reviewSettings(
    {
      _tag: "ChangeAgent",
      input: {
        machineId: MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001"),
        revision: "current",
        operation: { _tag: "Permission", tier: "library-folders", allow: true },
      },
    },
    { transferFolders: ["/home/kit/Plans"] },
  );

  assert(seen(review, "/home/kit/Plans"));
});

test("deleting a user and revoking a grant have distinct red buttons", () => {
  const deletion = reviewSettings(
    Schema.decodeSync(RequestedSetting)({
      _tag: "DeleteUser",
      input: { userId: id, deleteUser: true },
    }),
  );

  assert(deletion.query(dangerButton("Delete user")));
  deletion.click(button("Delete user")).expectExact(approval());
  const revoke = reviewSettings({ _tag: "RevokeClient", input: { clientId: id } });
  assert(revoke.query(dangerButton("Revoke access")));
});

test("adding a user shows a password row only when no password will be set", () => {
  const add = (setPassword: boolean) =>
    reviewSettings(
      Schema.decodeSync(RequestedSetting)({
        _tag: "CreateUser",
        input: { displayName: "Ivy", email: "ivy@example.test", setPassword },
      }),
    );

  const withPassword = add(true);
  assert(!seen(withPassword, "Set now"));
  assert(seen(withPassword, "New password"));
  assert(seen(withPassword, "Confirm new password"));
  assert(seen(add(false), "None"));
});

test("an allowance change shows the exact size being approved", () => {
  const change = Schema.decodeSync(RequestedSetting)({
    _tag: "UpdateUser",
    input: {
      userId: id,
      displayName: "Ivy",
      email: "ivy@example.test",
      storageAllowanceBytes: 2_500_000_001,
    },
  });

  const scene = reviewSettings(change);
  assert(seen(scene, "Library allowance"));
  assert(seen(scene, "Unlimited → 2.500000001 GB"));
});

test("enabling or replacing the provider names the sign-in step", () => {
  const change = Schema.decodeSync(RequestedSetting)({
    _tag: "SetOidcSettings",
    input: {
      issuerUrl: "https://id.example.test",
      providerName: "Garden",
      clientId: "orchard",
      replaceSecret: true,
      requiredGroup: null,
    },
  });

  for (const providerSignIn of ["Enable", "Replace"] as const) {
    assert(reviewSettings(change, { providerSignIn }).query(button("Approve and sign in")));
  }

  assert(reviewSettings(change).query(button("Approve")));
});

test("the approval button is red when older backups or saved credentials could be deleted", () => {
  const red = dangerButton("Save backup settings");
  const run = reviewSettings({ _tag: "BackUpNow", input: { runNow: true } });

  assert(run.query(dangerButton("Back up now")));
  const set = { _tag: "SetBackups", input: { ...backups, replaceKeys: true } } as const;
  assert(reviewSettings(set, { backups: null }).query(red));
  assert(reviewSettings(set, { backups: { ...backups, folder: "previous" } }).query(red));
  assert(reviewSettings(set, { backups: { ...backups, hour: 5 } }).query(red));
  assert(
    reviewSettings({ _tag: "TurnOffBackups", input: { turnOff: true } }).query(
      dangerButton("Turn off backups"),
    ),
  );
  assert(
    !reviewSettings({ _tag: "ShowBackupKey", input: { showKey: true } }).query(
      Locator.className("bg-danger-soft"),
    ),
  );

  for (const keep of [1, 7, 9]) {
    const scene = reviewSettings({
      _tag: "SetBackups",
      input: { ...backups, keep, replaceKeys: false },
    });

    assert.equal(Boolean(scene.query(red)), keep < backups.keep);
  }
});

test("reconnecting a folder shows the retained limits that the hub will use", () => {
  const scene = reviewSettings(
    {
      _tag: "SetBackupFolder",
      input: {
        ...backups,
        identity: "a".repeat(64),
        volume: "98f4f224-b378-47d6-83b0-657bc7be9b36",
      },
    },
    { backups: null, savedPolicy: { ...backups, keep: 30, hour: 9 } },
  );

  assert(seen(scene, "Every day at 09:00 (Australia/Brisbane)"));
  assert(seen(scene, "30 latest · 7 daily"));
});

test("adding a bucket shows reductions to the folder or saved limits", () => {
  const policy = { ...backups, keep: 30, hour: 9 };

  const drive = {
    identity: "a".repeat(64),
    volume: "98f4f224-b378-47d6-83b0-657bc7be9b36",
    type: "nfs",
  };

  for (const previous of [{ mounted: { policy, drive } }, { savedPolicy: policy }]) {
    const scene = reviewSettings(
      { _tag: "SetBackups", input: { ...backups, replaceKeys: true } },
      { backups: null, ...previous },
    );

    assert(seen(scene, "30 latest · 7 daily → 7 latest · 7 daily"));
    assert(
      seen(
        scene,
        "Every day at 09:00 (Australia/Brisbane) → Every day at 04:00 (Australia/Brisbane)",
      ),
    );
    assert(seen(scene, "Older backups outside these limits are deleted."));
  }
});

test("removing daily retention shows how many recent backups still survive", () => {
  for (const keep of [1, 7]) {
    const current = { ...backups, keep };

    const scene = reviewSettings(
      {
        _tag: "SetBackups",
        input: { ...current, keepDaily: 0, replaceKeys: false },
      },
      { backups: current },
    );

    assert(seen(scene, `${keep} latest · 7 daily → ${keep} latest`));
    assert(!seen(scene, retentionWarning));
    assert(seen(scene, "https://s3.example.test/orchard"));
    assert(!seen(scene, "No changes"));

    for (const text of ["Schedule", "Region", "Access keys", "Secret access key"]) {
      assert(!seen(scene, text), text);
    }
  }
});

test("the approval keeps the whole retention policy when only the schedule changes", () => {
  const scene = reviewSettings({
    _tag: "SetBackups",
    input: { ...backups, hour: 6, replaceKeys: false },
  });

  assert(seen(scene, "7 latest · 7 daily"));
  assert(!seen(scene, "No changes"));
});

test("the GitHub disconnect receipt distinguishes the organisation from the token owner", () => {
  const name = "Disconnect GitHub for orchard";

  const scene = reviewSettings(
    Schema.decodeSync(RequestedSetting)({
      _tag: "DisconnectGithub",
      input: { disconnectOwner: "orchard" },
    }),
    { connected: true, login: "alice" },
    name,
  );

  assert(scene.query(dangerButton("Disconnect GitHub")));

  const receipt = show(
    scene,
    Approval.cases.Finished.make({
      ...approved,
      action: "ChangeSettings",
      name,
      machine: null,
      batchId: null,
      outcome: null,
      done: 1,
      kept: 0,
    }),
  ).resolve(focusOutcome, { found: true });

  assert(seen(receipt, "Saved for alice → Removed"));
  assert(receipt.query(title(`Approved "${name}"`)));
});

test("new destinations show both paths and key replacement before approval", () => {
  const scene = reviewSettings(
    {
      _tag: "SetBackups",
      input: { ...backups, bucket: "seedlings", folder: "weekly", replaceKeys: true },
    },
    { changedSinceAsked: true },
  );

  assert(seen(scene, "https://s3.example.test/orchard → https://s3.example.test/seedlings/weekly"));
  assert(seen(scene, "Saved → New"));
  assert(seen(scene, "Secret access key"));
  assert(
    seen(
      scene,
      "This setting has changed since Notebook asked, so what it told you may be out of date.",
    ),
  );
});

test("only a manual run warns that a settings change can cancel it", () => {
  const warning = "Changing settings can cancel this backup.";
  const run = reviewSettings({ _tag: "BackUpNow", input: { runNow: true } });
  assert(seen(run, warning));
  assert(seen(run, "7 latest · 7 daily"));
  assert(!seen(run, retentionWarning));
  const off = reviewSettings({ _tag: "TurnOffBackups", input: { turnOff: true } });
  assert(!seen(off, warning));
  assert(seen(off, "Saved → Removed"));
});

test("moving backups within a bucket can reuse its keys", () => {
  const scene = reviewSettings({
    _tag: "SetBackups",
    input: { ...backups, folder: "weekly", replaceKeys: false },
  });

  assert(seen(scene, "https://s3.example.test/orchard → https://s3.example.test/orchard/weekly"));
  assert(!seen(scene, "No changes"));
  assert(!seen(scene, "Secret access key"));
});

test("a request that is already satisfied reports the actual state", () => {
  const off = reviewSettings(
    { _tag: "TurnOffBackups", input: { turnOff: true } },
    { backups: null },
  );

  const signIn = reviewSettings({ _tag: "DisableSignIn", input: { disable: "tailscale" } });
  assert(!seen(signIn, "On → Off"));
  assert(!seen(signIn, "Everyone except this session will be signed out."));
  assert(!seen(off, "Saved → Removed"));
  const encrypted = reviewSettings({ _tag: "SetBackupEncryption", input: { encrypted: true } });
  assert(!seen(encrypted, "Off → On"));

  const disconnected = reviewSettings({
    _tag: "DisconnectSandboxes",
    input: { disconnectProvider: "boat" },
  });

  assert(!seen(disconnected, "Saved → Removed"));
});

test("a settings request keeps a live status region for changes", () => {
  const scene = reviewSettings({ _tag: "ConnectTailscale", input: { connect: true } });
  assert(scene.query(HtmlLocator.role("status")));
});

test("an access review identifies both clients and includes unchanged access", () => {
  const clientId = crypto.randomUUID();
  const requesterHint = "d51f";

  const access = {
    label: "Reports",
    projects: "all",
    fleetActions: true,
    settingsWrite: false,
  } as const;

  const scene = reviewSettings(
    { _tag: "UpdateClient", input: { clientId, ...access, historyRead: true } },
    {
      requesterHint,
      clientHint: "c12a",
      client: {
        id: clientId,
        ...access,
        access: "edit",
        historyRead: false,
        revision: 2,
        signedIn: null,
      },
    },
    "Change client access",
  );

  for (const text of [
    "Reports",
    "c12a",
    "Read and edit",
    "All, including future projects",
    "Read, save and archive",
    "No → Yes",
    "Prompts, tool results, usage, plan limits, credits and spending",
    "Change settings",
    "Repo and machine actions",
  ]) {
    assert(seen(scene, text), text);
  }

  assert(seen(scene, requesterHint));
});

test("expanding the project list shows the extra Library, fleet and session access", () => {
  const clientId = crypto.randomUUID();
  const access = { label: "Reports", historyRead: true, settingsWrite: false, fleetActions: false };

  const scene = reviewSettings(
    { _tag: "UpdateClient", input: { clientId, ...access, projects: "all" } },
    {
      client: {
        id: clientId,
        ...access,
        access: "read",
        projects: [crypto.randomUUID()],
        revision: 2,
        signedIn: null,
      },
    },
    "Change client access",
  );

  for (const text of [
    "Read selected projects’ items → Read all items",
    "Linked machines and repos → All machines and repos",
    "Selected projects → All projects",
  ]) {
    assert(seen(scene, text), text);
  }
});

test("approval distinguishes the account password from the GitHub username", () => {
  const password = reviewSettings({ _tag: "ChangePassword", input: { change: true } });

  for (const label of ["Current password", "New password", "Confirm new password"]) {
    assert(seen(password, label), label);
  }

  const github = reviewSettings({ _tag: "LinkGithub", input: { link: true } });
  assert(seen(github, "GitHub username"));
  assert(!seen(github, "Create a token on GitHub"));
  assert(!seen(github, "New password"));
});

test("a token approval identifies the requester, reports a refused copy and explains a lost reply", () => {
  const requesterHint = "d51f";

  const change = {
    _tag: "CreateToken",
    input: { label: "Greenhouse", projects: "all", settingsWrite: false, fleetActions: false },
  } as const;

  const about = { action: "ChangeSettings", name: "Create a client token", machine: null } as const;

  const created = Approval.cases.Finished.make({
    ...approved,
    ...about,
    batchId: null,
    outcome: null,
    done: 1,
    kept: 0,
  });

  const request = () => reviewSettings(change, { requesterHint }, about.name);
  const scene = request();
  assert(seen(scene, requesterHint));
  scene
    .click(button("Approve"))
    .resolve(
      Decide,
      ApprovalMessage.Answered({ approval: created, token: Redacted.make("fixture") }),
    )
    .resolve(focusOutcome, { found: true });
  scene
    .click(button("Copy token"))
    .resolve(copyToken, ApprovalMessage.CopiedToken({ success: false }));
  assert(seen(scene, "Couldn’t copy. Show the token and copy it yourself."));
  scene
    .click(button("Copy token"))
    .resolve(copyToken, ApprovalMessage.CopiedToken({ success: true }));
  assert(seen(scene, "Token copied."));
  const interrupted = show(request(), created);
  assert(seen(interrupted, "The token is unavailable here."));
  assert(!interrupted.query(button("Copy token")));
});

test("different project order alone is not an access change", () => {
  const clientId = crypto.randomUUID();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  const access = { label: "Reports", settingsWrite: false, fleetActions: false };

  const scene = reviewSettings(
    { _tag: "UpdateClient", input: { ...access, clientId, projects: [b, a], historyRead: true } },
    {
      client: {
        id: clientId,
        ...access,
        projects: [a, b],
        access: "read",
        historyRead: false,
        revision: 1,
        signedIn: null,
      },
      projectNames: { [a]: "Orchard", [b]: "Garden" },
    },
    "Change client access",
  );

  assert(!seen(scene, "Orchard, Garden → Garden, Orchard"));
  assert(seen(scene, "No → Yes"));
});

test("one approval names each build folder, the estimated space and the permanent loss", () => {
  const about = { action: "ClearRebuildable", name: "build files" } as const;

  const scene = open(
    waiting({
      ...about,
      findings: {
        _tag: "ClearRebuildable",
        machine: "workshop",
        items: [
          { path: "/code/orchard", folders: ["node_modules", "app/dist"], bytes: 8_000_000 },
          { path: "/code/pear", folders: ["target"], bytes: 4_000_000 },
        ],
      },
    }),
  );

  assert(scene.query(title("Permanently delete build files on workshop?")));

  for (const text of [
    "/code/orchard",
    "node_modules",
    "app/dist",
    "/code/pear",
    "target",
    "12 MB",
    "Everything in these folders will be deleted for good",
    "Clear build files",
  ]) {
    assert(seen(scene, text), text);
  }

  const partly = open(
    Approval.cases.Finished.make({
      ...finished(ActionOutcome.cases.MachineOffline.make({})),
      ...about,
      done: 1,
    }),
  );

  assert(partly.query(title("Cleared build files in 1 of 2 copies")));
  assert(!seen(partly, "Trash"));
  assert(!seen(partly, "Some build files may already be gone."));

  for (const [outcome, reason] of [
    [ActionOutcome.cases.Interrupted.make({}), "The agent disconnected"],
    [ActionOutcome.cases.Failed.make({ message: "Permission denied" }), "Permission denied"],
    [ActionOutcome.cases.Cancelled.make({}), "Cancelled"],
  ] as const) {
    const uncertain = open(
      Approval.cases.Finished.make({ ...finished(outcome), ...about, done: 1 }),
    );

    assert(uncertain.query(title("Cleared build files in 1 of 2 copies")));
    assert(seen(uncertain, "Some build files may already be gone."));
    assert(seen(uncertain, reason));
  }
});

test("a session move names the projects clients need and omits empty counts", () => {
  const move = (source: string | null, earlier = false, copies = 0) =>
    reviewSettings(
      { _tag: "MoveSession", input: { session: SessionId.make(id), project: id } },
      {
        moveReview: {
          title: "Water the lawn",
          source,
          from: source ? id : null,
          earlier,
          destination: "Garden",
          copies,
          subagents: 0,
        },
      },
      "Move a session",
    );

  assert(
    seen(
      move("Orchard", false, 1),
      "Clients with session access to Garden can read each copy if they also have access to its previous projects.",
    ),
  );
  const unassigned = move(null);
  assert(
    seen(
      unassigned,
      "Clients with session access to Garden will be able to read this conversation.",
    ),
  );

  for (const hidden of ["Other copies", "Subagents", "Session ID", "Project ID"]) {
    assert(!seen(unassigned, hidden));
  }

  assert(
    seen(
      move("Orchard"),
      "Only clients with session access to both Orchard and Garden will be able to read this conversation.",
    ),
  );
  assert(
    seen(
      move("Orchard", true),
      "Only clients with session access to Garden and all previous projects will be able to read this conversation.",
    ),
  );
});

test("a clean-up result separates deleted, unconfirmed and untouched items", () => {
  const problem = "Docker didn't reply. Check what was deleted before trying again.";

  const partial = Approval.cases.Finished.make({
    ...approved,
    action: "CleanContainers",
    batchId: null,
    done: 1,
    kept: 1,
    outcome: { _tag: "Failed", message: problem },
    cleanup: {
      kind: "containers",
      deleted: ["web"],
      unknown: ["worker"],
      notDeleted: ["cache"],
      problem,
    },
  });

  const scene = open(partial);
  assert(scene.query(title("Deletion unconfirmed")));

  for (const label of [
    problem,
    "Containers on workshop",
    "Deleted",
    "web",
    "Unconfirmed",
    "worker",
    "Not deleted",
    "cache",
  ]) {
    assert(seen(scene, label), label);
  }
});

test("image clean-up approvals distinguish local builds and unverified images", () => {
  const item = { kind: "images" as const, name: "web:1", size: 123, createdAt: null };

  const scene = open(
    waiting({
      action: "CleanContainers",
      findings: {
        _tag: "CleanContainers",
        items: [
          { ...item, id: "sha256:abc", detail: "abc", origin: "built" },
          { ...item, id: "sha256:def", detail: "def" },
        ],
      },
    }),
  );

  assert(seen(scene, "Image abc · Built here"));
  assert(seen(scene, "Image def · Origin unknown"));
});

test("pruning keeps the pnpm store and reports the measured sizes", () => {
  const subject = { action: "CleanPackageCache", name: "pnpm store" } as const;

  const cache = {
    tool: "pnpm",
    path: "/store/v11",
    version: "12.30.1",
    otherPaths: ["/cache/pnpm", "/store/package-manager-store"],
    bytes: 8_000_000_000,
    stamp: "a".repeat(64),
  } as const;

  const scene = open(waiting({ ...subject, findings: { _tag: "CleanPackageCache", cache } }));
  assert(scene.query(title("Clean up the pnpm store on workshop?")));
  const folders = HtmlLocator.role("listitem").pipe(Locator.inside(HtmlLocator.role("list")));
  assert.equal(scene.all(folders).length, 3);

  for (const path of [cache.path, ...cache.otherPaths]) {
    assert(scene.query(Locator.text(path).pipe(Locator.inside(folders))));
  }

  assert(seen(scene, "8 GB"));
  assert(seen(scene, "Approve and clean up"));

  const done = Approval.cases.Finished.make({
    ...approved,
    ...subject,
    batchId: null,
    done: 1,
    kept: 0,
    outcome: null,
    cache: { beforeBytes: cache.bytes, result: { _tag: "Cleaned", nowBytes: 0 } },
  });

  for (const cleaned of [open(done), show(scene, done)]) {
    assert(cleaned.query(title("Cleaned up the pnpm store on workshop")));
    assert(seen(cleaned, "Before 8 GB · Now 0 bytes"));
    assert(!seen(cleaned, "Permanently deleted"));
  }

  const message = "Finish installs and builds on this machine, then scan again.";

  const skipped = open(
    Approval.cases.Finished.make({
      ...done,
      done: 0,
      kept: 1,
      outcome: { _tag: "Failed", message },
      cache: {
        beforeBytes: cache.bytes,
        result: { _tag: "Skipped", nowBytes: cache.bytes, message },
      },
    }),
  );

  assert(skipped.query(title("Skipped the pnpm store on workshop")));
  assert(seen(skipped, "Before 8 GB · Now 8 GB"));
  assert(seen(skipped, message));

  const partial = "Cleanup may have removed some files. Scan again to check the cache.";
  const outcome = { _tag: "Failed", message: partial } as const;

  const failure = {
    ...approved,
    ...subject,
    batchId: null,
    done: 0,
    kept: 1,
    outcome,
  };

  const failed = open(
    Approval.cases.Finished.make({
      ...failure,
      cache: { beforeBytes: cache.bytes, result: outcome },
    }),
  );

  assert(failed.query(title("Check the pnpm store on workshop")));
  assert(seen(failed, partial));

  const unknown = open(Approval.cases.Finished.make(failure));
  assert(unknown.query(title("Check the pnpm store on workshop")));
  assert(
    seen(unknown, "FleetFrog couldn't confirm the cleanup. Check the cache before trying again."),
  );

  for (const unconfirmed of [failed, unknown]) {
    assert(!seen(unconfirmed, "This request left the cache alone"));
    assert(!seen(unconfirmed, "Nothing was removed"));
  }
});

type PublishFindings = Extract<ApprovalFindings, { _tag: "PublishSkills" }>;
type PublishChange = PublishFindings["changes"][number];

const drafted = (
  name: PublishChange["name"],
  before: PublishChange["before"],
  after: PublishChange["after"],
  editedBy: string | null = null,
): PublishChange => ({ name, before, after, editedAt: at, editedBy });

const withBody = (body: string) =>
  skillItem("mulch", [skillFile("SKILL.md", skillText("mulch", body))]);

const mulchEdited = drafted(
  "mulch",
  withBody("Spread it thinly."),
  withBody("Spread it thickly."),
  "Notebook",
);

const graftAdded = drafted("graft", null, skillItem("graft"));
const pruneRemoved = drafted("prune", skillItem("prune"), null, "Workshop");

const publishing = (
  changes: readonly PublishChange[] = [mulchEdited, graftAdded, pruneRemoved],
  change: Partial<typeof Approval.cases.Waiting.Type> = {},
) =>
  waiting({
    action: "PublishSkills",
    name: `${changes.length} changes`,
    machine: null,
    findings: { _tag: "PublishSkills", after: 1, changes },
    ...change,
  });

const published = Approval.cases.Finished.make({
  ...approved,
  action: "PublishSkills",
  name: "3 changes",
  machine: null,
  batchId: null,
  outcome: null,
  done: 1,
  kept: 0,
});

const skillCard = (name: string) => HtmlLocator.role("region", { name });
const include = (name: string) => HtmlLocator.role("checkbox", { name: `Include ${name}` });
const cardText = (scene: Scene, name: string) => Locator.textOf(scene.get(skillCard(name)));

test("a skills request shows a card for each change, and who edited it", () => {
  const scene = open(publishing());
  assert(scene.query(title("Publish 3 changes?")));
  assert.match(cardText(scene, "mulch"), /Edited.*1 file.*Edited by Notebook/u);
  assert.match(cardText(scene, "graft"), /New.*1 file/u);
  assert.notContains(cardText(scene, "graft"), "Edited by");
  assert.match(cardText(scene, "prune"), /Removed.*1 file.*Removed by Workshop/u);
  assert(seen(scene, "3 of 3 changes included. The whole set becomes version 2."));
  assert(seen(scene, "Machines that allow skills install it when connected."));
  assert(!scene.query(dangerButton("Approve and publish 3 changes")));
  scene.click(button("Approve and publish 3 changes")).expectExact(approval());
});

test("changes left out of a skills request stay in the draft", () => {
  const scene = open(publishing()).click(include("graft")).click(include("prune"));
  assert(scene.query(title("Publish mulch?")));
  assert(seen(scene, "1 of 3 changes included. The whole set becomes version 2."));
  assert(seen(scene, "graft and prune stay in the draft."));

  scene
    .click(include("prune"))
    .click(button("Approve and publish 2 changes"))
    .expectExact(Decide.make({ id, approve: { revision: "first", leaveOut: ["graft"] } }))
    .keepPending(Decide);

  scene.expect(include("mulch")).toBeDisabled();
});

test("a skills request needs at least one change to approve", () => {
  const scene = open(publishing([mulchEdited], { name: "mulch" })).click(include("mulch"));
  assert(seen(scene, "0 of 1 change included. Include at least one to publish."));
  assert(isOff(scene, "Approve and publish"));
  assert(!isOff(scene, "Decline"));
  scene.click(button("Approve and publish")).expectIgnored();
  scene.click(include("mulch")).click(button("Approve and publish 1 change"));
  scene.expectExact(approval());
});

test("a draft that changes needs another look, and forgets choices it no longer has", () => {
  const scene = show(
    open(publishing()).click(include("graft")).click(include("prune")),
    publishing([mulchEdited, pruneRemoved], { revision: "second" }),
  );

  assert(seen(scene, "This request just changed."));
  assert(scene.query(skillCard("graft")));
  assert(isOff(scene, "Approve and publish 1 change"));
  scene.expect(include("mulch")).toBeDisabled();

  scene.click(button("Show what changed")).resolve(focusLoss, { found: true });
  assert.equal(scene.query(skillCard("graft")), undefined);
  scene.expect(include("prune")).toBeChecked(false);
  scene
    .click(button("Approve and publish 1 change"))
    .expectExact(Decide.make({ id, approve: { revision: "second", leaveOut: ["prune"] } }));
});

test("a published request doesn't say which changes went out, because another tab may have decided", () => {
  const scene = open(publishing())
    .click(include("graft"))
    .click(button("Approve and publish 2 changes"))
    .resolve(Decide, ApprovalMessage.Answered({ approval: published }))
    .resolve(focusPage, { found: true });

  assert(scene.query(title("Published your skill changes")));
  assert(seen(scene, "Versions shows what was published."));
  assert.equal(scene.query(skillCard("mulch")), undefined);
  assert.equal(scene.query(include("mulch")), undefined);
});

test("a skills request approved in another tab doesn't claim every change was published", () => {
  const scene = show(open(publishing()), published).resolve(focusPage, { found: true });
  assert(scene.query(title("Published your skill changes")));
  assert(seen(scene, "Versions shows what was published."));
  assert.equal(scene.query(skillCard("mulch")), undefined);
  assert(open({ ...published, name: "mulch" }).query(title("Published mulch")));
});
