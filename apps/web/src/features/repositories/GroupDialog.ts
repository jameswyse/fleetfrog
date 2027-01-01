import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";

import { rowLayout } from "./renamedRepositories.ts";
import { GroupOpening } from "./repositoryGroups.ts";
import { CurrentLayout } from "./RepositoryLayoutService.ts";
import { ViewControls } from "./ViewControls.ts";

const Events = UiSchema.TaggedEnum({ Closed: {} });

export const GroupDialog = Html.component({
  name: "GroupDialog",
  props: Schema.Struct({ ...GroupOpening.fields, repositories: Schema.Array(Repository) }),
  model: Schema.Null,
  message: Events,
  events: Events,
  queries: { layout: { query: CurrentLayout, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { repositories, ...opening } = h.props;

    return AsyncResult.isSuccess(h.queries.layout)
      ? ViewControls(h, {
          key: opening.id,
          props: {
            opening,
            repositories,
            layout: rowLayout(h.queries.layout.value, repositories),
            columns: defaultGridColumns,
            machines: [],
            archived: 0,
            trashed: 0,
          },
          onEmit: {
            Closed: () => Events.Closed(),
            Applied: () => undefined,
            Previewed: () => undefined,
          },
        })
      : h.div;
  },
});
