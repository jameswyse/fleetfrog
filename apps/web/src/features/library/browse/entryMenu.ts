import {
  Archive,
  ArchiveRestore,
  Download,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Link,
  PenLine,
  Pin,
  PinOff,
  Trash2,
  Upload,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { openInNewTab, type MenuSections } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";

import { standaloneAddress } from "../OpenItemTab.ts";
import { addressOf, downloadOf, projectFolder, type Entry, type Request } from "./entry.ts";

import type { Html } from "effect/ui/html";

export function openProject<M>(h: Html.H<M>, project: string) {
  return {
    kind: "link" as const,
    href: AppRoute.Project.href({ params: { projectId: project } }),
    label: "Open project",
    icon: Icon(h, FolderKanban),
  };
}

export function entryMenu<M>(
  h: Html.H<M>,
  entry: Entry,
  project: string | null,
  send: (request: Request) => M,
  { canDownload = true }: { readonly canDownload?: boolean } = {},
): MenuSections<M> {
  const href = addressOf(entry, project);
  const download = downloadOf(entry, { canDownload });

  const action = (name: Request["action"], label: string, icon: typeof Pin) => ({
    kind: "action" as const,
    label,
    icon: Icon(h, icon),
    onPick: send({ entry, action: name }),
    opensDialog: name === "Edit" || name === "Archive" || name === "Upload" || name === "Create",
  });

  return [
    [
      ...(entry.folder
        ? [{ kind: "link" as const, href, label: "Open folder", icon: Icon(h, FolderOpen) }]
        : []),
      ...(entry.project && projectFolder(entry) ? [openProject(h, entry.project)] : []),
      openInNewTab(
        h,
        !entry.folder || entry.folder.keepTogether ? standaloneAddress(entry.id) : href,
      ),
      action("Copy", "Copy link", Link),
      ...(download
        ? [
            {
              kind: "link" as const,
              href: download,
              label: "Download",
              icon: Icon(h, Download),
              external: true,
              download: !entry.folder,
            },
          ]
        : []),
    ],
    entry.archived
      ? [action("Restore", "Restore", ArchiveRestore)]
      : [
          action("Edit", "Edit", PenLine),
          entry.pinned ? action("Pin", "Unpin", PinOff) : action("Pin", "Pin", Pin),
          ...(entry.folder
            ? [action("Create", "New folder", FolderPlus), action("Upload", "Upload files", Upload)]
            : []),
        ],
    projectFolder(entry)
      ? []
      : [
          ...(entry.archived ? [] : [action("Archive", "Archive", Archive)]),
          { ...action("Trash", "Move to Trash", Trash2), destructive: true },
        ],
  ];
}
