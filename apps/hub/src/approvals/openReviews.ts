import { Context, Effect, Layer } from "effect";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const trackReviews = () => {
  const open = new Set<{ owner: UserId; id: string }>();

  return {
    includes: (owner: UserId, id: string) =>
      Array.from(open).some((review) => review.owner === owner && review.id === id),
    watch: (owner: UserId, id: string) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const review = { owner, id };
          open.add(review);

          return review;
        }),
        (review) => Effect.sync(() => open.delete(review)),
      ),
  };
};

export class OpenReviews extends Context.Service<OpenReviews, ReturnType<typeof trackReviews>>()(
  "fleetfrog/OpenReviews",
) {
  static readonly layer = Layer.sync(this, trackReviews);
}
