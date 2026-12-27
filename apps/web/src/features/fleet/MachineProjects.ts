import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { LiveProjects } from "../projects/projectCommands.ts";

import type { Project } from "@fleetfrog/protocol/projects";

const usesMachine = (machineId: string) => (project: Project) =>
  project.links.some(({ copies }) =>
    copies.some((copy) => copy.machineId === machineId && !copy.archived),
  ) ||
  project.references.some(
    ({ target }) => target._tag === "Folder" && target.machineId === machineId,
  );

export const MachineProjects = Html.component({
  name: "MachineProjects",
  props: Schema.Struct({ owner: Schema.String, machineId: MachineId }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const result = h.queries.projects;

      if (AsyncResult.isInitial(result)) {
        return h.div.attr("aria-busy", "true").class("peer/projects hidden");
      }

      const snapshot = AsyncResult.isSuccess(result) ? result.value : null;
      const projects = snapshot?.projects.filter(usesMachine(h.props.machineId)) ?? [];

      if (snapshot === null || projects.length === 0) {
        return h.text("");
      }

      const icons = new Map(
        snapshot.directory.appearances.map(({ projectId, icon }) => [projectId, icon]),
      );

      return h.section.class("text-sm").children(
        h.div
          .class(titleHeading)
          .children(
            h.h3.class("text-base font-semibold").children("Projects"),
            forwardLink(h, AppRoute.Projects.href(), "Open Projects"),
          ),
        h.ul
          .class(
            `${unclippedBody} grid grid-cols-[repeat(auto-fill,minmax(min(12rem,100%),1fr))] gap-1 p-1`,
          )
          .children(
            projects.map(({ projectId, name }) =>
              h.li.key(projectId).children(
                h.a
                  .attr("href", AppRoute.Project.href({ params: { projectId } }))
                  .class(
                    "flex min-h-14 items-center gap-3 rounded-lg px-3 py-2 font-semibold max-xs:flex-wrap max-xs:gap-y-1 hover:bg-surface-raised",
                  )
                  .children(
                    h.span
                      .class("grid size-9 shrink-0 place-items-center rounded-lg bg-fill-hover")
                      .children(
                        PickedIcon(h, {
                          key: projectId,
                          icon: icons.get(projectId) ?? null,
                          fallback: "project",
                          className: "size-5",
                        }),
                      ),
                    h.span.class("line-clamp-2 min-w-0").children(name),
                  ),
              ),
            ),
          ),
      );
    },
  })
  .pipe(Component.provide(LiveProjects.layer));
