import path from "node:path";

import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http";

import { chatPath } from "@fleetfrog/protocol/library/shownItem";

const AnyPageCanLoad = HttpRouter.middleware((serve) =>
  Effect.map(serve, HttpServerResponse.setHeader("access-control-allow-origin", "*")),
).layer;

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

  return Layer.merge(
    HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" }),
    chatViewer.pipe(Layer.provide(AnyPageCanLoad)),
  );
}
