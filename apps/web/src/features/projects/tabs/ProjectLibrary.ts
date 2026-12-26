import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { LibraryPatch } from "../../library/libraryFilters.ts";
import { LibraryOverview } from "../../library/LibraryOverview.ts";
import { SearchText } from "../../sessions/sessionQueries.ts";
import { listedIn, OpenProjectList, projectLibrary, Searched } from "../OpenProjectList.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

export const ProjectLibrary = Html.component({
  name: "ProjectLibrary",
  props: Schema.Struct({ owner: Schema.String, route: AppRoute.subset(["Project"]) }),
  model: Schema.Null,
  message: Message,
  reads: { open: OpenProjectList },
}).make({
  init: () => null,
  update: {
    Searched: ($, { text }) => $.send(OpenProjectList, Searched({ text })),
    Narrowed: ($, { search: { projects: _, ...search } }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop)),
  },
  view: (h) => {
    const { owner, route } = h.props;
    const project = route.params.projectId;

    return LibraryOverview(h, {
      key: "items",
      props: {
        owner,
        overview: projectLibrary(route),
        shown: true,
        text: listedIn(project, "library", h.reads.open).text,
        project,
      },
      onEmit: (event) => event,
    });
  },
});
