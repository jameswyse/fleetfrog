import { Effect, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { unavailable } from "./connectionFailure.ts";

export const requestService = (service: string, request: HttpClientRequest.HttpClientRequest) =>
  request.pipe(
    HttpClientRequest.setHeader("user-agent", "FleetFrog"),
    HttpClient.execute,
    Effect.mapError(() => unavailable(`The hub couldn't reach ${service}.`)),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provide(FetchHttpClient.layer),
  );

export const askService = (service: string, request: HttpClientRequest.HttpClientRequest) =>
  requestService(service, request.pipe(HttpClientRequest.acceptJson));

export const callService = (
  service: string,
  secret: string,
  request: HttpClientRequest.HttpClientRequest,
) => askService(service, request.pipe(HttpClientRequest.bearerToken(Redacted.make(secret))));

export const giveUpAfter20Seconds = (service: string) =>
  Effect.timeoutOrElse({
    duration: "20 seconds",
    orElse: () => Effect.fail(unavailable(`${service} took too long to answer.`)),
  });
