import { DateTime, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowUpRight, BookOpen, Bug, Globe, Megaphone } from "lucide";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { externalLink, guideLink, guideUrl, releaseNotes, repositoryUrl } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { integrationIcons } from "#/ui/integrationIcons.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
import { Role } from "@fleetfrog/protocol/domain/user";

import { PondBanner } from "./PondBanner.ts";
import { ReadInstallation } from "./readInstallation.ts";

const Message = UiSchema.TaggedEnum({ PressedFrog: {}, LandedFrog: {} });

const landFrog = Command.make("AboutPage/landFrog", {}, () =>
  Effect.as(Effect.sleep("1100 millis"), Message.LandedFrog()),
);

const links = (version: string) => [
  { text: "Release notes", href: releaseNotes(version), icon: Megaphone },
  { text: "Guide", href: guideUrl("README.md"), icon: BookOpen },
  { text: "Report a problem", href: `${repositoryUrl}/issues`, icon: Bug },
  { text: "GitHub", href: repositoryUrl, icon: integrationIcons.github },
  { text: "fleetfrog.dev", href: "https://fleetfrog.dev", icon: Globe },
];

function newerRelease<M>(h: Html.H<M>, version: string) {
  return h.div
    .class("flex flex-wrap items-center gap-x-4 gap-y-1 text-sm")
    .children(
      h.p.class("font-medium").children(`FleetFrog ${version} is available`),
      externalLink(h, "What's new", releaseNotes(version)),
      guideLink(h, "How to update", "install.md#update"),
    );
}

export const AboutPage = Html.component({
  name: "AboutPage",
  props: Schema.Struct({ access: Schema.Union([Role, Schema.Literal("Open")]) }),
  model: Schema.Struct({ hops: Schema.Finite, hopping: Schema.Boolean }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    installation: {
      query: ReadInstallation,
      args: ({ props }) => (props.access === "user" ? undefined : {}),
    },
  },
})
  .make({
    init: () => ({ hops: 0, hopping: false }),
    update: {
      PressedFrog: ($) =>
        $.model.hopping
          ? $.model
          : $.evolve({ hops: $.model.hops + 1, hopping: true }).run(landFrog.make({})),
      LandedFrog: ($) => $.evolve({ hopping: false }),
    },
    view: (h, { hops }) => {
      const fleet = currentFleet(h.queries.fleet);

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "settings", "Hub");
      }

      const { access } = h.props;
      const { hubVersion, hubCommit, newerVersion, machines } = fleet;
      const installation = loadedValue(h.queries.installation);
      const failed = installation === null && AsyncResult.isFailure(h.queries.installation);

      const facts = [
        { name: "Machines", value: String(machines.length) },
        ...(access === "user" || failed
          ? []
          : [
              ...(access === "admin"
                ? [{ name: "People", value: installation && String(installation.people) }]
                : []),
              {
                name: "First installed",
                value: installation && dateOnly.format(DateTime.toDate(installation.installedAt)),
              },
              { name: "PostgreSQL", value: installation?.postgresVersion },
              {
                name: "Database size",
                value: installation && formatBytes(installation.databaseBytes),
              },
            ]),
      ];

      return h.div.children(
        PondBanner(h, {
          version: `Version ${buildName(hubVersion, hubCommit)}`,
          hops,
          onPressFrog: Message.PressedFrog(),
          update: access === "user" || newerVersion === null ? null : newerRelease(h, newerVersion),
        }),
        h.div.class("@container max-w-6xl").children(
          h.div
            .class(
              "grid grid-cols-1 gap-x-16 gap-y-8 px-4 py-8 @min-[36rem]:px-16 @min-[36rem]:py-10 @min-[52rem]:grid-cols-[3fr_2fr]",
            )
            .children(
              h.div.children(
                h.dl.class("divide-y divide-line").children(
                  facts.map(({ name, value }) =>
                    h.div
                      .key(name)
                      .class("flex min-h-12 items-center justify-between gap-6 py-2")
                      .children(
                        h.dt.class("text-ink-muted").children(name),
                        h.dd
                          .class("text-end font-medium tabular-nums")
                          .children(value ?? "Loading…"),
                      ),
                  ),
                ),
                failed &&
                  h.p
                    .attr("role", "alert")
                    .class("border-t border-line py-3 text-sm text-ink-muted")
                    .children("Couldn’t load the rest. FleetFrog tries again every minute."),
              ),
              h.ul.class("divide-y divide-line").children(
                links(hubVersion).map(({ text, href, icon }) =>
                  h.li.key(text).children(
                    h.a
                      .attrs({ href, target: "_blank", rel: "noreferrer" })
                      .class(
                        "flex min-h-12 items-center gap-3 py-2 font-medium wrap-anywhere hover:text-accent-text",
                      )
                      .children(
                        Icon(h, icon, "size-4.5 text-ink-muted"),
                        text,
                        Icon(h, ArrowUpRight, "ms-auto text-ink-muted"),
                        h.span.class("sr-only").children(" (opens in a new tab)"),
                      ),
                  ),
                ),
              ),
            ),
        ),
      );
    },
  })
  .pipe(Component.provide(ReadInstallation.layer));
