import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import {
  deleteGroup,
  dropRepository,
  editGroup,
  moveToGroup,
  placeGroup,
} from "./layoutChanges.ts";
import { applyGroups } from "./repositoryGroups.ts";
import {
  arrangeRepositories,
  sectionTitle,
  sortRepositories,
  visibleRows,
} from "./repositoryLayout.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

const none = { items: [], total: 0 };
const studio = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01");
const work = RepositoryGroupId.make("0b8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");
const tools = RepositoryGroupId.make("1c8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");

function repository(
  label: string,
  options: {
    readonly identity?: RepositoryIdentity;
    readonly committedAt?: string;
    readonly git?: Partial<GitStatus>;
  } = {},
) {
  const identity = options.identity ?? {
    _tag: "Remote",
    host: "github.com",
    path: `acme/${label}`,
  };

  const at = DateTime.makeUnsafe(options.committedAt ?? "2026-01-01T00:00:00Z");

  return {
    key: repositoryKey(identity),
    identity,
    name: label,
    label,
    checkouts: [
      {
        machineId: studio,
        checkout: {
          path: `/p/${label}`,
          identity,
          originUrl: null,
          directoryName: label,
          placement: { _tag: "Repositories" },
          worktree: { _tag: "Main" },
          status: {
            _tag: "Read",
            git: {
              head: {
                _tag: "Branch",
                name: "main",
                upstream: { name: "origin/main", ahead: 0, behind: 0, gone: false },
              },
              operation: null,
              lastCommit: { sha: "a", subject: "", committedAt: at },
              changed: none,
              untracked: none,
              stashes: none,
              branches: none,
              defaultBranch: null,
              deletedBranches: none,
              droppedStashes: none,
              worktrees: [],
              lastFetchedAt: null,
              ...options.git,
            },
          },
          github: null,
          scannedAt: at,
        },
      },
    ],
  } satisfies Repository;
}

const shop = repository("shop");
const api = repository("api");

const blog = repository("blog", {
  identity: { _tag: "Remote", host: "github.com", path: "me/blog" },
});

const scratch = repository("scratch", { identity: { _tag: "RootCommit", sha: "abc" } });
const everything = [api, blog, scratch, shop];

function arrange(
  layout: Partial<RepositoryLayout>,
  options: { readonly query?: string; readonly filtering?: boolean } = {},
) {
  const query = options.query ?? "";

  return arrangeRepositories({
    repositories: everything,
    layout: { ...defaultRepositoryLayout, ...layout },
    matches: ({ label }) => label.includes(query),
    filtering: query !== "" || options.filtering === true,
    searching: query !== "",
  });
}

function titles(arrangement: ReturnType<typeof arrange>) {
  return arrangement.sections.map(({ section, repositories }) => [
    sectionTitle(section),
    repositories.map(({ label }) => label),
  ]);
}

describe("arrangeRepositories", () => {
  test("lists every repository without headings when nothing is pinned or grouped", () => {
    const arrangement = arrange({});

    assert.equal(arrangement.headed, false);
    assert.deepEqual(titles(arrangement), [
      ["Other repositories", ["api", "blog", "scratch", "shop"]],
    ]);
  });

  test("puts pinned repositories first and shows each repository in only one section", () => {
    const arrangement = arrange({
      pinned: [shop.key],
      groups: [
        { id: work, name: "Work", repositories: [shop.key, api.key] },
        { id: tools, name: "Tools", repositories: [api.key, blog.key] },
      ],
    });

    assert.equal(arrangement.headed, true);
    assert.deepEqual(titles(arrangement), [
      ["Pinned", ["shop"]],
      ["Work", ["api"]],
      ["Tools", ["blog"]],
      ["Ungrouped", ["scratch"]],
    ]);
  });

  test("groups the rest by owner, with repositories that have no remote last", () => {
    assert.deepEqual(titles(arrange({ groupByOwner: true })), [
      ["acme", ["api", "shop"]],
      ["me", ["blog"]],
      ["No remote", ["scratch"]],
    ]);
  });

  test("keeps an empty group visible until a search or filter hides it", () => {
    const empty = { groups: [{ id: work, name: "Work", repositories: [] }] };

    assert.deepEqual(titles(arrange(empty))[0], ["Work", []]);
    assert.deepEqual(titles(arrange(empty, { filtering: true })), [
      ["Ungrouped", ["api", "blog", "scratch", "shop"]],
    ]);
  });

  test("keeps the only section open once nothing is pinned or grouped", () => {
    const arrangement = arrange({ collapsed: ["rest"] });

    assert.equal(arrangement.headed, false);
    assert.equal(visibleRows(arrangement).length, everything.length);
  });

  test("opens collapsed sections while searching so every match shows", () => {
    const layout = {
      groups: [{ id: work, name: "Work", repositories: [shop.key] }],
      collapsed: [`group:${work}`],
    };

    assert.deepEqual(
      visibleRows(arrange(layout)).map(({ label }) => label),
      ["api", "blog", "scratch"],
    );
    assert.deepEqual(
      visibleRows(arrange(layout, { query: "sh" })).map(({ label }) => label),
      ["shop"],
    );
  });
});

describe("sortRepositories", () => {
  test("puts the newest commit on any branch first", () => {
    const old = repository("old", { committedAt: "2026-01-01T00:00:00Z" });

    const branchMoved = repository("branch-moved", {
      committedAt: "2026-01-01T00:00:00Z",
      git: {
        branches: {
          items: [
            {
              name: "feature",
              upstream: null,
              tip: {
                sha: "b",
                subject: "",
                committedAt: DateTime.makeUnsafe("2026-03-01T00:00:00Z"),
                merged: false,
                pushed: false,
                localCommits: 1,
              },
            },
          ],
          total: 1,
        },
      },
    });

    const recent = repository("recent", { committedAt: "2026-02-01T00:00:00Z" });

    assert.deepEqual(
      sortRepositories([old, recent, branchMoved], "updated").map(({ label }) => label),
      ["branch-moved", "recent", "old"],
    );
  });

  test("puts problems, then changes, then out-of-sync repositories before clean ones", () => {
    const clean = repository("clean");
    const copy = repository("unavailable");

    const unavailable = {
      ...copy,
      checkouts: copy.checkouts.map((entry) => ({
        ...entry,
        checkout: { ...entry.checkout, unavailable: true as const },
      })),
    };

    const changed = repository("changed", { git: { changed: { items: [], total: 2 } } });

    const behind = repository("behind", {
      git: {
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 3, gone: false },
        },
      },
    });

    const gone = repository("gone", {
      git: {
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 0, gone: true },
        },
      },
    });

    assert.deepEqual(
      sortRepositories([clean, behind, changed, gone, unavailable], "attention").map(
        ({ label }) => label,
      ),
      ["gone", "unavailable", "changed", "behind", "clean"],
    );
  });
});

describe("dropRepository", () => {
  const layout: RepositoryLayout = {
    ...defaultRepositoryLayout,
    pinned: [shop.key],
    groups: [{ id: work, name: "Work", repositories: [shop.key] }],
  };

  const sectionsOf = (current: RepositoryLayout, dragging: Repository | null = null) =>
    arrangeRepositories({
      repositories: everything,
      layout: current,
      matches: () => true,
      filtering: false,
      searching: false,
      dragging,
    }).sections;

  const target = (current: RepositoryLayout, id: string) => {
    const found = sectionsOf(current).find((section) => section.id === id);

    if (found === undefined) {
      throw new Error(`No ${id} section`);
    }

    return found;
  };

  test("pins, moves into a group, or returns a repository to its own section", () => {
    assert.deepEqual(dropRepository(layout, api, target(layout, "pinned"))?.pinned, [
      shop.key,
      api.key,
    ]);

    const moved = dropRepository(layout, api, target(layout, `group:${work}`));

    assert.deepEqual(moved?.groups[0]?.repositories, [shop.key, api.key]);

    const returned = dropRepository(layout, shop, target(layout, "rest"));

    assert.deepEqual(returned?.pinned, []);
    assert.deepEqual(returned?.groups[0]?.repositories, []);
  });

  test("ignores a drop on the section the repository is already in", () => {
    assert.equal(dropRepository(layout, shop, target(layout, "pinned")), null);
    assert.equal(dropRepository(layout, api, target(layout, "rest")), null);
  });

  test("only returns a repository to its own owner's section", () => {
    const byOwner = { ...defaultRepositoryLayout, groupByOwner: true, pinned: [api.key] };

    assert.equal(dropRepository(byOwner, api, target(byOwner, "owner:github.com/me")), null);
    assert.deepEqual(
      dropRepository(byOwner, api, target(byOwner, "owner:github.com/acme"))?.pinned,
      [],
    );
  });

  test("leaves the repository where it was if the group was deleted before the drop saved", () => {
    const workSection = target(layout, `group:${work}`);

    assert.equal(dropRepository(deleteGroup(layout, work), shop, workSection), null);
  });

  test("lists the groups a filter hides after the rest while a repository is dragged", () => {
    const grouped: RepositoryLayout = {
      ...defaultRepositoryLayout,
      groups: [
        { id: tools, name: "Tools", repositories: [blog.key] },
        { id: work, name: "Work", repositories: [api.key] },
      ],
    };

    const filtered = (dragging: Repository | null) =>
      arrangeRepositories({
        repositories: everything,
        layout: grouped,
        matches: ({ key }) => key === api.key,
        filtering: true,
        searching: true,
        dragging,
      }).sections.map(({ id, collapsed }) => ({ id, collapsed }));

    const shown = { id: `group:${work}`, collapsed: false };
    assert.deepEqual(filtered(null), [shown]);
    assert.deepEqual(filtered(api), [
      shown,
      { id: "rest", collapsed: false },
      { id: `group:${tools}`, collapsed: true },
    ]);
  });

  test("shows the repository's own section while it is dragged, even when that is empty", () => {
    const grouped: RepositoryLayout = {
      ...defaultRepositoryLayout,
      groups: [{ id: work, name: "Work", repositories: everything.map(({ key }) => key) }],
    };

    assert.deepEqual(
      sectionsOf(grouped).map(({ id }) => id),
      [`group:${work}`],
    );
    assert.deepEqual(
      sectionsOf(grouped, api).map(({ id }) => id),
      [`group:${work}`, "rest"],
    );

    const byOwner = { ...grouped, groupByOwner: true };

    assert.deepEqual(
      sectionsOf(byOwner, blog).map(({ id }) => id),
      [`group:${work}`, "owner:github.com/me"],
    );
  });
});

describe("layout changes", () => {
  const groups = [
    { id: work, name: "Work", repositories: [] },
    { id: tools, name: "Tools", repositories: [] },
  ];

  test("places a group beside another the same way however often it is applied", () => {
    const layout = { ...defaultRepositoryLayout, groups };
    const once = placeGroup(layout, work, { side: "After", targetId: tools });

    assert.deepEqual(
      once.groups.map(({ name }) => name),
      ["Tools", "Work"],
    );
    assert.deepEqual(placeGroup(once, work, { side: "After", targetId: tools }), once);
  });

  test("applies a group edit as additions and removals over changes made elsewhere", () => {
    const layout = {
      ...defaultRepositoryLayout,
      groups: [{ id: work, name: "Work", repositories: [shop.key, api.key] }],
    };

    const edited = editGroup(layout, {
      id: work,
      name: "Day job",
      members: [shop.key, blog.key],
      added: [blog.key],
      removed: [],
    });

    assert.deepEqual(edited.groups, [
      { id: work, name: "Day job", repositories: [shop.key, api.key, blog.key] },
    ]);
  });

  test("retrying a partial correction keeps the rename and restores the removed repository", () => {
    const expected = [{ id: work, name: "Work", repositories: [shop.key] }];
    const removed = [{ id: work, name: "Client", repositories: [] }];
    const restored = [{ id: work, name: "Client", repositories: [shop.key] }];
    const saved = { ...defaultRepositoryLayout, groups: removed };

    for (const unconfirmed of [
      [removed, restored],
      [restored, removed],
    ]) {
      assert.deepEqual(applyGroups(saved, { expected, unconfirmed, next: restored }), {
        ...saved,
        groups: restored,
      });
    }
  });

  test("reversing an unconfirmed deletion or reorder restores the original groups", () => {
    const expected = [
      { id: work, name: "Work", repositories: [shop.key] },
      { id: tools, name: "Tools", repositories: [] },
    ];

    for (const unconfirmed of [expected.toReversed(), expected.slice(1)]) {
      const saved = { ...defaultRepositoryLayout, groups: unconfirmed };
      assert.deepEqual(
        applyGroups(saved, { expected, unconfirmed: [unconfirmed], next: expected }),
        { ...saved, groups: expected },
      );
    }
  });

  test("correcting an uncertain move leaves a later move to a third group intact", () => {
    const expected = [
      { id: work, name: "Work", repositories: [shop.key] },
      { id: tools, name: "Tools", repositories: [] },
    ];

    const unconfirmed = [
      { id: work, name: "Work", repositories: [] },
      { id: tools, name: "Tools", repositories: [shop.key] },
    ];

    const current = {
      ...defaultRepositoryLayout,
      groups: [
        ...groups,
        {
          id: RepositoryGroupId.make("9c8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10"),
          name: "Client",
          repositories: [shop.key],
        },
      ],
    };

    assert.deepEqual(
      applyGroups(current, { expected, unconfirmed: [unconfirmed], next: expected }),
      current,
    );
  });

  test("adding a group keeps the order another tab saved", () => {
    const added = {
      id: RepositoryGroupId.make("9c8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10"),
      name: "Client",
      repositories: [],
    };

    const current = { ...defaultRepositoryLayout, groups: groups.toReversed() };
    assert.deepEqual(applyGroups(current, { expected: groups, next: [...groups, added] }), {
      ...current,
      groups: [...current.groups, added],
    });
  });

  test("applying group changes keeps concurrent edits, pins and unrelated collapsed sections", () => {
    const expected = [
      { id: work, name: "Work", repositories: [shop.key] },
      { id: tools, name: "Tools", repositories: [] },
    ];

    const current = {
      ...defaultRepositoryLayout,
      collapsed: ["rest", "group:" + tools],
      pinned: [shop.key],
      groups: [
        { id: work, name: "Work", repositories: [shop.key, api.key] },
        { id: tools, name: "Tools", repositories: [] },
      ],
    };

    const next = [{ id: work, name: "Team", repositories: [shop.key, blog.key] }];
    assert.deepEqual(applyGroups(current, { expected, next }), {
      ...current,
      collapsed: ["rest"],
      groups: [{ id: work, name: "Team", repositories: [shop.key, api.key, blog.key] }],
    });
  });

  test("ignores a move into a group that no longer exists", () => {
    const layout = { ...defaultRepositoryLayout, groups };

    assert.deepEqual(
      moveToGroup(
        moveToGroup(layout, shop.key, work),
        shop.key,
        RepositoryGroupId.make("9c8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10"),
      ),
      moveToGroup(layout, shop.key, work),
    );
  });
});
