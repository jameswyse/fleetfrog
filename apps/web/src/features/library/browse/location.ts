import { Schema } from "effect";

import { Select } from "#/ui/Select.ts";
import { LibraryPlace, type LibraryFolders } from "@fleetfrog/protocol/library/libraryEntries";

import type { Html } from "effect/ui/html";

export const Destination = Schema.NullOr(LibraryPlace);
export type Destination = typeof Destination.Type;

export const missingDestination = (
  initialFolder: string | undefined,
  to: Destination,
  folders: LibraryFolders | null,
) =>
  initialFolder &&
  to &&
  "folder" in to &&
  !folders?.some((folder) => folder.id === to.folder && !folder.archived);

export const placeId = (place: Destination) =>
  place === null ? "" : "folder" in place ? place.folder : "project/" + place.project;

export const toPlace = (value: string): Destination =>
  !value ? null : value.startsWith("project/") ? { project: value.slice(8) } : { folder: value };

export function locations(
  folders: LibraryFolders,
  projects: readonly { id: string; name: string }[],
  exclude?: string,
) {
  const names = new Map<string, string>();
  const known = new Set<string>();
  const result = [];

  for (const folder of folders) {
    if (folder.id === exclude || folder.archived) {
      continue;
    }

    const parent = folder.parent ? names.get(folder.parent) : "";

    if (parent === undefined) {
      continue;
    }

    const name = parent ? parent + " / " + folder.name : folder.name;
    names.set(folder.id, name);

    if (folder.project && !folder.parent) {
      known.add(folder.project);
    }

    result.push({ id: folder.id, name, project: Boolean(folder.project) });
  }

  for (const { id, name } of projects) {
    if (!known.has(id)) {
      result.push({ id: "project/" + id, name, project: true });
    }
  }

  return result.toSorted(
    (a, b) => Number(b.project) - Number(a.project) || a.name.localeCompare(b.name),
  );
}

export function locationField<M>(
  h: Html.H<M>,
  options: {
    folders: LibraryFolders | null;
    projects: readonly { id: string; name: string }[];
    value: Destination;
    root: boolean;
    unsorted?: boolean;
    exclude?: string;
    onChange: (place: Destination) => M;
    disabled: boolean;
  },
) {
  const { folders, projects, value, root, exclude, onChange, disabled } = options;
  const choices = locations(folders ?? [], projects, exclude);

  const projectRoot =
    value && "project" in value
      ? folders?.find((f) => f.project === value.project && !f.parent && !f.archived)
      : undefined;

  const current = projectRoot?.id ?? placeId(value);

  return h.label.class("block font-medium").children(
    "Location",
    Select(h, {
      className: "mt-1.5 font-normal",
      element: h.select
        .attrs({ name: "location", required: root || options.unsorted ? undefined : "" })
        .value(current)
        .disabled(disabled || !folders)
        .on("change", ({ value: id }) => onChange(toPlace(id))),
      children: [
        h.option
          .key("root")
          .attr("value", "")
          .children(root ? "Top level" : options.unsorted ? "Unsorted" : "Choose a folder"),
        ...choices.map(({ id, name }) => h.option.key(id).attr("value", id).children(name)),
      ],
    }),
  );
}

export function keptAncestor(folders: LibraryFolders, id: string | undefined) {
  if (!id) {
    return null;
  }

  const byId = new Map(folders.map((f) => [f.id, f]));
  let folder = byId.get(id);

  while (folder && !folder.keepTogether && folder.parent) {
    folder = byId.get(folder.parent);
  }

  return folder?.keepTogether ? folder : null;
}

export function folderAt(folders: LibraryFolders, project: string | null, path: string) {
  let id = folders.find((f) => f.project === project && !f.parent)?.id;

  if (!id || !project) {
    return undefined;
  }

  for (const part of path.split("/").filter(Boolean)) {
    const parentId: string = id;
    id = folders.find((f) => f.parent === parentId && f.name === part)?.id;

    if (!id) {
      return undefined;
    }
  }

  return id;
}
