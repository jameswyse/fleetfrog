import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import {
  ActionChanged,
  InvalidAction,
  type deletionAreas,
} from "@fleetfrog/protocol/dashboard/clientActions";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { LibraryTarget, LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";
import { RecordTarget } from "@fleetfrog/protocol/projects";

import { revisionOf } from "../client/settingActions.ts";
import { libraryEditor } from "../library/libraryAccess.ts";
import { askForApproval, lockRequests } from "./approvalRequests.ts";
import { lastVersion, readDeletableItem } from "./reviewLibraryDeletion.ts";
import { findProject, findRecord } from "./reviewProjectDeletion.ts";
import { findSession } from "./reviewSessionDeletion.ts";

const reason = Schema.optionalKey(AskingReason);
const { projectId, recordId } = RecordTarget.fields;

export const PersonalDeletion = Schema.TaggedUnion({
  DeleteLibraryItem: {
    input: Schema.Struct({ item: LibraryTarget.fields.item, reason }),
  },
  DeleteProject: { input: Schema.Struct({ projectId, reason }) },
  DeleteRecord: { input: Schema.Struct({ recordId, reason }) },
  DeleteLibraryVersion: { input: Schema.Struct({ ...LibraryVersion.fields, reason }) },
  DeleteSession: { input: Schema.Struct({ session: SessionId }) },
});

const olderTerminalsNeed = { project: { records: 0 }, problem: { kind: "problem" } } as const;

type Area = (typeof deletionAreas)[number];

function page<A>(
  name: string,
  action: keyof typeof PersonalDeletion.cases,
  current: A,
  help: string,
  facts: unknown = current,
) {
  const { schema, definitions } = Schema.toJsonSchemaDocument(
    PersonalDeletion.cases[action].fields.input,
  );

  return {
    name,
    page: {
      current,
      revision: revisionOf(action, facts),
      inputs: {
        [action]: {
          ...schema,
          additionalProperties: false,
          ...(Object.keys(definitions).length && { $defs: definitions }),
        },
      },
      help: help + " Give your person the link to approve the request.",
    },
  };
}

export const readDeletion = Effect.fnUntraced(function* (area: Area, target?: string) {
  const caller = yield* libraryEditor;
  const { owner } = caller;

  if (area === "library-item" || area === "library-version") {
    if (!target) {
      return yield* new InvalidAction({
        reason: "Give an item ID from library-search. For the Trash, set scope to trash.",
      });
    }

    const current = yield* readDeletableItem(
      owner,
      target,
      area === "library-item" ? "item" : "version",
    );

    if (area === "library-item") {
      return page(
        current.title,
        "DeleteLibraryItem",
        current,
        "Give item to ask for permanent deletion of every version. Give a short reason without secrets.",
      );
    }

    if (current.versions.length < 2 && !current.trashedVersions?.length) {
      return yield* new InvalidAction({ reason: lastVersion });
    }

    return page(
      current.title,
      "DeleteLibraryVersion",
      current,
      "Give item and version to ask for permanent deletion of that version. You can choose a version in the Trash.",
    );
  }

  switch (area) {
    case "delete-project": {
      const found = Schema.is(projectId)(target)
        ? (yield* findProject(owner, target)).facts
        : undefined;

      if (!found || found.pending) {
        return yield* new InvalidAction({
          reason: "Choose an available project ID from projects-find.",
        });
      }

      return page(
        found.saved.name,
        "DeleteProject",
        {
          projectId: found.saved.projectId,
          name: found.saved.name,
          ...olderTerminalsNeed.project,
          openProblems: found.openProblems.length,
          links: found.saved.links.length + found.saved.references.length,
        },
        "Ask to permanently delete this project with its problems and links. Files, Library items and sessions stay.",
        found,
      );
    }

    case "delete-record": {
      const found = Schema.is(recordId)(target)
        ? (yield* findRecord(owner, target)).facts
        : undefined;

      if (!found || !target) {
        return yield* new InvalidAction({
          reason: "Choose a problem ID from problems-list.",
        });
      }

      const { title, project, reports } = found;

      return page(
        title,
        "DeleteRecord",
        { recordId: target, title, project, ...olderTerminalsNeed.problem, reports },
        "Ask to permanently delete this problem with all its reports and updates.",
        found,
      );
    }

    case "delete-session": {
      if ((yield* caller.history) !== "all") {
        return yield* new Denied();
      }

      const found = Schema.is(SessionId)(target) ? yield* findSession(owner, target) : undefined;

      if (!found?.current) {
        return yield* new InvalidAction({ reason: "Choose a session ID from sessions-list." });
      }

      return page(
        found.current.session,
        "DeleteSession",
        found.current,
        "Ask to permanently delete this session, its copies and their subagents from the hub. Collection stops even if work continues.",
        found.facts,
      );
    }

    default: {
      const exhaustive: never = area;

      return exhaustive;
    }
  }
});

export const askForDeletion = Effect.fnUntraced(function* (
  change: typeof PersonalDeletion.Type,
  revision: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const caller = yield* CurrentCaller;

  if (caller._tag !== "Grant") {
    return yield* new Denied();
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockRequests(caller.owner);

      const { area, target } = PersonalDeletion.match(change, {
        DeleteProject: ({ input }) =>
          ({ area: "delete-project", target: input.projectId }) as const,
        DeleteRecord: ({ input }) => ({ area: "delete-record", target: input.recordId }) as const,
        DeleteSession: ({ input }) => ({ area: "delete-session", target: input.session }) as const,
        DeleteLibraryItem: ({ input }) => ({ area: "library-item", target: input.item }) as const,
        DeleteLibraryVersion: ({ input }) =>
          ({ area: "library-version", target: input.item }) as const,
      });

      const { page: latest, name } = yield* readDeletion(area, target);

      if (latest.revision !== revision) {
        return yield* new ActionChanged();
      }

      const { current } = latest;

      const version = change._tag === "DeleteLibraryVersion" ? change.input.version : null;

      const trashedAt =
        "versions" in current
          ? version === null
            ? current.trashedAt
            : current.trashedVersions?.find((entry) => entry.version === version)?.trashedAt
          : undefined;

      if (version !== null && "versions" in current && !trashedAt) {
        if (!current.versions.some((entry) => entry.version === version)) {
          return yield* new InvalidAction({ reason: "Choose a listed version." });
        }

        if (current.versions.length < 2) {
          return yield* new InvalidAction({ reason: lastVersion });
        }
      }

      return yield* askForApproval(caller, {
        action: change._tag,
        target: version === null ? target : `${target}/${version}`,
        name: version === null ? name : `${name} · version ${version}`,
        input: { ...change.input, ...(trashedAt && { trashedAt }) },
        revision,
        seen:
          change._tag === "DeleteLibraryItem" && "versions" in current
            ? current.versions.map((entry) => String(entry.version))
            : [],
      });
    }),
  );
}, Effect.uninterruptible);
