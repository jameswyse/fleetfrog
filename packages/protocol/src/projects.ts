import { Schema } from "effect";

import { isWithin } from "./domain/cloneDestination.ts";

const Id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const Revision = Schema.Int.check(Schema.isGreaterThan(0));
const Name = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const command = { projectId: Id, commandId: Id };

const link = {
  linkId: Id,
  key: Schema.String.check(
    Schema.isPattern(/^(?:remote|root):[\s\S]+$/u),
    Schema.isMaxLength(2048),
  ),
  title: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(100))),
  purpose: Schema.Trim.check(Schema.isMaxLength(100)),
};

export const referencePatterns = {
  numericId: /^[1-9][0-9]{0,29}$/u,
  slug: /^[a-z0-9][a-z0-9_\x2d]{0,99}$/u,
  // oxlint-disable-next-line eslint/no-control-regex -- MCP clients can read the pattern without Unicode mode, so exclude both control ranges explicitly.
  path: /^(?:\/(?!\.{1,2}(?:\/|$))[^\x00-\x1f\x2f\x7f-\x9f]+)+$/u,
  site: /^(?:[a-z0-9](?:[a-z0-9\x2d]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u,
  accountId: /^[0-9]{12}$/u,
};

const numericId = Schema.String.check(Schema.isPattern(referencePatterns.numericId));
const slug = Schema.String.check(Schema.isPattern(referencePatterns.slug));

export const ProjectLocation = Schema.Struct({
  machineId: Id,
  path: Schema.String.check(Schema.isMaxLength(4096), Schema.isPattern(referencePatterns.path)),
});
export type ProjectLocation = typeof ProjectLocation.Type;

const jiraSite = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(referencePatterns.site),
);

export const ReferenceTarget = Schema.TaggedUnion({
  Folder: ProjectLocation.fields,
  JiraProject: {
    site: jiraSite,
    key: Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{0,99}$/u)),
  },
  JiraBoard: {
    site: jiraSite,
    boardId: numericId,
  },
  SentryProject: { organization: slug, projectId: numericId },
  AwsAccount: {
    accountId: Schema.String.check(Schema.isPattern(referencePatterns.accountId)),
    region: Schema.optionalKey(slug),
  },
});
export type ReferenceTarget = typeof ReferenceTarget.Type;

const reference = {
  linkId: Id,
  target: ReferenceTarget,
  label: Name,
  purpose: link.purpose,
  resource: Schema.optionalKey(Name),
  environment: Schema.optionalKey(Name),
};

export const ProjectReference = Schema.Struct({ ...reference, revision: Revision });
export type ProjectReference = typeof ProjectReference.Type;

export const ProjectCommand = Schema.TaggedUnion({
  Create: { ...command, name: Name },
  Rename: { ...command, name: Name, revision: Revision },
  Delete: { ...command, revision: Revision },
  AddReference: { ...command, ...reference },
  EditReference: { ...command, ...reference, revision: Revision },
  RemoveReference: { ...command, linkId: Id, revision: Revision },
  Link: { ...command, ...link },
  Correct: { ...command, ...link, revision: Revision },
  Unlink: { ...command, linkId: Id, revision: Revision },
});
export type ProjectCommand = typeof ProjectCommand.Type;

export const ProjectReceipt = Schema.Struct({
  ...command,
  revision: Revision,
  status: Schema.Literals(["Saved", "Unchanged", "CatchingUp"]),
});
export type ProjectReceipt = typeof ProjectReceipt.Type;

export const ProjectCopy = Schema.Struct({
  machineId: Id,
  machine: Schema.String,
  path: Schema.String,
  worktree: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  online: Schema.Boolean,
  archived: Schema.Boolean,
  observedAt: Schema.String,
});
export type ProjectCopy = typeof ProjectCopy.Type;

export const SavedLink = Schema.Struct({ ...link, revision: Revision });

export const ProjectLink = Schema.Struct({
  ...SavedLink.fields,
  copies: Schema.Array(ProjectCopy),
});
export type ProjectLink = typeof ProjectLink.Type;

export const Project = Schema.Struct({
  projectId: Id,
  name: Name,
  revision: Revision,
  links: Schema.Array(ProjectLink),
  references: Schema.Array(ProjectReference),
});
export type Project = typeof Project.Type;

export function linkedFolders(project: Project) {
  return project.references.flatMap(({ target }) =>
    target._tag === "Folder"
      ? [{ project: project.projectId, machineId: target.machineId, path: target.path }]
      : [],
  );
}

export const ProjectSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  machines: Schema.Array(Schema.Struct({ machineId: Id, label: Schema.String })),
  repositories: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
});
export type ProjectSnapshot = typeof ProjectSnapshot.Type;

const isFolderPath = Schema.is(ProjectLocation.fields.path);

export function locateProjects(snapshot: ProjectSnapshot, { machineId, path }: ProjectLocation) {
  const matches = snapshot.projects.flatMap(({ projectId, name, references, links }) => {
    const folders = references.flatMap(({ target, ...folder }) =>
      target._tag === "Folder" && target.machineId === machineId && isWithin(path, target.path)
        ? [{ ...folder, path: target.path }]
        : [],
    );

    const repositories = links.flatMap((repository) => {
      const copies = repository.copies.filter(
        (copy) =>
          copy.machineId === machineId && isFolderPath(copy.path) && isWithin(path, copy.path),
      );

      return copies.length ? [{ ...repository, copies }] : [];
    });

    return folders.length || repositories.length
      ? [{ projectId, name, folders, links: repositories }]
      : [];
  });

  return {
    machineId,
    machine: snapshot.machines.find((item) => item.machineId === machineId)?.label ?? null,
    matches,
  };
}
