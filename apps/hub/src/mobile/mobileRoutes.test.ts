import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { MobileRoutes } from "./mobileRoutes.ts";
import { PhonePush } from "./notifications/applePush.ts";

test(
  "the phone routes that accept a request other than a read are the ones listed here",
  liveEffect(() =>
    Effect.gen(function* () {
      const routes: string[] = [];

      const router = Layer.effect(HttpRouter.HttpRouter)(
        Effect.map(HttpRouter.make, (made) => ({
          ...made,
          add: (method: string, path: string) =>
            Effect.sync(() => {
              routes.push(`${method} ${path}`);
            }),
        })),
      );

      yield* HttpRouter.toHttpEffect(MobileRoutes.pipe(Layer.provide(router))).pipe(Effect.asVoid);

      assert.deepEqual(routes.filter((route) => !route.startsWith("GET ")).toSorted(), [
        "POST /mobile/v1/authorize",
        "POST /mobile/v1/library/changes",
        "POST /mobile/v1/library/changes/undo",
        "POST /mobile/v1/library/items/:item/comments",
        "POST /mobile/v1/library/items/:item/comments/:comment",
        "POST /mobile/v1/library/search",
        "POST /mobile/v1/logout",
        "POST /mobile/v1/notifications",
        "POST /mobile/v1/token",
      ]);
    }).pipe(Effect.provide([TestDatabase, Layer.succeed(PhonePush)({ send: null })])),
  ),
);
