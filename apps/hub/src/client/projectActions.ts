import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { ProjectProblem, problemLimits, shorterProblemTitle } from "@fleetfrog/protocol/projects";

import { findSession } from "../approvals/reviewSessionDeletion.ts";
import { showUnseen } from "../approvals/untrustedText.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { findMainSession } from "../history/conversationProject.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { libraryEditor } from "../library/libraryAccess.ts";
import { transaction } from "../persistence/transaction.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { changeDirectory, readDirectory } from "../projects/projectDirectory.ts";
import { changeProblemMerge, editProblem, problemsIn } from "../projects/projectProblems.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { revisionOf, settingsPage, type SettingAction } from "./settingActions.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { Grant } from "../approvals/approvalRequests.ts";

const id = ProjectProblem.fields.problemId;

const problemRow = Schema.Struct({
  projectId: id,
  project: Schema.String,
  title: Schema.String,
  reports: Schema.Int,
  description: Schema.NullOr(Schema.String),
  workaround: Schema.NullOr(Schema.String),
  closing: Schema.NullOr(id),
  note: Schema.NullOr(Schema.String),
  status: ProjectProblem.fields.status,
  duplicates: Schema.Array(id),
  latest: Schema.String,
});

const problemState = Effect.fnUntraced(function* (
  owner: UserId,
  problem: string,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  const [project] = yield* sql`select p.project_id as id, p.saved::json->>'name' as name
    from projects p join project_records r using(owner,project_id)
    where p.owner=${owner} and r.record_id=${problem} and p.pending is null and p.saved is not null
    ${lock ? sql`for update of p` : sql``}`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id, name: Schema.String }))),
    ),
  );

  if (!project) {
    return undefined;
  }

  const [found] = yield* sql`with ${problemsIn(sql, { owner, projectId: project.id })}
    select p.project_id as "projectId", ${project.name}::text as project, p.title,p.description,p.workaround,
      p.combined as reports,p.closing,c.explanation as note,p.status,p.latest::text as latest,
      array(select d.problem from individual d where d.merged_into=p.series order by d.problem) as duplicates
    from problems p left join entries c on c.record_id=p.closing where p.problem=${problem}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(problemRow))),
  );

  return found && { problem, ...found };
});

const directoryState = Effect.fnUntraced(function* (owner: UserId, lock?: "forDecision") {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* sql`select id from users where id=${owner} for update`;
  }

  return yield* readDirectory(owner);
});

const projectLabel = (sql: SqlClient.SqlClient) => sql`(p.saved::json->>'name') ||
  case when exists(select 1 from projects other where other.owner=p.owner
    and other.project_id<>p.project_id and lower(other.saved::json->>'name')=lower(p.saved::json->>'name'))
    then ' (' || left(p.project_id,8) || ')' else '' end`;

const sessionState = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* lockHistory(owner);
  }

  const main = yield* findMainSession(owner, session);
  const found = yield* findSession(owner, main, lock);

  const family = found.facts.map((recording) => recording.session);
  const title = found.facts.find((recording) => recording.session === main)?.title ?? null;

  const [row] =
    yield* sql`select coalesce(h.assigned_project,h.project) as "from",${projectLabel(sql)} as source,
      array_remove(array[h.project,h.assigned_project] || h.previous_projects,null) as projects,
      exists(select 1 from retained_history_sessions other where other.owner=h.owner
        and not (other.session=any(${family}::uuid[])) and other.title=${title}
        and other.project is not distinct from coalesce(h.assigned_project,h.project)) as ambiguous
    from history_sessions h left join projects p on p.owner=h.owner and p.project_id=coalesce(h.assigned_project,h.project)
    where h.owner=${owner} and h.session=${main} and not h.purged`.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Array(
            Schema.Struct({
              from: Schema.NullOr(id),
              source: Schema.NullOr(Schema.String),
              projects: Schema.Array(id),
              ambiguous: Schema.Boolean,
            }),
          ),
        ),
      ),
    );

  const current =
    found.current && row && family.includes(session)
      ? {
          ...found.current,
          main,
          session,
          from: row.from,
          source: row.source,
          title:
            title && !row.ambiguous ? title : `${title || "Untitled session"} (${main.slice(-8)})`,
        }
      : undefined;

  return {
    current,
    problem: found.problem,
    projects: row?.projects ?? [],
    revision: revisionOf("move-session", [current, row?.projects, family.toSorted()]),
  };
}, transaction);

const missingProblem = "Choose a problem ID from problems-list.";
const missingSession = "Choose a session ID from sessions-list.";

export function describeIcon<T extends { readonly icon: string | null }>(item: T) {
  return item.icon?.startsWith("data:") ? { ...item, icon: { uploaded: true } } : item;
}

export const readProjectAction = Effect.fnUntraced(function* (
  owner: UserId,
  area: "problem" | "project-groups" | "move-session",
  target?: string,
) {
  if (area === "project-groups") {
    const directory = yield* directoryState(owner);

    return settingsPage(
      area,
      directory && {
        ...directory,
        groups: directory.groups.map(describeIcon),
        appearances: directory.appearances.map(describeIcon),
      },
      revisionOf(area, directory),
    );
  }

  if (area === "move-session") {
    if (!Schema.is(SessionId)(target)) {
      return yield* new InvalidAction({ reason: missingSession });
    }

    const found = yield* sessionState(owner, target);

    if (!found.current || found.problem) {
      return yield* new InvalidAction({ reason: found.problem ?? missingSession });
    }

    return settingsPage(area, found.current, found.revision);
  }

  const found = Schema.is(id)(target) ? yield* problemState(owner, target) : undefined;

  if (!found) {
    return yield* new InvalidAction({ reason: missingProblem });
  }

  return settingsPage(area, found);
});

export const inspectProjectChange = Effect.fnUntraced(function* (
  owner: UserId,
  change: ProjectSetting,
  lock?: "forDecision",
) {
  if (change._tag === "DeleteProjectGroup") {
    const target = change.input.deleteGroup;
    const current = yield* directoryState(owner, lock);
    const group = current?.groups.find((g) => g.id === target);
    const members = current?.appearances.filter((a) => a.groupId === target).length ?? 0;

    return {
      name: "Delete a project group",
      target,
      revision: revisionOf("project-groups", current),
      values: group ? { groupReview: { name: showUnseen(group.name), members } } : {},
      problem: group ? null : "Choose an existing project group.",
    };
  }

  if (change._tag === "MoveSession") {
    const { session, project } = change.input;
    const { current, revision, problem, projects } = yield* sessionState(owner, session, lock);
    const sql = yield* SqlClient.SqlClient;

    const [destination] = yield* sql`select ${projectLabel(sql)} as name from projects p
      where owner=${owner} and project_id=${project} and saved is not null and pending is null ${lock ? sql`for share` : sql``}`.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ name: Schema.String }))),
      ),
    );

    return {
      name: "Move a session",
      target: session,
      revision,
      identity: [revision, destination, project],
      values:
        current && destination
          ? {
              moveReview: {
                from: current.from,
                copies: current.copies,
                subagents: current.subagents,
                earlier: projects.some((other) => other !== project && other !== current.from),
                source: current.source && showUnseen(current.source),
                title: showUnseen(current.title),
                destination: showUnseen(destination.name),
              },
            }
          : {},
      problem:
        problem ??
        (!current
          ? missingSession
          : !destination || current.from === project
            ? "Choose a different project."
            : null),
    };
  }

  const target = change.input.problem;
  const current = yield* problemState(owner, target, lock);
  const dismiss = change._tag === "DismissProblem";

  return {
    name: dismiss ? "Mark a problem as not worth fixing" : "Reopen a problem",
    target,
    revision: revisionOf("problem", current),
    values: current
      ? {
          problemReview: {
            projectId: current.projectId,
            project: showUnseen(current.project),
            title: showUnseen(current.title),
            description: current.description?.split(/\r?\n/).map(showUnseen).join("\n") ?? null,
            workaround: current.workaround?.split(/\r?\n/).map(showUnseen).join("\n") ?? null,
            reports: current.reports,
            closing: current.closing,
            note: current.note?.split(/\r?\n/).map(showUnseen).join("\n") ?? null,
          },
        }
      : {},
    problem: !current
      ? missingProblem
      : dismiss !== (current.status === "open")
        ? "The problem's status changed. Check it again."
        : null,
  };
});

export const saveDirectoryChange = Effect.fnUntraced(function* (
  owner: UserId,
  change: DirectoryChange,
) {
  const store = yield* ProjectStore;
  yield* store.available;
  const sql = yield* SqlClient.SqlClient;
  yield* changeDirectory(owner, change);
  yield* sql.afterCommit(store.directoryChanged(owner));
});

type Direct = Extract<
  SettingAction,
  {
    _tag:
      | "EditProblem"
      | "SeparateProblem"
      | "SaveProjectGroup"
      | "ArrangeProjectGroups"
      | "SetProjectAppearance";
  }
>;

export const applyProjectAction = Effect.fnUntraced(
  function* (caller: Grant, action: Direct, revision: string) {
    const { owner } = caller;
    yield* libraryEditor;
    const sql = yield* SqlClient.SqlClient;

    if (action._tag === "EditProblem" || action._tag === "SeparateProblem") {
      const { problem } = action.input;
      const current = yield* problemState(owner, problem, "forDecision");

      if (!current || revision !== revisionOf("problem", current)) {
        return yield* new ActionChanged();
      }

      const { projectId } = current;

      if (action._tag === "EditProblem") {
        const { title, description, workaround } = action.input;

        if (title !== current.title && title.length > problemLimits.title) {
          return yield* new InvalidAction({ reason: shorterProblemTitle + "." });
        }

        yield* editProblem({
          projectId,
          problem,
          commandId: randomUUID(),
          title,
          ...(description !== undefined && { description }),
          ...(workaround && { workaround }),
        });
      } else {
        if (current.status !== "open") {
          return yield* new InvalidAction({
            reason: "Request approval to reopen the problem before separating it.",
          });
        }

        if (!current.duplicates.includes(action.input.duplicate)) {
          return yield* new InvalidAction({ reason: "Choose a merged problem from duplicates." });
        }

        yield* changeProblemMerge(
          { projectId, problem: action.input.duplicate, into: problem },
          "separate",
        );
      }

      const notices = yield* ChangeNotices;

      return yield* sql.afterCommit(notices.publish(owner, ["saves"]));
    }

    const current = yield* directoryState(owner, "forDecision");

    if (!current || revision !== revisionOf("project-groups", current)) {
      return yield* new ActionChanged();
    }

    if (action._tag === "ArrangeProjectGroups") {
      return yield* saveDirectoryChange(owner, { _tag: "ArrangeGroups", ...action.input });
    }

    if (action._tag === "SaveProjectGroup") {
      const { group, projects } = action.input;

      if (projects.length && !(yield* selectedProjectsExist(owner, projects))) {
        return yield* new InvalidAction({ reason: "Choose existing projects once each." });
      }

      const previous = current.groups.find((entry) => entry.id === group.id);

      return yield* saveDirectoryChange(owner, {
        _tag: "SaveGroup",
        group: { icon: previous?.icon ?? null, ...group },
        projects,
      }).pipe(
        Effect.catchTag("Conflict", () =>
          Effect.fail(
            new InvalidAction({ reason: "Choose a different name for this project group." }),
          ),
        ),
      );
    }

    const { projectId, groupId } = action.input;

    if (groupId !== null && !current.groups.some((group) => group.id === groupId)) {
      return yield* new InvalidAction({ reason: "Choose an existing group or null." });
    }

    if (!(yield* selectedProjectsExist(owner, [projectId]))) {
      return yield* new InvalidAction({ reason: "Choose an existing project." });
    }

    const previous = current.appearances.find((item) => item.projectId === projectId);

    return yield* saveDirectoryChange(owner, {
      _tag: "SetAppearance",
      icon: previous?.icon ?? null,
      ...action.input,
    });
  },
  (effect) => SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)),
  Effect.catchTags({
    Conflict: () => Effect.fail(new ActionChanged()),
    ProjectsUnavailable: () =>
      Effect.fail(new InvalidAction({ reason: "Projects are changing. Try again." })),
  }),
);
