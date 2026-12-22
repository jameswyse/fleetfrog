import { DateTime, Effect, Order, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { ClientError, OwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { Select } from "#/ui/Select.ts";
import { RepositorySessions } from "@fleetfrog/protocol/dashboard/history";
import { nameLimit, ProjectCommand } from "@fleetfrog/protocol/projects";

import { icon as glyph } from "./directoryIcons.ts";
import { Snapshot } from "./directoryModel.ts";

const created = ProjectCommand.cases.Create.fields;
const linked = ProjectCommand.cases.Link.fields;

const NewProject = Schema.Struct({
  projectId: created.projectId,
  commandId: created.commandId,
  name: created.name,
  linkId: linked.linkId,
  linkCommandId: linked.commandId,
  key: linked.key,
});
type NewProject = typeof NewProject.Type;

const Batch = Schema.Struct({
  groupId: Schema.NullOr(Schema.String),
  projects: Schema.Array(NewProject),
});

const validKey = Schema.is(linked.key);
const manyRepositories = 8;

export function repositoriesWithoutProject({ projects, repositories }: Snapshot) {
  const taken = new Set(projects.flatMap(({ links }) => links.map((link) => link.key)));

  return repositories.filter(
    (repository) => !taken.has(repository.key) && validKey(repository.key),
  );
}

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  ConfirmedSearch: {},
  Checked: { key: Schema.String, name: Schema.String, checked: Schema.Boolean },
  ChoseGroup: { groupId: Schema.NullOr(Schema.String) },
  Submitted: {},
  Created: {},
  Refused: { reason: ClientFailure },
  Cancelled: {},
});

const Events = UiSchema.TaggedEnum({ Saving: {}, Refused: {}, Created: {}, Cancelled: {} });

class WaitingSessions extends Query.Service<WaitingSessions>()("Projects/waitingSessions", {
  args: { owner: Schema.String },
  success: Schema.Array(RepositorySessions),
  error: ClientError,
  staleTime: "30 seconds",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) =>
      api.request(owner, (client) => client("RepositoriesWithoutProject", {})),
    ),
  );
}

const create = Effect.fnUntraced(function* (
  client: OwnerConnection,
  groupId: string | null,
  { linkId, linkCommandId, key, ...project }: NewProject,
) {
  const { projectId } = project;
  yield* client.save({ _tag: "Create", ...project });

  if (groupId !== null) {
    yield* client
      .arrange({ _tag: "SetAppearance", projectId, groupId, icon: null, revision: 0 })
      .pipe(Effect.catchTag("Conflict", () => Effect.void));
  }

  yield* client.save({
    _tag: "Link",
    projectId,
    commandId: linkCommandId,
    linkId,
    key,
    purpose: "",
  });
});

export class CreateProjects extends Command.Service<CreateProjects>()("Projects/createSeveral", {
  args: { owner: Schema.String, ...Batch.fields },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, groupId, projects }) =>
          api
            .write(owner, (client) =>
              Effect.forEach(projects, (project) => create(client, groupId, project), {
                discard: true,
              }),
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.Created(),
                onFailure: (error) => Message.Refused({ reason: clientFailure(error) }),
              }),
            ),
    ),
  );
}

const refusals = {
  Denied: "The hub refused these projects. Close this and reload the page.",
  Invalid: "The hub refused one of these projects. Close this to see which ones it created.",
  Conflict: "Projects changed elsewhere. Close this to see which ones the hub created.",
  Unavailable: "The hub didn’t confirm every project. Trying again won’t create any twice.",
} satisfies Record<typeof ClientFailure.Type, string>;

const newestFirst = Order.mapInput(
  Order.flip(Order.String),
  (sessions: RepositorySessions | undefined) => sessions?.activeAt ?? "",
);

const listRef = Html.ref("Repositories without a project", "fieldset");

export const ProjectsFromRepositories = Html.component({
  name: "ProjectsFromRepositories",
  props: Schema.Struct({
    owner: Schema.String,
    snapshot: Snapshot,
    groupId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    search: Schema.String,
    chosen: Schema.Array(NewProject),
    groupId: Schema.NullOr(Schema.String),
    submitted: Schema.NullOr(Batch),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    waiting: { query: WaitingSessions, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: ($) =>
      $.set({
        search: "",
        chosen: [],
        groupId: $.props.groupId,
        submitted: null,
        problem: null,
      }).run(HtmlCommand.focus(listRef, () => Component.noop)),
    update: {
      Searched: ($, { search }) => $.evolve({ search }),
      ConfirmedSearch: ($) => $.model,
      Checked: ($, { key, name, checked }) =>
        $.evolve({
          problem: null,
          chosen: checked
            ? [
                ...$.model.chosen,
                {
                  key,
                  name: name.trim().slice(-nameLimit).trim(),
                  projectId: SecureRandom.uuidV4Unsafe(),
                  commandId: SecureRandom.uuidV4Unsafe(),
                  linkId: SecureRandom.uuidV4Unsafe(),
                  linkCommandId: SecureRandom.uuidV4Unsafe(),
                },
              ]
            : $.model.chosen.filter((project) => project.key !== key),
        }),
      ChoseGroup: ($, { groupId }) => $.evolve({ groupId }),
      Submitted: ($) => {
        const { owner, snapshot } = $.props;
        const { chosen, groupId, submitted, problem } = $.model;

        if (submitted !== null && problem === null) {
          return $.model;
        }

        const waiting = new Set(repositoriesWithoutProject(snapshot).map(({ key }) => key));

        const batch = submitted ?? {
          groupId,
          projects: chosen.filter(({ key }) => waiting.has(key)),
        };

        return batch.projects.length === 0
          ? $.evolve({ problem: "Choose at least one repository." }).run(
              HtmlCommand.focus(listRef, () => Component.noop),
            )
          : $.evolve({ submitted: batch, problem: null })
              .emit(Events.Saving())
              .run(CreateProjects.make({ owner, ...batch }));
      },
      Created: ($) => $.emit(Events.Created()),
      Refused: ($, { reason }) => $.evolve({ problem: refusals[reason] }).emit(Events.Refused()),
      Cancelled: ($) => $.emit(Events.Cancelled()),
    },
    view: (h, { search, chosen, groupId, submitted, problem }) => {
      const locked = submitted !== null;
      const saving = locked && problem === null;
      const retry = saving ? "Creating…" : "Try again";
      const { snapshot } = h.props;
      const { waiting } = h.queries;
      const { groups } = snapshot.directory;

      const sessions = new Map(
        AsyncResult.isSuccess(waiting)
          ? waiting.value.map((item) => [item.repository, item] as const)
          : [],
      );

      const repositories = repositoriesWithoutProject(snapshot).toSorted((left, right) =>
        newestFirst(sessions.get(left.key), sessions.get(right.key)),
      );

      const query = search.trim().toLowerCase();

      const found = repositories.filter(({ label, key }) =>
        `${label} ${key}`.toLowerCase().includes(query),
      );

      const isChosen = (key: string) => chosen.some((project) => project.key === key);
      const count = repositories.filter(({ key }) => isChosen(key)).length;

      return h.form
        .class("space-y-4")
        .on("submit", Message.Submitted())
        .children(
          h.fieldset
            .ref(listRef)
            .attrs({ tabindex: "-1", "aria-describedby": "repositories-help" })
            .class("min-w-0 outline-none")
            .children(
              h.legend.class("sr-only").children("Repositories without a project"),
              h.p
                .attr("id", "repositories-help")
                .class("mb-3")
                .children(
                  "Each repository you choose becomes a project. Its sessions join it, unless they're already in another project.",
                ),
              AsyncResult.isInitial(waiting)
                ? h.p
                    .attr("role", "status")
                    .class("py-8 text-center text-ink-muted")
                    .children("Loading repositories…")
                : h.div.class("overflow-hidden rounded-md border border-line").children(
                    (repositories.length > manyRepositories || search !== "") &&
                      h.label.class("flex items-center gap-2 border-b border-line px-3").children(
                        glyph(h, "search"),
                        h.input
                          .attrs({
                            type: "search",
                            "aria-label": "Search repositories",
                            placeholder: "Search repositories",
                          })
                          .value(search)
                          .on("input", ({ value }) => Message.Searched({ search: value }))
                          .on(
                            "keydown",
                            ({ key, composing }) =>
                              key === "Enter" && !composing ? Message.ConfirmedSearch() : undefined,
                            { preventDefault: true },
                          )
                          .class("min-h-10 min-w-0 flex-1 bg-transparent text-base sm:text-sm"),
                      ),
                    h.ul
                      .class(
                        "max-h-[44dvh] divide-y divide-line overflow-y-auto overscroll-contain",
                      )
                      .children(
                        found.map(({ label, key }) => {
                          const history = sessions.get(key);

                          return h.li.key(key).children(
                            h.label
                              .class(
                                "flex min-h-13 cursor-pointer items-center gap-3 px-3 py-2 has-checked:bg-accent-soft hover:bg-surface-raised",
                              )
                              .children(
                                h.input
                                  .attr("type", "checkbox")
                                  .class("size-4 shrink-0 accent-accent")
                                  .disabled(locked)
                                  .checked(isChosen(key))
                                  .on("change", ({ checked }) =>
                                    Message.Checked({ key, name: label, checked }),
                                  ),
                                h.span
                                  .class("min-w-0 flex-1 font-medium wrap-anywhere")
                                  .children(label),
                                AsyncResult.isSuccess(waiting) &&
                                  h.span
                                    .class("shrink-0 text-end text-ink-muted tabular-nums")
                                    .children(
                                      h.span
                                        .class("block")
                                        .children(
                                          history
                                            ? plural(history.sessions, "session")
                                            : "No sessions to add",
                                        ),
                                      history?.activeAt &&
                                        h.span.class("block text-xs").children(
                                          RelativeTime(h, {
                                            key,
                                            props: {
                                              at: DateTime.makeUnsafe(history.activeAt),
                                              format: "phrase",
                                            },
                                          }),
                                        ),
                                    ),
                              ),
                          );
                        }),
                      ),
                    h.p
                      .attr("role", "status")
                      .class("p-3 text-ink-muted empty:sr-only empty:p-0")
                      .children(
                        repositories.length === 0
                          ? "Every repository is in a project."
                          : found.length === 0 && "No repositories match.",
                      ),
                  ),
              AsyncResult.isFailure(waiting) &&
                h.p
                  .class("mt-2 text-ink-muted")
                  .children("Couldn’t count each repository’s sessions."),
            ),
          groups.length > 0 &&
            h.label.class("block font-medium").children(
              "Group",
              Select(h, {
                className: "mt-1",
                element: h.select
                  .disabled(locked)
                  .value(groupId ?? "")
                  .on("change", ({ value }) => Message.ChoseGroup({ groupId: value || null })),
                children: [
                  h.option.attr("value", "").children("No group"),
                  ...groups.map((group) =>
                    h.option.key(group.id).attr("value", group.id).children(group.name),
                  ),
                ],
              }),
            ),
          h.p.attr("role", "status").class("text-danger empty:sr-only").children(problem),
          h.div.class("flex flex-wrap justify-end gap-2").children(
            Button(h, { disabled: saving, onPress: Message.Cancelled() }).children("Cancel"),
            Button(h, {
              type: "submit",
              tone: "primary",
              disabled: saving,
              focusableWhenDisabled: true,
            }).children(locked ? retry : count > 1 ? `Create ${count} projects` : "Create project"),
          ),
        );
    },
  })
  .pipe(Component.provide([WaitingSessions.layer, CreateProjects.layer]));
