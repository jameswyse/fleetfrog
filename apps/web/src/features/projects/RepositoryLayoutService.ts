import { Context, Effect, Layer, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import { Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { SessionService, channelFor, viewer } from "#/rpc/SessionService.ts";
import {
  ProjectLayout,
  SavedProjectLayout,
  unsavedProjectLayout,
} from "@fleetfrog/protocol/domain/projectLayout";

type LayoutChange = (layout: ProjectLayout) => ProjectLayout;

const broadcast = Schema.toCodecJson(
  Schema.Struct({ owner: Schema.String, saved: SavedProjectLayout }),
);

const encode = Schema.encodeSync(broadcast);
const decode = Schema.decodeUnknownOption(broadcast);
const switched = "You switched accounts before this change was saved.";

const makeLayout = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const channel = yield* channelFor("fleetfrog.projectLayout");
  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make(unsavedProjectLayout.layout);
  let owner: string | null = null;
  let confirmed = unsavedProjectLayout;
  type Edit = { update: LayoutChange };
  const pending = new Set<Edit>();

  const refresh = () =>
    SubscriptionRef.set(
      state,
      [...pending].reduce((layout, edit) => edit.update(layout), confirmed.layout),
    );

  const confirm = (saved: SavedProjectLayout) => {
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
        confirmed = unsavedProjectLayout;
        pending.clear();
      }

      return current._tag === "Open" || current._tag === "SignedIn"
        ? confirm(current.projectLayout)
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

  const persist = Effect.fn("RepositoryLayout.persist")(function* (edit: Edit) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (owner === null || !pending.has(edit) || viewer(yield* session.current) !== owner) {
        return yield* Effect.fail(switched);
      }

      const { layout: base, revision: expected } = confirmed;
      const layout = edit.update(base);

      const result = yield* hub.request((client) =>
        client.SetProjectLayout({ layout, revision: expected }).pipe(
          Effect.map(({ revision }) => ({ saved: { layout, revision }, conflict: false })),
          Effect.catchTag("ProjectLayoutChanged", ({ current }) =>
            Effect.succeed({ saved: current, conflict: true }),
          ),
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
    const edit = { update };
    pending.add(edit);
    yield* refresh().pipe(
      Effect.andThen(persist(edit).pipe(lock.withPermits(1))),
      Effect.ensuring(Effect.suspend(() => (pending.delete(edit) ? refresh() : Effect.void))),
    );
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
  success: ProjectLayout,
}) {
  static readonly layer = this.toLayer(Effect.map(RepositoryLayoutService, (s) => () => s.changes));
}
