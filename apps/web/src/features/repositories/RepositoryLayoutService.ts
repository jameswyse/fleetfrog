import {
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { Query } from "effect/ui";

import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { SessionService, channelFor, viewer } from "#/rpc/SessionService.ts";
import {
  RepositoryLayout,
  SavedRepositoryLayout,
  unsavedRepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type LayoutChange = (
  layout: RepositoryLayout,
) => RepositoryLayout | WriteRejected<"MissingGroup" | "DuplicateName" | "EmptyName">;

const broadcast = Schema.toCodecJson(
  Schema.Struct({ owner: Schema.String, saved: SavedRepositoryLayout }),
);

const encode = Schema.encodeSync(broadcast);
const decode = Schema.decodeUnknownOption(broadcast);

interface Edit {
  readonly update: LayoutChange;
}

interface State {
  readonly owner: string | null;
  readonly saved: SavedRepositoryLayout;
  readonly edits: ReadonlyArray<Edit>;
}

const nobody: State = { owner: null, saved: unsavedRepositoryLayout, edits: [] };

function shown({ saved, edits }: State) {
  return edits.reduce((layout, { update }) => {
    const next = update(layout);

    return next instanceof WriteRejected ? layout : next;
  }, saved.layout);
}

function confirm(state: State, saved: SavedRepositoryLayout): State {
  return saved.revision >= state.saved.revision ? { ...state, saved } : state;
}

function forget(state: State, edit: Edit): State {
  return { ...state, edits: state.edits.filter((other) => other !== edit) };
}

const makeLayout = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const channel = yield* channelFor("fleetfrog.repositoryLayout");
  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make(nobody);

  yield* session.changes.pipe(
    Stream.runForEach((current) =>
      SubscriptionRef.update(state, (previous) => {
        const owner = current._tag === "Unreachable" ? null : viewer(current);
        const next = owner === previous.owner ? previous : { ...nobody, owner };

        return current._tag === "Open" || current._tag === "SignedIn"
          ? confirm(next, current.repositoryLayout)
          : next;
      }),
    ),
    Effect.forkScoped,
  );

  if (channel !== null) {
    yield* Stream.fromEventListener<MessageEvent<unknown>>(channel, "message").pipe(
      Stream.map(({ data }) => decode(data)),
      Stream.filter(Option.isSome),
      Stream.runForEach(({ value: { owner, saved } }) =>
        SubscriptionRef.update(state, (current) =>
          current.owner === owner ? confirm(current, saved) : current,
        ),
      ),
      Effect.forkScoped,
    );
  }

  const updateWhilePending = (edit: Edit, next: (state: State) => State) =>
    SubscriptionRef.modify(state, (current) =>
      current.edits.includes(edit) ? [true, next(current)] : [false, current],
    ).pipe(
      Effect.filterOrFail(
        (pending) => pending,
        () => new WriteRejected("ViewerChanged"),
      ),
    );

  const persist = Effect.fn("RepositoryLayout.persist")(
    function* (client: DashboardClient, edit: Edit) {
      const { owner, saved, edits } = yield* SubscriptionRef.get(state);

      if (owner === null || !edits.includes(edit) || viewer(yield* session.current) !== owner) {
        return yield* new WriteRejected("ViewerChanged");
      }

      const layout = edit.update(saved.layout);

      if (layout instanceof WriteRejected) {
        return yield* layout;
      }

      const { revision } = yield* client
        .SetRepositoryLayout({ layout, revision: saved.revision })
        .pipe(
          Effect.tapErrorTag("RepositoryLayoutChanged", ({ current: newer }) =>
            updateWhilePending(edit, (current) => confirm(current, newer)),
          ),
        );

      const written = { layout, revision };

      yield* updateWhilePending(edit, (current) => forget(confirm(current, written), edit));

      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel messages only reach this origin.
      channel?.postMessage(encode({ owner, saved: written }));

      return undefined;
    },
    Effect.retry({ times: 4, while: Predicate.isTagged("RepositoryLayoutChanged") }),
    Effect.catchTag("RepositoryLayoutChanged", () => Effect.fail(new WriteRejected("LayoutBusy"))),
    lock.withPermits(1),
    Effect.asVoid,
  );

  const change = Effect.fn("RepositoryLayout.change")(function* (update: LayoutChange) {
    const edit = { update };

    return yield* hub.write((client) =>
      SubscriptionRef.update(state, (current) => ({
        ...current,
        edits: [...current.edits, edit],
      })).pipe(
        Effect.andThen(persist(client, edit)),
        Effect.onError(() => SubscriptionRef.update(state, (current) => forget(current, edit))),
      ),
    );
  });

  return {
    change,
    current: Effect.map(SubscriptionRef.get(state), shown),
    changes: SubscriptionRef.changes(state).pipe(Stream.map(shown), Stream.changes),
  };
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
