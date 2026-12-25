import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { imageRoute } from "../images/imageRoute.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { changeMethods } from "./changeMethods.ts";
import { linkRoutes } from "./linkRoutes.ts";
import { oidcRoutes } from "./oidcRoutes.ts";
import { passwordSignIn } from "./passwordSignIn.ts";
import { ProviderIconStore } from "./providerIconStore.ts";
import { sessionRoutes } from "./sessionRoutes.ts";
import { setUp } from "./setUp.ts";
import { tailscaleSignIn } from "./tailscaleSignIn.ts";
import { UserStore } from "./userStore.ts";

const avatars = imageRoute("/avatars", (id) => UserStore.use((store) => store.findAvatar(id)));

const providerIcon = HttpRouter.add(
  "GET",
  "/auth/provider-icon/:id",
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.params;

    const icon =
      id === undefined ? Option.none() : yield* ProviderIconStore.use((store) => store.find(id));

    return Option.match(icon, {
      onNone: () => HttpServerResponse.text("No such icon.", { status: 404 }),
      onSome: ({ mediaType, data }) =>
        HttpServerResponse.uint8Array(data, {
          contentType: mediaType,
          headers: {
            "cache-control": "public, max-age=31536000, immutable",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "x-content-type-options": "nosniff",
          },
        }),
    });
  }).pipe(httpStorage),
);

export const AuthRoutes = Layer.mergeAll(
  sessionRoutes,
  setUp,
  passwordSignIn,
  tailscaleSignIn,
  changeMethods,
  oidcRoutes,
  linkRoutes,
  providerIcon,
  avatars,
);
