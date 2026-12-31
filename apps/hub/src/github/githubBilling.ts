import { DateTime, Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { callService } from "../connections/callService.ts";
import { rateLimited, unavailable } from "../connections/connectionFailure.ts";
import { deniedAccess, waitAskedFor } from "./githubApi.ts";

import type { GithubConnection } from "./githubStore.ts";

export const readBilling = Effect.fn("GithubBilling.read")(function* (
  { owner, login, token }: GithubConnection,
  since: DateTime.Utc,
) {
  const account = owner.toLowerCase() === login.toLowerCase() ? "users" : "organizations";
  const { year, month } = DateTime.toPartsUtc(since);
  const url = `https://api.github.com/${account}/${encodeURIComponent(owner)}/settings/billing/usage`;

  const response = yield* callService(
    "GitHub",
    token,
    HttpClientRequest.get(url, {
      urlParams: { year, month },
    }),
  ).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));

  if (
    (yield* deniedAccess(response)) ||
    (response.status === 404 &&
      response.headers["x-ratelimit-remaining"] !== "0" &&
      !response.headers["retry-after"])
  ) {
    return "Denied" as const;
  }

  if (response.status === 401) {
    return undefined;
  }

  if (response.status !== 200) {
    const wait = yield* waitAskedFor(response);

    return yield* wait === null
      ? unavailable("GitHub couldn't answer the billing request.")
      : rateLimited("GitHub", wait);
  }

  return response;
});
