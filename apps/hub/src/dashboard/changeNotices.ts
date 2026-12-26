import { Context, Effect, Latch, Layer, Schedule, Stream } from "effect";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";
import type { UserId } from "@fleetfrog/protocol/domain/user";

interface Page {
  readonly owner: UserId;
  readonly untold: Set<ChangeTopic>;
  readonly changed: Latch.Latch;
}

export class ChangeNotices extends Context.Service<
  ChangeNotices,
  {
    readonly publish: (
      owner: UserId | "everyone",
      topics: ReadonlyArray<ChangeTopic>,
    ) => Effect.Effect<void>;
    readonly watch: (owner: UserId) => Stream.Stream<ReadonlyArray<ChangeTopic>>;
  }
>()("fleetfrog/ChangeNotices") {
  static readonly layer = Layer.sync(this)(() => {
    const pages = new Set<Page>();

    const openPage = Effect.fnUntraced(function* (owner: UserId) {
      const page: Page = { owner, untold: new Set(), changed: yield* Latch.make(false) };

      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          pages.add(page);

          return page;
        }),
        () => Effect.sync(() => pages.delete(page)),
      );
    });

    const tell = ({ untold, changed }: Page) =>
      changed.await.pipe(
        Effect.andThen(
          Effect.sync(() => {
            const topics = [...untold];
            untold.clear();
            changed.closeUnsafe();

            return topics;
          }),
        ),
      );

    return {
      publish: (owner, topics) =>
        topics.length === 0
          ? Effect.void
          : Effect.sync(() => {
              for (const page of pages) {
                if (owner === "everyone" || page.owner === owner) {
                  topics.forEach((topic) => page.untold.add(topic));
                  page.changed.openUnsafe();
                }
              }
            }),
      watch: (owner) =>
        Stream.unwrap(
          openPage(owner).pipe(
            Effect.map((page) =>
              Stream.fromEffect(tell(page)).pipe(
                Stream.repeat(Schedule.spaced("1 second")),
                Stream.prepend([["repositoryLayout"] as const]),
              ),
            ),
          ),
        ),
    };
  });
}
