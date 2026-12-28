import * as Domain from "@alchemy.run/domain";
import { Effect, Equal, Schema } from "effect";

import { AdmissionRevision } from "../AdmissionRevision.context.ts";
import { AddReference, ReferenceAdded } from "./AddReference.command.ts";
import { CorrectRepository, RepositoryCorrected } from "./CorrectRepository.command.ts";
import { CreateProject, ProjectCreated } from "./CreateProject.command.ts";
import { DeleteProject, ProjectDeleted } from "./DeleteProject.command.ts";
import { DuplicateLink } from "./DuplicateLink.rejection.ts";
import { EditReference, ReferenceEdited } from "./EditReference.command.ts";
import { LinkMissing } from "./LinkMissing.rejection.ts";
import { LinkRepository, RepositoryLinked } from "./LinkRepository.command.ts";
import { OrderServices, ServicesOrdered } from "./OrderServices.command.ts";
import { projectKey } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { RemoveReference, ReferenceRemoved } from "./RemoveReference.command.ts";
import { RenameProject, ProjectRenamed } from "./RenameProject.command.ts";
import { RevisionConflict } from "./RevisionConflict.rejection.ts";
import { SavedProject, type Reference } from "./SavedProject.ts";
import { UnlinkRepository, RepositoryUnlinked } from "./UnlinkRepository.command.ts";

const State = Schema.Union([Schema.Null, SavedProject, Schema.Literal("deleted")]);
type State = typeof State.Type;
type Fact =
  | ProjectCreated
  | ProjectRenamed
  | ProjectDeleted
  | RepositoryLinked
  | RepositoryCorrected
  | RepositoryUnlinked
  | ReferenceAdded
  | ReferenceEdited
  | ReferenceRemoved
  | ServicesOrdered;

function used(project: SavedProject, id: string) {
  return (
    project.links.some((link) => link.linkId === id) ||
    project.references.some((reference) => reference.linkId === id) ||
    project.retired.includes(id)
  );
}

function duplicateReference(project: SavedProject, ref: typeof Reference.Type) {
  return project.references.find(
    (reference) =>
      reference.linkId !== ref.linkId &&
      Equal.equals(reference.target, ref.target) &&
      reference.resource === ref.resource &&
      reference.environment === ref.environment,
  );
}

function checkRevision(
  item: { readonly revision: number } | undefined,
  linkId: string,
  expected: number,
) {
  if (!item) {
    return new LinkMissing({ linkId });
  }

  if (item.revision !== expected) {
    return new RevisionConflict({ expected, actual: item.revision });
  }

  return null;
}

const requireAdmission = Effect.fnUntraced(function* (project: SavedProject) {
  if (project.revision !== (yield* AdmissionRevision)) {
    return yield* new ProjectNotVisible({ projectId: project.projectId });
  }

  return undefined;
});

export function evolveProject(
  project: State,
  event: Fact,
  { seq: revision }: Pick<Domain.Aggregate.Envelope, "seq">,
): State {
  if (event._tag === "ProjectDeleted") {
    return "deleted";
  }

  if (event._tag === "ProjectCreated") {
    return {
      projectId: event.projectId,
      name: event.name,
      revision,
      links: [],
      references: [],
      retired: [],
    };
  }

  if (!project || project === "deleted") {
    return project;
  }

  const next = { ...project, revision };

  switch (event._tag) {
    case "ProjectRenamed":
      return { ...next, name: event.name };
    case "RepositoryLinked":
      return {
        ...next,
        links: [...project.links, { ...event.link, revision }],
      };
    case "RepositoryCorrected":
      return {
        ...next,
        links: project.links.map((link) =>
          link.linkId === event.link.linkId ? { ...event.link, revision } : link,
        ),
      };
    case "RepositoryUnlinked":
      return {
        ...next,
        links: project.links.filter((link) => link.linkId !== event.linkId),
        retired: [...project.retired, event.linkId],
      };
    case "ReferenceAdded":
      return {
        ...next,
        references: [...project.references, { ...event.reference, revision }],
      };

    case "ReferenceEdited": {
      const ref = { ...event.reference, revision };

      return {
        ...next,
        references: project.references.map((reference) =>
          reference.linkId === ref.linkId ? ref : reference,
        ),
      };
    }

    case "ServicesOrdered": {
      const positions = new Map(event.linkIds.map((linkId, index) => [linkId, index]));

      const rank = (reference: typeof Reference.Type) =>
        positions.get(reference.linkId) ?? positions.size;

      const services = project.references
        .filter((ref) => ref.target._tag !== "Folder")
        .toSorted((a, b) => rank(a) - rank(b));

      let index = 0;

      return {
        ...next,
        references: project.references.map((ref) =>
          ref.target._tag === "Folder" ? ref : (services[index++] ?? ref),
        ),
      };
    }

    case "ReferenceRemoved":
      return {
        ...next,
        references: project.references.filter((reference) => reference.linkId !== event.linkId),
        retired: [...project.retired, event.linkId],
      };

    default: {
      const exhaustive: never = event;

      return exhaustive;
    }
  }
}

export class Project extends Domain.Aggregate("Project", {
  id: Schema.String,
  state: State,
  initial: null,
  commands: [
    CreateProject,
    RenameProject,
    DeleteProject,
    LinkRepository,
    CorrectRepository,
    UnlinkRepository,
    AddReference,
    EditReference,
    RemoveReference,
    OrderServices,
  ],
  keyOf: ({ owner, projectId }) => projectKey(owner, projectId),
  decide: {
    CreateProject: (project, { owner, projectId, name }, { version }) => {
      if (project === "deleted" || (project === null && version > 0)) {
        return new ProjectMissing({ projectId });
      }

      return project === null ? [new ProjectCreated({ owner, projectId, name })] : [];
    },
    RenameProject: Effect.fnUntraced(function* (project, { owner, projectId, revision, name }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      return project.revision === revision
        ? [new ProjectRenamed({ owner, projectId, name })]
        : yield* new RevisionConflict({ expected: revision, actual: project.revision });
    }),
    DeleteProject: Effect.fnUntraced(function* (
      project,
      { owner, projectId, revision },
      { version },
    ) {
      if (!project || project === "deleted") {
        return version > 0 && revision === version - 1
          ? []
          : yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      return project.revision === revision
        ? [new ProjectDeleted({ owner, projectId })]
        : yield* new RevisionConflict({ expected: revision, actual: project.revision });
    }),
    LinkRepository: Effect.fnUntraced(function* (project, { owner, projectId, link }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      if (used(project, link.linkId) || project.links.some((other) => other.key === link.key)) {
        return [];
      }

      yield* requireAdmission(project);

      return [new RepositoryLinked({ owner, projectId, link })];
    }),
    CorrectRepository: Effect.fnUntraced(function* (project, { owner, projectId, link, revision }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      const current = project.links.find((other) => other.linkId === link.linkId);
      const error = checkRevision(current, link.linkId, revision);

      if (error) {
        return yield* error;
      }

      const duplicate = project.links.find(
        (other) => other.linkId !== link.linkId && other.key === link.key,
      );

      if (duplicate) {
        return yield* new DuplicateLink({ linkId: duplicate.linkId });
      }

      const corrected =
        link.title === undefined && current?.title !== undefined
          ? { ...link, title: current.title }
          : link;

      return [new RepositoryCorrected({ owner, projectId, link: corrected })];
    }),
    UnlinkRepository: Effect.fnUntraced(function* (
      project,
      { owner, projectId, linkId, revision },
    ) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      const error = checkRevision(
        project.links.find((link) => link.linkId === linkId),
        linkId,
        revision,
      );

      if (error) {
        return yield* error;
      }

      return [new RepositoryUnlinked({ owner, projectId, linkId })];
    }),
    OrderServices: Effect.fnUntraced(function* (project, { owner, projectId, revision, linkIds }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      if (project.revision !== revision) {
        return yield* new RevisionConflict({ expected: revision, actual: project.revision });
      }

      const services = project.references
        .filter((ref) => ref.target._tag !== "Folder")
        .map((ref) => ref.linkId);

      const remaining = new Set(services);

      for (const linkId of linkIds) {
        if (!remaining.delete(linkId)) {
          return yield* services.includes(linkId)
            ? new DuplicateLink({ linkId })
            : new LinkMissing({ linkId });
        }
      }

      return linkIds.every((id, index) => services[index] === id)
        ? []
        : [new ServicesOrdered({ owner, projectId, linkIds })];
    }),
    RemoveReference: Effect.fnUntraced(function* (project, { owner, projectId, linkId, revision }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      const error = checkRevision(
        project.references.find((link) => link.linkId === linkId),
        linkId,
        revision,
      );

      if (error) {
        return yield* error;
      }

      return [new ReferenceRemoved({ owner, projectId, linkId })];
    }),
    AddReference: Effect.fnUntraced(function* (project, { owner, projectId, reference }) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      if (used(project, reference.linkId) || duplicateReference(project, reference)) {
        return [];
      }

      yield* requireAdmission(project);

      return [new ReferenceAdded({ owner, projectId, reference })];
    }),
    EditReference: Effect.fnUntraced(function* (
      project,
      { owner, projectId, reference, revision },
    ) {
      if (!project || project === "deleted") {
        return yield* new ProjectMissing({ projectId });
      }

      yield* requireAdmission(project);

      const error = checkRevision(
        project.references.find((other) => other.linkId === reference.linkId),
        reference.linkId,
        revision,
      );

      if (error) {
        return yield* error;
      }

      const duplicate = duplicateReference(project, reference);

      if (duplicate) {
        return yield* new DuplicateLink({ linkId: duplicate.linkId });
      }

      return [new ReferenceEdited({ owner, projectId, reference })];
    }),
  },
  evolve: {
    ProjectCreated: evolveProject,
    ProjectRenamed: evolveProject,
    ProjectDeleted: evolveProject,
    RepositoryLinked: evolveProject,
    RepositoryCorrected: evolveProject,
    RepositoryUnlinked: evolveProject,
    ReferenceAdded: evolveProject,
    ReferenceEdited: evolveProject,
    ReferenceRemoved: evolveProject,
    ServicesOrdered: evolveProject,
  },
  invariants: {
    UniqueRepositoryKeys: (project) =>
      !project ||
      project === "deleted" ||
      project.links.every(
        (link, index) => project.links.findIndex((other) => other.key === link.key) === index,
      ),
    RetiredLinksStayRemoved: (project) =>
      !project ||
      project === "deleted" ||
      project.retired.every(
        (id) =>
          !project.links.some((link) => link.linkId === id) &&
          !project.references.some((reference) => reference.linkId === id),
      ),
  },
  transitions: {
    DeletionIsFinal: ({ before, after }) => before !== "deleted" || after === "deleted",
  },
}) {}
