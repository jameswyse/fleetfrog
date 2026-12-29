import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { Project, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { phoneWidth } from "../../overview/phoneDetails.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { savedColumns } from "../../repositories/machineColumns.ts";
import { repositoryFleet } from "../../repositories/repositoryFleet.ts";
import { ReadRecentSessions } from "../../sessions/readRecentSessions.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { ChangeRecord, RecordOutcome } from "../changeRecord.ts";
import { clientNames, ReadClients } from "../clientNames.ts";
import { icon } from "../directoryIcons.ts";
import { action, Page } from "../directoryModel.ts";
import { ProblemForm } from "../ProblemForm.ts";
import { projectRepositories } from "../projectRepositories.ts";
import { describeLoadFailure } from "../recordFields.ts";
import { RecordForm } from "../RecordForm.ts";
import { ReadProblems, ReadRecords, recordsOf } from "../recordQueries.ts";
import { emptyRow, overviewPanel } from "./overviewPanel.ts";
import { problemRows } from "./problemRows.ts";
import { recordRows } from "./recordRows.ts";
import { repositoryTable } from "./repositoryTable.ts";
import { serviceTiles } from "./serviceTiles.ts";
import { sessionRows } from "./sessionRows.ts";
import { startCard } from "./startCard.ts";

import type { View } from "effect/ui";

import type { HubState } from "#/rpc/Hub.ts";
import type { ClientError } from "#/rpc/OwnerClient.ts";

import type { ProjectTab } from "../projectTabs.ts";

const { recordId } = RecordTarget.fields;

const Adding = Schema.Literals(["Record", "Problem"]);

const Events = UiSchema.TaggedEnum({ Opened: { page: Page } });

const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  Opened: { page: Page },
  OpenedForm: { adding: Adding },
  ClosedForm: {},
  Added: { adding: Adding, announcement: Schema.String },
  Confirmed: { recordId },
  Finished: { recordId, outcome: RecordOutcome },
  Retried: {},
});

const addButton = Html.ref("Add to overview", "button");
const recordLink = Html.ref("Overview record", "a");

const refreshOverview = Command.make(
  "ProjectOverview/refresh",
  { args: recordsOf },
  ({ owner, projectId }) =>
    Effect.all([
      ReadRecords.invalidate({ owner, projectId }),
      ReadProblems.invalidate({ owner, projectId }),
      ReadRecentSessions.invalidate({ owner, project: ProjectId.make(projectId) }),
    ]).pipe(Effect.as(Component.noop)),
);

const isConnecting = (fleet: AsyncResult.AsyncResult<HubState>) =>
  AsyncResult.isInitial(fleet) ||
  (AsyncResult.isSuccess(fleet) &&
    fleet.value.snapshot === null &&
    fleet.value.status === "Connecting");

export const ProjectOverview = Html.component({
  name: "ProjectOverview",
  props: Schema.Struct({
    owner: Schema.String,
    project: Project,
    machines: ProjectSnapshot.fields.machines,
    blocked: Schema.Boolean,
  }),
  model: Schema.Struct({
    phone: Schema.Boolean,
    adding: Schema.NullOr(Adding),
    announcement: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    records: {
      query: ReadRecords,
      args: ({ props: { owner, project } }) => ({ owner, projectId: project.projectId }),
    },
    problems: {
      query: ReadProblems,
      args: ({ props: { owner, project } }) => ({ owner, projectId: project.projectId }),
    },
    clients: {
      query: ReadClients,
      args: ({ props: { owner }, model: { phone } }) => (phone ? undefined : { owner }),
    },
    sessions: {
      query: ReadRecentSessions,
      args: ({ props: { owner, project }, model: { phone } }) =>
        phone
          ? undefined
          : {
              owner,
              project: ProjectId.make(project.projectId),
            },
    },
    fleet: {
      ...repositoryQuery,
      args: ({ model: { phone } }) => (phone ? undefined : repositoryQuery.args()),
    },
    preferences: {
      query: CurrentPreferences,
      args: ({ model: { phone } }) => (phone ? undefined : {}),
    },
  },
})
  .make({
    init: () => ({ phone: false, adding: null, announcement: "", error: null }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
    ],
    update: {
      Resized: ($, { phone }) => $.evolve({ phone }),
      Opened: ($, { page }) => $.emit(Events.Opened({ page })),
      OpenedForm: ($, { adding }) => $.evolve({ adding, announcement: "", error: null }),
      ClosedForm: ($) => $.evolve({ adding: null }),
      Added: ($, { adding, announcement }) =>
        $.evolve({ adding: null, announcement }).run(
          HtmlCommand.focus(addButton.at(adding), () => Component.noop),
        ),
      Confirmed: ($, { recordId: confirmed }) => {
        const { owner, project } = $.props;

        return $.evolve({ adding: null, announcement: "", error: null }).run(
          Command.map(
            ChangeRecord.make({
              owner,
              projectId: project.projectId,
              recordId: confirmed,
              operation: "ConfirmRecord",
            }),
            (outcome) => Message.Finished({ recordId: confirmed, outcome }),
          ),
        );
      },
      Finished: ($, { recordId: confirmed, outcome }) =>
        $.evolve(outcome).run(HtmlCommand.focus(recordLink.at(confirmed), () => Component.noop)),
      Retried: ($) =>
        $.run(
          refreshOverview.make({
            owner: $.props.owner,
            projectId: $.props.project.projectId,
          }),
        ),
    },
    view: (h, { phone, adding, announcement, error }) => {
      const { owner, project, blocked } = h.props;
      const { projectId, links, references } = project;
      const { records, problems, clients, sessions, fleet } = h.queries;

      const waiting =
        AsyncResult.isInitial(records) ||
        AsyncResult.isInitial(problems) ||
        (!phone &&
          (AsyncResult.isInitial(clients) ||
            AsyncResult.isInitial(sessions) ||
            isConnecting(fleet)));

      const machines = new Map(
        phone ? [] : h.props.machines.map(({ machineId, label }) => [machineId, label]),
      );

      const linked = links.length + references.length > 0;
      const live = currentFleet(fleet);

      const names = phone
        ? null
        : { clients: clientNames(clients), machines, icons: live?.machines ?? [] };

      const showPanels =
        phone ||
        linked ||
        [loadedValue(records), loadedValue(problems), loadedValue(sessions)].some(
          (items) => items === null || items.length > 0,
        );

      const tabHref = (tab: ProjectTab) =>
        AppRoute.Project.href({ params: { projectId }, search: { tab } });

      const add = (what: typeof Adding.Type, label: string) =>
        h.button
          .ref(addButton.at(what))
          .class(action)
          .attrs({ type: "button", "aria-label": label })
          .on("click", Message.OpenedForm({ adding: what }))
          .children(icon(h, "plus"), "Add");

      const loaded = <A>(
        result: AsyncResult.AsyncResult<A, ClientError>,
        what: string,
        draw: (value: A) => View.Content<typeof Message.Type>,
      ) => {
        const value = loadedValue(result);

        return value === null
          ? emptyRow(h, describeLoadFailure(failureOf(result), what) ?? "")
          : draw(value);
      };

      const panels = () =>
        h.div
          .class(
            "grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-4 @min-[56rem]:grid-cols-[minmax(0,11fr)_minmax(0,9fr)]",
          )
          .children(
            overviewPanel(h, {
              id: "records",
              title: "Records",
              href: tabHref("records"),
              action: add("Record", "Add record"),
              body: loaded(records, "records", (value) =>
                recordRows(h, {
                  projectId,
                  records: value,
                  names,
                  saving: h.isRunning(ChangeRecord),
                  linkRef: (id) => recordLink.at(id),
                  onConfirm: (id) => Message.Confirmed({ recordId: id }),
                }),
              ),
            }),
            overviewPanel(h, {
              id: "problems",
              title: "Problems",
              href: tabHref("problems"),
              action: add("Problem", "Add problem"),
              body: loaded(problems, "problems", (value) =>
                problemRows(h, { projectId, problems: value }),
              ),
            }),
            !phone &&
              overviewPanel(h, {
                id: "repositories",
                title: "Repos",
                href: tabHref("repositories"),
                body:
                  links.length === 0
                    ? emptyRow(h, "No repos linked yet.")
                    : live === null
                      ? emptyRow(h, "Can't reach the hub. Reconnecting…")
                      : repositoryTable(h, {
                          projectId,
                          ...projectRepositories(
                            links,
                            repositoryFleet(live),
                            savedColumns(h.queries.preferences),
                          ),
                        }),
              }),
            phone
              ? h.div
                  .class("flex flex-wrap gap-2")
                  .children(
                    h.a
                      .attr("href", tabHref("repositories"))
                      .class(action, "flex-1 border border-line bg-surface")
                      .children("Repos ", String(links.length)),
                    h.a
                      .attr("href", tabHref("sessions"))
                      .class(action, "flex-1 border border-line bg-surface")
                      .children("Sessions"),
                  )
              : overviewPanel(h, {
                  id: "sessions",
                  title: "Recent sessions",
                  href: tabHref("sessions"),
                  body: loaded(sessions, "the latest sessions", (value) =>
                    sessionRows(h, {
                      projectId: ProjectId.make(projectId),
                      sessions: value,
                      machines,
                      icons: live?.machines ?? [],
                    }),
                  ),
                }),
          );

      return h.div.class("@container space-y-4 text-sm").children(
        linked
          ? serviceTiles(h, project)
          : startCard(h, { blocked, onOpen: (page) => Message.Opened({ page }) }),
        h.p
          .attr("role", "status")
          .class(error === null ? "sr-only" : "text-danger")
          .children(error ?? announcement),
        waiting ? paneLoadingMark(h, "Hub") : showPanels && panels(),
        RefreshNotice(h, {
          subject: "this project",
          results: phone ? [records, problems] : [records, problems, sessions],
          onRetry: Message.Retried(),
        }),
        adding === "Record" &&
          RecordForm(h, {
            key: "add-record",
            props: { owner, projectId, editing: null, latest: null },
            onEmit: {
              Closed: () => Message.ClosedForm(),
              Confirmed: ({ recordId: id }) => Message.Confirmed({ recordId: id }),
              Saved: ({ announcement: said }) =>
                Message.Added({ adding: "Record", announcement: said }),
            },
          }),
        adding === "Problem" &&
          ProblemForm(h, {
            key: "add-problem",
            props: { owner, projectId, editing: null, latest: null },
            onEmit: {
              Closed: () => Message.ClosedForm(),
              Saved: ({ announcement: said }) =>
                Message.Added({ adding: "Problem", announcement: said }),
            },
          }),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ReadRecords.layer,
        ReadProblems.layer,
        ReadClients.layer,
        ReadRecentSessions.layer,
        ChangeRecord.layer,
      ),
    ),
  );
