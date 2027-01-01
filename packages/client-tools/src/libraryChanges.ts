import { Array, Effect, Schema, Struct } from "effect";

import {
  LibraryRefused,
  mostSteps,
  OrganizeLibrary,
  OrganizeStep,
  SaveToLibrary,
  UndoInLibrary,
} from "@fleetfrog/protocol/library/libraryChanges";
import { Checksum, filesOf, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import { addressUnder, LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";
import { LibraryName } from "@fleetfrog/protocol/library/libraryNames";

import { invalid, invalidArguments, SaveIdReused } from "./clientFailure.ts";
import { libraryLink } from "./legacyLibrary.ts";
import { operation, requestResult } from "./operation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { LibraryFolders } from "@fleetfrog/protocol/library/libraryEntries";

const Id = SaveToLibrary.fields.save;
const optionalId = Schema.optionalKey(Id);
const Version = Schema.optionalKey(LibraryVersion.fields.version);
const fields = SaveToLibrary.fields;
const { CreateFolder, Archive, SetPageValue, SetFolder, Describe, SetIcon } = OrganizeStep.cases;

const destination = (folder?: string | null, project?: string) =>
  folder ? { folder } : project ? { project } : null;

const problem = (message: string) => invalid([{ argument: null, message }]);

const Save = Schema.Struct({
  save: Id,
  in: optionalId,
  project: optionalId,
  create: Schema.optionalKey(LibraryName),
  id: optionalId,
  version: Version,
  description: CreateFolder.fields.description,
  note: fields.note.schema,
  files: filesOf(Schema.Struct({ ...fields.files.value.fields, sha256: Checksum })),
  ...Struct.pick(fields, ["remove", "keepTogether", "opensTo", "agreed", "app", "model"]),
});

const planSave = Effect.fnUntraced(function* (input: typeof Save.Type) {
  const { in: folder, project, create, id, version, description, files, ...settings } = input;
  const place = destination(folder, project);
  const [first] = files;

  if (folder && project) {
    return yield* problem("Give either in with a folder ID or project with a project ID.");
  }

  if (id && (!version || create || place || files.length !== 1 || first.replaces)) {
    return yield* problem(
      "To update one file, give its id and version with one file. Leave out in, project, create and replaces.",
    );
  }

  if (!id && version && (!folder || create || files.some((file) => file.replaces))) {
    return yield* problem(
      "Give id and version for one file, or in and version to update paths inside a folder kept together. Leave out create and replaces.",
    );
  }

  if (description && !create && (files.length !== 1 || first.description)) {
    return yield* problem(
      "Give each file its own description, or give one description for a folder you create.",
    );
  }

  const into = create
    ? { create: { name: create, in: place, ...(description && { description }) } }
    : folder
      ? { folder, ...(version && { version }) }
      : place;

  return {
    ...settings,
    ...(into && { into }),
    files: Array.map(files, (file) => ({
      ...file,
      ...(id && version && { replaces: { id, version } }),
      ...(!create && description && { description }),
    })),
  } satisfies SaveToLibrary;
});

const suggestFolders = Effect.fnUntraced(function* (client: Client, error: LibraryRefused) {
  const { reason } = error;

  if (reason._tag !== "NeedsPlace") {
    return yield* error;
  }

  const { projects } = yield* client("ReadProjects", {}).pipe(requestResult);
  const present = new Set(reason.folders.map((folder) => folder.project));
  const empty = projects.filter(({ projectId }) => !present.has(projectId));

  return yield* new LibraryRefused({
    reason: {
      ...reason,
      folders: [
        ...reason.folders,
        ...empty.map(({ projectId, name }) => ({
          id: projectId,
          project: projectId,
          path: [name],
          description: null,
        })),
      ],
    },
  });
});

function pageWarning(folders: LibraryFolders, id: string) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  let folder = byId.get(id);

  if (folder?.project && !folder.parent) {
    return "This page can load only itself. Use library-organize to create a subfolder with keepTogether and move these files into it. A project's own folder can't be kept together.";
  }

  while (folder) {
    if (folder.keepTogether) {
      return undefined;
    }

    folder = folder.parent ? byId.get(folder.parent) : undefined;
  }

  return "This page can load only itself. To let it read the other files, ask before turning on Keep together for this folder.";
}

export const saveFiles = operation(
  "library-save",
  "destructive",
  ["save"],
  "Save finished files together. Search first. For new files give in (folder ID) or project (ID). create names a new subfolder. A new website folder opens index.html and stays together. Update one file with id + version instead, or a kept folder by path with in + version. For individual updates in a batch set replaces on each changed file. Omitted files stay. remove sends IDs to Trash. Describe the work, note what changed and name your app and model. PUT bytes to each private upload address, then repeat for links and receipt. Never save secrets.",
  Save,
  Effect.fnUntraced(function* (client, input, origin) {
    const plan = yield* planSave(input);

    const result = yield* client("SaveToLibrary", plan).pipe(
      requestResult,
      Effect.catchTags({
        Conflict: () => new SaveIdReused(),
        LibraryRefused: (error) => suggestFolders(client, error),
      }),
    );

    const { save } = result;

    if (result._tag === "Uploading") {
      return {
        receipt: { status: "SavingToLibrary", save },
        uploads: result.waiting.map((path) => ({
          path,
          address: addressUnder(origin + result.address, path),
        })),
        expiresAt: result.expiresAt,
        ...(result.similar && {
          similar: result.similar.map(({ item, title, version }) => ({
            id: item,
            name: title,
            version,
          })),
        }),
        next: result.similar
          ? "Check similar results with library-show. To update one, start a new save with id and version for a file, or in and version for a folder kept together. Otherwise PUT each file to its address and repeat this call for the saved IDs and links."
          : "PUT each file to its address. Repeat library-save with the same arguments for the saved IDs and links.",
      };
    }

    const { folder, files } = result;

    const target =
      folder && (files.length !== 1 || folder.version !== null) ? folder : (files[0] ?? folder);

    const website =
      input.files.length > 1 && input.files.some((file) => mediaTypeOf(file.path) === "text/html");

    const warning =
      website && folder && folder.version === null
        ? yield* client("LibraryFolders", {}).pipe(
            Effect.match({
              onFailure: () =>
                "Saved the page. Check Keep together in the folder settings before relying on links to the other files.",
              onSuccess: (folders) => pageWarning(folders, folder.id),
            }),
          )
        : undefined;

    return {
      receipt: { status: "SavedToLibrary", save },
      uploads: [],
      ...(target && { ...target, link: libraryLink(origin, target.id) }),
      folder,
      files: files.map((file) => ({ ...file, link: libraryLink(origin, file.id) })),
      ...(warning && { warning }),
    };
  }),
);

const actions = {
  create: "CreateFolder",
  move: "Move",
  rename: "Rename",
  describe: "Describe",
  icon: "SetIcon",
  pin: "Pin",
  settings: "SetFolder",
  page: "SetPageValue",
  archive: "Archive",
  unarchive: "Unarchive",
  trash: "Trash",
  restore: "Restore",
  restoreVersion: "RestoreVersion",
} as const satisfies Record<string, OrganizeStep["_tag"]>;

const Step = Schema.Struct({
  action: Schema.Literals(Struct.keys(actions)),
  id: Id,
  in: Schema.optionalKey(Schema.NullOr(Id)),
  project: optionalId,
  name: Schema.optionalKey(LibraryName),
  description: Schema.optionalKey(Describe.fields.description),
  icon: Schema.optionalKey(SetIcon.fields.icon),
  pinned: Schema.optionalKey(Schema.Boolean),
  ...Struct.pick(SetFolder.fields, ["opensTo", "keepTogether"]),
  ...Struct.pick(Archive.fields, ["reason", "replacement"]),
  version: Version,
  change: Schema.optionalKey(SetPageValue.fields.change),
});

const Organize = Schema.Struct({
  ...Struct.pick(OrganizeLibrary.fields, ["change", "note", "preview", "agreed"]),
  steps: Schema.optionalKey(Schema.NonEmptyArray(Step).check(Schema.isMaxLength(mostSteps))),
  undo: Schema.optionalKey(UndoInLibrary.fields.undo),
});

export const organize = operation(
  "library-organize",
  "destructive",
  ["change"],
  "Preview a tidy-up or restore before applying it. Apply the previewed steps with the same change ID, or pass a previous change ID as undo. For create give a new UUID as id. For create/move give in (folder ID), project or in:null for top level. Only set agreed with permission for a new top-level folder or enabling Keep together on an existing folder (pages can read all its files). icon takes a Lucide name, logo:name, device:name, a 64×64 PNG data URL or null for the default. opensTo takes a file ID. restore from Trash, restoreVersion from history.",
  Organize,
  Effect.fnUntraced(function* (client, { steps, undo, agreed, ...options }) {
    if (undo && !steps) {
      return yield* client("UndoInLibrary", {
        ...options,
        undo,
        ...(agreed !== undefined && { agreed }),
      }).pipe(requestResult);
    }

    if (!steps || undo) {
      return yield* problem("Give either steps or undo with a new change ID.");
    }

    const changes = yield* Effect.forEach(
      steps,
      Effect.fnUntraced(function* ({ action, in: folder, project, ...step }, index) {
        if (folder !== undefined && project) {
          return yield* problem(`Step ${index + 1} needs either in or project.`);
        }

        const place = destination(folder, project);
        const key = action === "create" ? "in" : "to";

        const input = {
          _tag: actions[action],
          ...step,
          ...((folder !== undefined || project) && { [key]: place }),
        };

        return yield* Schema.decodeUnknownEffect(OrganizeStep.cases[actions[action]], {
          onExcessProperty: "error",
        })(input).pipe(
          Effect.mapError((error) =>
            invalid(
              invalidArguments(error).problems.map(({ argument, message }) => ({
                argument: `steps.${index}.${argument === "to" ? "in" : argument}`,
                message,
              })),
            ),
          ),
        );
      }),
    );

    return yield* client("OrganizeLibrary", {
      ...options,
      steps: changes,
      ...(agreed !== undefined && { agreed }),
    }).pipe(requestResult);
  }),
);
