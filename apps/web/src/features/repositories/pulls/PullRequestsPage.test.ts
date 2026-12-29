import { Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { admin } from "#/rpc/testDashboard.ts";

import { PullRequestsPage } from "./PullRequestsPage.ts";

test("entering a username on a later page starts at the first personal result", () => {
  const route = AppRoute.PullRequests({ search: { page: 1, all: true, q: "pump" } });

  const result = (identified: boolean) => ({
    _tag: "Ready" as const,
    value: {
      rows: [],
      total: 52,
      personal: identified ? 1 : 0,
      identified,
      latestReadAt: null,
      connected: true,
      limited: false,
      unavailable: 0,
      partial: 0,
      stale: 0,
      failed: false,
    },
  });

  const page = () => Story.start(PullRequestsPage, { route, owner: admin.id });
  assert.deepEqual(page().loaded("work", result(true)).pending, []);

  const prompt = () =>
    page()
      .keepPending("hub")
      .keepPending("session")
      .keepPending("preferences")
      .keepPending("projects")
      .keepPending("layout")
      .loaded("work", result(false));

  assert.deepEqual(prompt().loaded("work", result(true)).pending, []);

  const linked = prompt().send({ _tag: "Linking", pending: true }).loaded("work", result(true));

  assert.deepEqual(linked.pending[0]?.command.args, {
    route,
    patch: { page: undefined, all: undefined },
    history: "replace",
    scroll: false,
  });
});
