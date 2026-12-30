import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { defaultPullRequestsView, PullRequestsView } from "@fleetfrog/protocol/domain/preferences";

import { shownColumns } from "../../overview/columnOrder.ts";
import { columns } from "./pullRequestRows.ts";

test("new and saved pull request views show reviewers after status and hide comments", () => {
  const saved = Schema.decodeSync(PullRequestsView)({
    compact: true,
    groupByRepo: true,
    columnOrder: ["author", "status", "checks", "branch", "changes", "local", "opened", "updated"],
    hiddenColumns: ["branch", "local"],
  });

  for (const view of [defaultPullRequestsView, saved]) {
    assert.match(view, {
      compact: true,
      groupByRepo: true,
      sort: { by: "updated", descending: true },
    });
    assert.deepEqual(
      shownColumns(columns, view).map(({ column }) => column),
      ["author", "status", "reviewers", "checks", "changes", "opened", "updated"],
    );
  }
});
