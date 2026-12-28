import { Effect, Layer, Stream } from "effect";

import { SessionService } from "#/rpc/SessionService.ts";

import { OpenPage } from "./OpenPage.ts";

export const refreshPageScripts = Layer.effectDiscard(
  Effect.gen(function* () {
    const session = yield* SessionService;

    yield* session.changes.pipe(
      Stream.filter((state) => state._tag === "SignedIn" || state._tag === "Open"),
      Stream.map((state) => state.preferences.libraryScripts),
      Stream.changes,
      Stream.drop(1),
      Stream.runForEach(() => OpenPage.invalidate()),
      Effect.forkScoped,
    );
  }),
);
