import { Effect } from "effect";
import { HttpClientResponse } from "effect/http";

import { sandboxProviderNames, type SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { callService } from "../connections/callService.ts";
import { rateLimitedBy, tokenRejected, unavailable } from "../connections/connectionFailure.ts";

import type { Schema } from "effect";
import type { HttpClientRequest } from "effect/http";

export const askProvider = Effect.fnUntraced(function* <Answer extends Schema.Constraint>({
  provider,
  key,
  request,
  answer,
  refusals,
}: {
  readonly provider: SandboxProvider;
  readonly key: string;
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly answer: Answer;
  readonly refusals: {
    readonly 401: string;
    readonly 403: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<string>;
  };
}) {
  const name = sandboxProviderNames[provider];
  const response = yield* callService(name, key, request);

  switch (response.status) {
    case 200: {
      return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
        Effect.mapError(() => unavailable(`${name}'s answer wasn't one the hub understands.`)),
      );
    }

    case 401: {
      return yield* tokenRejected(refusals[401]);
    }

    case 403: {
      return yield* tokenRejected(yield* refusals[403](response));
    }

    case 429: {
      return yield* rateLimitedBy(name, response.headers);
    }

    default: {
      return yield* unavailable(`${name} couldn't answer (status ${response.status}).`);
    }
  }
});
