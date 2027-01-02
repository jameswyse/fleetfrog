import path from "node:path";

import { Effect, Layer } from "effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";

import { chatPath } from "@fleetfrog/protocol/library/shownItem";

const AnyPageCanLoad = HttpRouter.middleware((serve) =>
  Effect.map(serve, HttpServerResponse.setHeader("access-control-allow-origin", "*")),
).layer;

function pagesNamedLikeFiles(root: string) {
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter;
      const serve = yield* HttpStaticServer.make({ root, cacheControl: "no-cache" });

      yield* router.add(
        "GET",
        "/skills/*",
        HttpServerRequest.HttpServerRequest.use((request) =>
          serve.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              request.modify({ url: "/index.html" }),
            ),
            Effect.catch(HttpServerRespondable.toResponse),
          ),
        ),
      );
    }),
  );
}

export function dashboardFiles(root: string) {
  const chatViewer = Layer.merge(
    HttpStaticServer.layer({
      root: path.join(root, "assets"),
      prefix: "/assets",
      cacheControl: "public, max-age=31536000, immutable",
    }),
    HttpStaticServer.layer({
      root: path.join(root, chatPath),
      prefix: chatPath,
      cacheControl: "no-cache",
    }),
  );

  return Layer.mergeAll(
    HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" }),
    pagesNamedLikeFiles(root),
    chatViewer.pipe(Layer.provide(AnyPageCanLoad)),
  );
}
