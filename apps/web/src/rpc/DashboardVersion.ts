import { Effect, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

import { Hub } from "./Hub.ts";

const DashboardVersionState = Schema.Literals(["Current", "Replaced", "Incompatible"]);

const runningScript = Effect.sync(() => {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');

  return script && new URL(script.src).pathname;
});

const makeDashboardVersion = Effect.gen(function* () {
  const hub = yield* Hub;
  const http = HttpClient.retryTransient(yield* HttpClient.HttpClient, { times: 2 });

  const servedPage = http.get("/").pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
  );

  const replaced = Effect.gen(function* () {
    const script = yield* runningScript;

    return script !== null && !(yield* servedPage).includes(script);
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Couldn't check for a new version of the dashboard", error).pipe(
        Effect.as(false),
      ),
    ),
  );

  return () =>
    hub.fleet.pipe(
      Stream.map(({ status }) => status),
      Stream.changes,
      Stream.filter((status) => status === "Live" || status === "Outdated"),
      Stream.mapEffect((status) =>
        Effect.map(replaced, (isReplaced) => {
          if (!isReplaced) {
            return "Current";
          }

          return status === "Outdated" ? "Incompatible" : "Replaced";
        }),
      ),
    );
});

export class DashboardVersion extends Query.StreamService<DashboardVersion>()(
  "web/DashboardVersion",
  { args: {}, success: DashboardVersionState },
) {
  static readonly layer = this.toLayer(makeDashboardVersion);
}
