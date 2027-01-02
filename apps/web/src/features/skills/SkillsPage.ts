import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { ReadSkills } from "../insights/readInsights.ts";
import { LoadFailed } from "../overview/LoadFailed.ts";
import { describeLoadFailure } from "../projects/problemFields.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { listSkills } from "./listedSkills.ts";
import { ownMachines } from "./machineSkillStatus.ts";
import { MachinesPage } from "./MachinesPage.ts";
import { PublishSkills } from "./PublishSkills.ts";
import {
  ReadMachineSkills,
  ReadSkillSet,
  ReadSkillSources,
  refreshSkills,
} from "./readSkillSet.ts";
import { SkillPage } from "./SkillPage.ts";
import { SkillsDraft } from "./SkillsDraft.ts";
import { SkillsSet } from "./SkillsSet.ts";
import { SkillUpdatePage } from "./SkillUpdatePage.ts";
import { SkillVersionPage } from "./SkillVersionPage.ts";
import { skillVersions } from "./SkillVersions.ts";

export const SkillsPageRoute = AppRoute.subset([
  "Skills",
  "SkillsDraft",
  "SkillsReview",
  "SkillsMachines",
  "SkillsVersions",
  "SkillsVersion",
  "Skill",
  "SkillEdit",
  "SkillUpdate",
]);
export type SkillsPageRoute = typeof SkillsPageRoute.Type;

const SkillsTabRoute = AppRoute.subset([
  "Skills",
  "SkillsDraft",
  "SkillsReview",
  "SkillsMachines",
  "SkillsVersions",
  "SkillsVersion",
]);

const Message = UiSchema.TaggedEnum({ Retried: {} });

const layout = "mx-auto w-full max-w-repositories flex-1 space-y-3 px-4 pt-1 pb-16 sm:px-8";

export const SkillsPage = Html.component({
  name: "SkillsPage",
  props: Schema.Struct({ owner: Schema.String, route: SkillsPageRoute, admin: Schema.Boolean }),
  model: Schema.Null,
  message: Message,
  queries: {
    set: { query: ReadSkillSet, args: ({ props: { owner } }) => ({ owner }) },
    loads: {
      query: ReadSkills,
      args: ({ props: { owner } }) => ({ owner, range: "month" as const }),
    },
    fleet: fleetQuery,
    owned: { query: ReadMachineSkills, args: ({ props: { owner } }) => ({ owner }) },
    sources: { query: ReadSkillSources, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => null,
    update: { Retried: ($) => $.run(refreshSkills.make({})) },
    view: (h) => {
      const { owner, route } = h.props;
      const set = loadedValue(h.queries.set);

      if (set === null) {
        return AsyncResult.isFailure(h.queries.set)
          ? h.div.class(layout, clearsAppHeader).children(
              LoadFailed(h, {
                key: "failure",
                props: {
                  message:
                    describeLoadFailure(failureOf(h.queries.set), "your skills") ??
                    "Unable to load your skills.",
                  waiting: h.queries.set.waiting,
                },
                onEmit: () => Message.Retried(),
              }),
            )
          : pageLoadingMark(h, "Hub");
      }

      const skills = listSkills(
        set,
        loadedValue(h.queries.loads)?.skills ?? null,
        loadedValue(h.queries.sources)?.sources ?? null,
      );

      const fleet = currentFleet(h.queries.fleet);
      const owned = loadedValue(h.queries.owned);

      const refresh = RefreshNotice(h, {
        subject: "your skills",
        results: [h.queries.set],
        onRetry: Message.Retried(),
      });

      if (route._tag === "Skill" || route._tag === "SkillEdit") {
        return h.div.class("flex flex-1 flex-col").children(
          refresh,
          SkillPage(h, {
            key: `skill:${route.params.name}`,
            props: { owner, route, set, skills },
          }),
        );
      }

      if (route._tag === "SkillUpdate") {
        return h.div.class(layout, clearsAppHeader).children(
          refresh,
          SkillUpdatePage(h, {
            key: `update:${route.params.name}`,
            props: { owner, route },
          }),
        );
      }

      const tabs = h.div.class("pb-px").children(
        PageTabs(h, {
          label: "Skills views",
          tabs: [
            {
              label: "Set",
              href: AppRoute.Skills.href(),
              current: route._tag === "Skills",
              total: skills.length,
            },
            {
              label: "Draft",
              href: AppRoute.SkillsDraft.href(),
              current: route._tag === "SkillsDraft" || route._tag === "SkillsReview",
              total: set.draft.length,
            },
            {
              label: "Machines",
              href: AppRoute.SkillsMachines.href(),
              current: route._tag === "SkillsMachines",
              total: fleet && owned ? ownMachines(fleet.machines, owned).length : null,
            },
            {
              label: "Versions",
              href: AppRoute.SkillsVersions.href(),
              current: route._tag === "SkillsVersions" || route._tag === "SkillsVersion",
              total: set.versions.length,
            },
          ],
        }),
      );

      const content = SkillsTabRoute.match(route, {
        Skills: (current) => SkillsSet(h, { key: "set", props: { owner, route: current, skills } }),
        SkillsDraft: (current) =>
          SkillsDraft(h, { key: "draft", props: { owner, route: current, set } }),
        SkillsReview: (current) =>
          PublishSkills(h, { key: "publish", props: { owner, route: current, set } }),
        SkillsMachines: (current) =>
          MachinesPage(h, {
            key: "machines",
            props: { owner, route: current, set, admin: h.props.admin },
          }),
        SkillsVersions: () => skillVersions(h, set),
        SkillsVersion: (current) =>
          SkillVersionPage(h, {
            key: `version:${current.params.version}`,
            props: { owner, route: current, set },
          }),
      });

      const hasOwnHeading = route._tag === "SkillsReview" || route._tag === "SkillsVersion";

      return h.div
        .class(layout, clearsAppHeader)
        .children(
          refresh,
          !hasOwnHeading &&
            h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Skills"),
          tabs,
          content,
        );
    },
  })
  .pipe(
    Component.provide([
      ReadSkillSet.layer,
      ReadSkills.layer,
      ReadMachineSkills.layer,
      ReadSkillSources.layer,
    ]),
  );
