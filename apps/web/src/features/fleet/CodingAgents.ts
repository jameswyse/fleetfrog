import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { FactTable } from "./FactTable.ts";
import { ReadSessionVersions } from "./readSessionVersions.ts";
import { comparedToolNames, toolVersions } from "./versionGroups.ts";

export const CodingAgents = Html.component({
  name: "CodingAgents",
  props: Schema.Struct({
    owner: Schema.NullOr(Schema.String),
    machine: Machine,
    comparable: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    versions: {
      query: ReadSessionVersions,
      args: ({ props: { owner, machine } }) =>
        owner === null ? undefined : { owner, machine: machine.id },
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { owner, machine, comparable } = h.props;
      const result = h.queries.versions;
      const loading = owner !== null && AsyncResult.isInitial(result);
      const versions = toolVersions(machine, loadedValue(result) ?? []);
      const [first] = versions;

      if (loading || first === undefined) {
        return h.text("");
      }

      return FactTable(
        h,
        "Coding agents",
        versions.map(({ tool, version, seenAt }) => [
          comparedToolNames[tool],
          h.span
            .class("wrap-anywhere tabular-nums")
            .children(
              version,
              seenAt !== null &&
                h.span
                  .class("text-ink-muted")
                  .children(
                    " in a session ",
                    RelativeTime(h, { key: tool, props: { at: seenAt } }),
                  ),
            ),
        ]),
        comparable &&
          forwardLink(
            h,
            AppRoute.Versions.href({ search: { tool: first.tool } }),
            "Compare versions",
          ),
      );
    },
  })
  .pipe(Component.provide(ReadSessionVersions.layer));
