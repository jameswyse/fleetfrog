import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";
import { LibraryFolderRename } from "@fleetfrog/protocol/library/libraryItem";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { renamedFolders } from "./folders/renamedFolders.ts";

export const ListedLibrary = Schema.Struct({
  overview: AppRoute.subset(["Library"]),
  text: SearchText,
});
type ListedLibrary = typeof ListedLibrary.Type;

const Message = UiSchema.TaggedEnum({
  Renamed: LibraryFolderRename.fields,
  Searched: { text: SearchText },
  Moved: {},
});

export const { Searched } = Message;

const unsearched: ListedLibrary = { overview: AppRoute.Library(), text: noText };

const listedAt = (route: AppRoute, listed: ListedLibrary): ListedLibrary =>
  route._tag === "Library" ? { ...listed, overview: route } : listed;

export const OpenLibraryList = Component.define({
  name: "OpenLibraryList",
  props: Schema.Struct({ route: AppRoute }),
  model: ListedLibrary,
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched", "Renamed"] },
}).make({
  init: ({ props }) => listedAt(props.route, unsearched),
  onPropsChange: () => Message.Moved(),
  update: {
    Searched: ($, { text }) => $.evolve({ text }),
    Renamed: ($, { project, folder, name }) => {
      const { overview } = $.model;
      const { search } = overview;

      if (!search.folders || search.projects?.length !== 1 || search.projects[0] !== project) {
        return $.model;
      }

      const folders = renamedFolders(search.folders, folder, name);

      return $.evolve({ overview: { ...overview, search: { ...search, folders } } });
    },
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
  },
});
