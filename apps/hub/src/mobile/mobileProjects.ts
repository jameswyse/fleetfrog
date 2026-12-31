import { createHash } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { githubReadingsByTime } from "@fleetfrog/protocol/domain/github";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { repositoryTarget, serviceTarget } from "@fleetfrog/protocol/domain/projectDestinations";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { transaction } from "../persistence/transaction.ts";
import { listProjects } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { projectAccess } from "../projects/recordAccess.ts";
import { repositoryCopies } from "../projects/repositoryCopies.ts";
import { problemPage } from "./mobileProblems.ts";

import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const pageNumber = Schema.optionalKey(
  Schema.FiniteFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 1000000 })),
);

export const projectPath = HttpRouter.schemaPathParams(Schema.Struct({ projectId: ProjectId }));
const machinePath = HttpRouter.schemaPathParams(Schema.Struct({ machineId: MachineId }));
const pageQuery = HttpServerRequest.schemaSearchParams(Schema.Struct({ page: pageNumber }));

const problemsQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    page: pageNumber,
    status: Schema.optionalKey(Schema.Literals(["all", "open", "fixed", "dismissed"])),
  }),
);

export const readProject = Effect.fnUntraced(function* (projectId: string) {
  yield* ProjectStore.use((store) => store.requireReady);
  const { owner } = yield* projectAccess(projectId, "read");
  const [project] = yield* listProjects(owner, projectId);

  if (!project) {
    return yield* new Denied();
  }

  return project;
}, transaction);

export const projectProblems = (kind: "problems" | "workarounds") =>
  Effect.gen(function* () {
    const path = yield* projectPath.pipe(Effect.option);
    const query = yield* problemsQuery.pipe(Effect.option);

    if (Option.isNone(path) || Option.isNone(query)) {
      return null;
    }

    const { rows, total } = yield* problemPage(
      path.value.projectId,
      kind === "workarounds" ? "workarounds" : (query.value.status ?? "all"),
      query.value.page ?? 0,
    );

    return { rows, total };
  });

export function copyId(machine: string, path: string) {
  return createHash("sha256")
    .update(JSON.stringify([machine, path]))
    .digest("base64url");
}

function repositoryUrl(key: string) {
  const target = repositoryTarget(key);

  return target
    ? "https://" + target.host + "/" + target.path.split("/").map(encodeURIComponent).join("/")
    : null;
}

export function defaultBranches(fleet: Fleet) {
  const sources = new Map<string, Fleet["repositories"][number]>(
    [...fleet.archive, ...fleet.repositories].map((repo) => [repo.key, repo]),
  );

  return (key: string) => {
    const source = sources.get(key);

    return source ? (githubReadingsByTime(source.checkouts).at(-1)?.defaultBranch ?? null) : null;
  };
}

export function repositoryLabel(key: string, title: string | undefined, label: string | undefined) {
  return title || label || key;
}

export const repositories = (scope: "machine" | "project") =>
  Effect.gen(function* () {
    const query = yield* pageQuery.pipe(Effect.option);

    if (Option.isNone(query)) {
      return null;
    }

    const { role } = yield* CurrentCaller;
    const fleet = yield* FleetFeed.use((feed) => feed.current(role));
    const directory = repositoryCopies(fleet);
    const defaultBranch = defaultBranches(fleet);

    const select = Effect.gen(function* () {
      if (scope === "project") {
        const path = yield* projectPath.pipe(Effect.option);

        if (Option.isNone(path)) {
          return null;
        }

        const project = yield* readProject(path.value.projectId);

        return project.links.map(({ key, title, purpose }) => ({
          key,
          purpose,
          label: repositoryLabel(key, title, directory.get(key)?.label),
          copies: directory.get(key)?.copies ?? [],
        }));
      }

      const path = yield* machinePath.pipe(Effect.option);

      if (Option.isNone(path) || !fleet.machines.some(({ id }) => id === path.value.machineId)) {
        return null;
      }

      return [...directory.values()].flatMap(({ key, label, copies }) => {
        const local = copies.filter(({ machineId }) => machineId === path.value.machineId);

        return local.length ? [{ key, label, copies: local }] : [];
      });
    });

    const all = yield* select;

    if (!all) {
      return null;
    }

    all.sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
    const start = (query.value.page ?? 0) * localWorkPageSize;

    return {
      total: all.length,
      rows: all.slice(start, start + localWorkPageSize).map(({ key, copies, ...link }) => ({
        repository: key,
        ...link,
        url: repositoryUrl(key),
        defaultBranch: defaultBranch(key),
        copies: copies.map(
          ({
            machineId,
            machine,
            online,
            branch,
            path,
            archived,
            unavailable,
            observedAt,
            state,
          }) => ({
            id: copyId(machineId, path),
            machineId,
            machine,
            online,
            branch,
            path,
            archived,
            unavailable: unavailable ?? false,
            observedAt,
            dirty: state ? state.uncommitted > 0 : null,
            ahead: state?.ahead ?? null,
            behind: state?.behind ?? null,
            conflicts: state?.conflicts ?? null,
          }),
        ),
      })),
    };
  });

export function projectLinks(project: SavedProject) {
  return project.references.map(({ linkId, label, purpose, target }) => ({
    id: linkId,
    label,
    detail: purpose,
    url: target._tag === "Folder" ? null : serviceTarget(target).href,
  }));
}
