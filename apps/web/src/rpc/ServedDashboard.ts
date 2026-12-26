import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

const runningScript = Effect.sync(() => {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');

  return script && new URL(script.src).pathname;
});

const makeServedDashboard = Effect.gen(function* () {
  const http = HttpClient.retryTransient(yield* HttpClient.HttpClient, { times: 2 });

  const servedPage = http.get("/").pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
  );

  return {
    isReplaced: Effect.gen(function* () {
      const script = yield* runningScript;

      return script !== null && !(yield* servedPage).includes(script);
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Couldn't check for a new version of the dashboard", error).pipe(
          Effect.as(false),
        ),
      ),
      Effect.withSpan("ServedDashboard.isReplaced"),
    ),
  };
});

export class ServedDashboard extends Context.Service<
  ServedDashboard,
  Effect.Success<typeof makeServedDashboard>
>()("web/ServedDashboard") {
  static readonly layer = Layer.effect(this, makeServedDashboard).pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}
