import {
  Context,
  Effect,
  Predicate,
  Layer,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { SessionService, channelFor, viewer } from "#/rpc/SessionService.ts";
import {
  RepositoryLayout,
  SavedRepositoryLayout,
  unsavedRepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type LayoutChange = (layout: RepositoryLayout) => RepositoryLayout | string;

const broadcast = Schema.toCodecJson(
  Schema.Struct({ owner: Schema.String, saved: SavedRepositoryLayout }),
);

const encode = Schema.encodeSync(broadcast);
const decode = Schema.decodeUnknownOption(broadcast);
const switched = "You switched accounts before this change was saved.";

const makeLayout = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const channel = yield* channelFor("fleetfrog.repositoryLayout");
  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make(unsavedRepositoryLayout.layout);
  let owner: string | null = null;
  let confirmed = unsavedRepositoryLayout;
  type Edit = { update: LayoutChange };
  const pending = new Set<Edit>();

  const refresh = () =>
    SubscriptionRef.set(
      state,
      [...pending].reduce((layout, edit) => {
        const next = edit.update(layout);

        return Predicate.isString(next) ? layout : next;
      }, confirmed.layout),
    );

  const confirm = (saved: SavedRepositoryLayout) => {
    if (saved.revision >= confirmed.revision) {
      confirmed = saved;
    }

    return refresh();
  };

  yield* session.changes.pipe(
    Stream.runForEach((current) => {
      const next = current._tag === "Unreachable" ? null : viewer(current);

      if (next !== owner) {
        owner = next;
        confirmed = unsavedRepositoryLayout;
        pending.clear();
      }

      return current._tag === "Open" || current._tag === "SignedIn"
        ? confirm(current.repositoryLayout)
        : refresh();
    }),
    Effect.forkScoped,
  );

  if (channel !== null) {
    yield* Stream.fromEventListener<MessageEvent<unknown>>(channel, "message").pipe(
      Stream.runForEach(({ data }) => {
        const result = decode(data);

        return result._tag === "Some" && result.value.owner === owner
          ? confirm(result.value.saved)
          : Effect.void;
      }),
      Effect.forkScoped,
    );
  }

  const persist = Effect.fn("RepositoryLayout.persist")(function* (
    client: DashboardClient,
    edit: Edit,
  ) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (owner === null || !pending.has(edit) || viewer(yield* session.current) !== owner) {
        return yield* Effect.fail(switched);
      }

      const { layout: base, revision: expected } = confirmed;
      const layout = edit.update(base);

      if (Predicate.isString(layout)) {
        return yield* Effect.fail(layout);
      }

      const result = yield* client.SetRepositoryLayout({ layout, revision: expected }).pipe(
        Effect.map(({ revision }) => ({ saved: { layout, revision }, conflict: false })),
        Effect.catchTag("RepositoryLayoutChanged", ({ current }) =>
          Effect.succeed({ saved: current, conflict: true }),
        ),
      );

      if (!pending.has(edit)) {
        return yield* Effect.fail(switched);
      }

      if (!result.conflict) {
        pending.delete(edit);
        yield* confirm(result.saved);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel messages only reach this origin.
        channel?.postMessage(encode({ owner, saved: result.saved }));

        return undefined;
      }

      yield* confirm(result.saved);
    }

    return yield* Effect.fail("Your layout kept changing in another tab or device. Try again.");
  });

  const change = Effect.fn("RepositoryLayout.change")(function* (update: LayoutChange) {
    return yield* hub
      .write((client) =>
        Effect.gen(function* () {
          const edit = { update };
          pending.add(edit);
          yield* refresh().pipe(
            Effect.andThen(persist(client, edit).pipe(lock.withPermits(1))),
            Effect.ensuring(Effect.suspend(() => (pending.delete(edit) ? refresh() : Effect.void))),
          );
        }),
      )
      .pipe(Effect.mapError((error) => error.message));
  });

  return { change, current: SubscriptionRef.get(state), changes: SubscriptionRef.changes(state) };
});

export class RepositoryLayoutService extends Context.Service<
  RepositoryLayoutService,
  Effect.Success<typeof makeLayout>
>()("web/RepositoryLayoutService") {
  static readonly layer = Layer.effect(this, makeLayout);
}
export class CurrentLayout extends Query.StreamService<CurrentLayout>()("web/CurrentLayout", {
  args: {},
  success: RepositoryLayout,
}) {
  static readonly layer = this.toLayer(Effect.map(RepositoryLayoutService, (s) => () => s.changes));
}
