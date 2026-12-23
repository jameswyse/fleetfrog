import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { LibraryOverview } from "../../library/LibraryOverview.ts";
import { LibraryPatch } from "../../library/libraryView.ts";
import { noText } from "../../sessions/sessionList.ts";
import { SearchText } from "../../sessions/sessionQueries.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

export const ProjectLibrary = Html.component({
  name: "ProjectLibrary",
  props: Schema.Struct({ owner: Schema.String, route: AppRoute.subset(["Project"]) }),
  model: Schema.Struct({ text: SearchText }),
  message: Message,
}).make({
  init: () => ({ text: noText }),
  update: {
    Searched: ($, { text }) => $.evolve({ text }),
    Narrowed: ($, { search: { projects: _, ...search } }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop)),
  },
  view: (h, { text }) => {
    const { owner, route } = h.props;
    const { type, machines, period, from, to } = route.search;

    return LibraryOverview(h, {
      key: "items",
      props: {
        owner,
        overview: AppRoute.Library({
          search: {
            ...(type && { type }),
            ...(machines && { machines }),
            ...(period && { period }),
            ...(from && { from }),
            ...(to && { to }),
          },
        }),
        shown: true,
        text,
        project: route.params.projectId,
      },
      onEmit: (event) => event,
    });
  },
});
