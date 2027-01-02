import { Redacted } from "effect";

import { Button } from "#/ui/Button.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";

import { projectTitleById } from "../../projects/projectLabels.ts";

import type { Html } from "effect/ui/html";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { ClientTask } from "./ClientEditor.ts";

const listFormat = new Intl.ListFormat();
const mostNamed = 3;

function describeProjects(projects: ClientGrant["projects"], data: ProjectSnapshot | null) {
  if (projects === "all") {
    return "all projects";
  }

  if (data === null || projects.length > mostNamed) {
    return plural(projects.length, "project");
  }

  return listFormat.format(projects.map((id) => projectTitleById(data, id)));
}

export function clientList<M>(
  h: Html.H<M>,
  {
    grants,
    data,
    lastResult,
    onOpen,
  }: {
    readonly grants: ReadonlyArray<ClientGrant>;
    readonly data: ProjectSnapshot | null;
    readonly lastResult: string;
    readonly onOpen: (task: Redacted.Redacted<ClientTask>) => M;
  },
) {
  return SettingsSection(h, {
    hideTitle: true,
    title: plural(grants.length, "client"),
    children: [
      h.ul.children(
        grants.map((grant) => {
          const { id, access, projects, historyRead, signedIn, lastUsedAt } = grant;
          const label = grant.label ?? "Unnamed client";
          const sharesName = grants.some((other) => other.id !== id && other.label === grant.label);
          const showsId = sharesName || lastResult.includes(id);
          const actionFor = h.span.class("sr-only").children(` access for ${label} · ${id}`);

          return h.li
            .key(id)
            .class(
              "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 max-xs:px-3",
            )
            .children(
              h.div
                .class("min-w-0 flex-1 basis-64")
                .children(
                  h.h3.class("text-sm font-medium").children(label),
                  h.p
                    .class("mt-0.5 text-sm text-ink-muted")
                    .children(
                      `${access === "edit" ? "Can edit" : "Can read"} ${describeProjects(projects, data)} · ${historyRead ? "Can read sessions" : "Can’t read sessions"}${grant.settingsWrite ? " · Can change settings" : ""}${grant.containerControl ? " · Can control containers and read logs" : grant.containersRead ? " · Can read containers" : ""}${grant.containerCleanup ? " · Can request Docker clean-up" : ""}${grant.fleetActions ? " · Can act on repos and machines" : ""}${grant.skillsEdit ? " · Can edit the skills draft" : ""}`,
                    ),
                  h.p
                    .class("mt-0.5 text-sm text-ink-muted")
                    .children(
                      signedIn
                        ? `Signed in through ${signedIn.through} on ${dateOnly.format(new Date(signedIn.at))}`
                        : "Uses a token",
                      " · ",
                      ...(lastUsedAt === null
                        ? ["No use recorded yet"]
                        : ["Last used ", RelativeTime(h, { key: id, props: { at: lastUsedAt } })]),
                    ),
                  showsId &&
                    h.code.attr("dir", "ltr").class("block text-xs text-ink-muted").children(id),
                ),
              h.div.class("flex shrink-0 gap-2 max-xs:shrink max-xs:flex-wrap").children(
                Button(h, {
                  onPress: onOpen(Redacted.make({ _tag: "Edit", grant })),
                }).children("Edit", actionFor),
                Button(h, {
                  tone: "quiet",
                  onPress: onOpen(Redacted.make({ _tag: "Revoke", grant })),
                }).children("Revoke", actionFor),
              ),
            );
        }),
      ),
    ],
  });
}
