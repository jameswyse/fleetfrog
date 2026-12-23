import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { LibraryTrash } from "./LibraryTrash.ts";
import { RepositoryTrash } from "./RepositoryTrash.ts";

export const TrashPage = Html.component({
  name: "TrashPage",
  props: Schema.Struct({ owner: Schema.NullOr(Schema.String), admin: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { owner, admin } = h.props;
    const fleet = currentSnapshot(h.queries.fleet)?.fleet ?? null;

    return SidebarPage(h, {
      title: "Trash",
      content: [
        admin && fleet === null
          ? waitingForHub(h)
          : h.div
              .class("mx-auto w-full max-w-4xl space-y-10")
              .children(
                admin &&
                  fleet !== null &&
                  RepositoryTrash(h, { key: "repositories", props: { fleet } }),
                owner !== null && LibraryTrash(h, { key: "library", props: { owner } }),
              ),
      ],
    });
  },
});
