import { Schema } from "effect";

import { Select } from "#/ui/Select.ts";
import { longestFolder } from "@fleetfrog/protocol/library/libraryItem";

import type { Html } from "effect/ui/html";

import type { LibraryCounts } from "@fleetfrog/protocol/library/libraryItem";

export const FolderChoice = Schema.Struct({ name: Schema.String, isNew: Schema.Boolean });
export type FolderChoice = typeof FolderChoice.Type;

export const noFolder: FolderChoice = { name: "", isNew: false };

export const chosenFolder = ({ name }: FolderChoice) => name.trim() || null;

export const foldersIn = (counts: typeof LibraryCounts.Type | null, project: string | null) =>
  project === null
    ? []
    : [
        ...new Set(
          counts?.flatMap((row) => (row.project === project ? (row.folder ?? []) : [])) ?? [],
        ),
      ].toSorted((left, right) => left.localeCompare(right, undefined, { numeric: true }));

const newFolder = "new";
const existing = "folder:";

export function folderField<M>(
  h: Html.H<M>,
  options: {
    readonly folders: ReadonlyArray<string>;
    readonly choice: FolderChoice;
    readonly disabled?: boolean;
    readonly onChange: (choice: FolderChoice) => M;
  },
) {
  const { folders, choice, disabled = false, onChange } = options;
  const { name, isNew } = choice;
  const offered = isNew || name === "" || folders.includes(name) ? folders : [name, ...folders];

  return h.div.key("folder").children(
    h.label.class("font-medium").children(
      "Folder",
      Select(h, {
        className: "mt-1.5 font-normal",
        element: h.select
          .attr("name", "folder")
          .value(isNew ? newFolder : name === "" ? "" : existing + name)
          .disabled(disabled)
          .on("change", ({ value }) =>
            onChange(
              value === newFolder
                ? { name: "", isNew: true }
                : { name: value.slice(existing.length), isNew: false },
            ),
          ),
        children: [
          h.option.key("none").attr("value", "").children("No folder"),
          ...offered.map((folder) =>
            h.option
              .key(existing + folder)
              .attr("value", existing + folder)
              .children(folder),
          ),
          h.option.key(newFolder).attr("value", newFolder).children("New folder…"),
        ],
      }),
    ),
    isNew &&
      h.input
        .key("name")
        .attrs({
          name: "new-folder",
          "aria-label": "New folder name",
          placeholder: "Drawings",
          required: "",
          pattern: ".*\\S.*",
          title: "Include at least one character that isn’t a space.",
          maxlength: String(longestFolder),
          autocomplete: "off",
          dir: "auto",
        })
        .value(name)
        .disabled(disabled)
        .on("input", ({ value }) => onChange({ name: value, isNew: true }))
        .class(
          "mt-2 block min-h-9 w-full rounded-md border border-line bg-canvas px-2.5 text-sm disabled:opacity-60",
        ),
  );
}
