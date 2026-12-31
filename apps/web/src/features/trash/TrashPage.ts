import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";

import { repositoryQuery } from "#/rpc/fleetQuery.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { LibraryTrash } from "./LibraryTrash.ts";
import { RepositoryTrash } from "./RepositoryTrash.ts";
import { LoadingTrash } from "./trashSection.ts";

export const TrashPage = Html.component({
  name: "TrashPage",
  props: Schema.Struct({ owner: Schema.NullOr(Schema.String), admin: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fleet: {
      ...repositoryQuery,
      args: ({ props: { admin } }) => (admin ? repositoryQuery.args() : undefined),
    },
  },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { owner, admin } = h.props;
    const hub = AsyncResult.isSuccess(h.queries.fleet) ? h.queries.fleet.value : null;
    const fleet = hub?.snapshot?.fleet ?? null;
    const connecting = fleet === null && (hub === null || hub.status === "Connecting");

    return SidebarPage(h, {
      title: "Trash",
      opensAtFragment: true,
      content: [
        admin && connecting
          ? LoadingTrash(h, { key: "loading", props: { reason: "Repositories" } })
          : h.div.class("space-y-10").children(
              admin &&
                (fleet === null
                  ? waitingForHub(h, h.queries.fleet, "page", "Repositories")
                  : RepositoryTrash(h, { key: "repositories", props: { fleet } })),
              owner !== null &&
                LibraryTrash(h, {
                  key: "library",
                  props: { owner, holdsPage: !admin || fleet !== null },
                }),
            ),
      ],
    }).class("mx-auto w-full max-w-repositories wrap-anywhere");
  },
});
