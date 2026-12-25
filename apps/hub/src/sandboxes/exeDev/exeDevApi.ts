import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { callService } from "../../connections/callService.ts";
import { rateLimitedBy, tokenRejected, unavailable } from "../../connections/connectionFailure.ts";

const commands = "https://exe.dev/exec";

const Listed = Schema.Struct({
  vm_name: Schema.String.check(Schema.isPattern(/^\w[\w.-]*$/)),
  status: Schema.String,
  allocated_cpus: Schema.optionalKey(Schema.Finite),
  memory_capacity_bytes: Schema.optionalKey(Schema.Finite),
});
export type ListedVm = typeof Listed.Type;

const Vms = Schema.Struct({ vms: Schema.Array(Listed) });

const Sample = Schema.Struct({
  timestamp: Schema.DateTimeUtcFromString,
  cpu_cores: Schema.Finite,
  cpu_nominal: Schema.Finite,
  mem_used_bytes: Schema.Finite,
  mem_total_bytes: Schema.Finite,
  fs_used_gb: Schema.Finite,
  fs_total_gb: Schema.Finite,
});

const Samples = Schema.Struct({ points: Schema.NullOr(Schema.Array(Sample)) });

const refuse = Effect.fnUntraced(function* ({
  status,
  headers,
}: HttpClientResponse.HttpClientResponse) {
  if (status === 401) {
    return yield* tokenRejected(
      "exe.dev doesn't accept this token. It may be incomplete, expired or revoked, so create a new one.",
    );
  }

  if (status === 403) {
    return yield* tokenRejected(
      "exe.dev refused this token. Check that it can run ls, and that it can be used from the hub's address.",
    );
  }

  if (status === 429) {
    return yield* rateLimitedBy("exe.dev", headers);
  }

  return yield* unavailable(`exe.dev couldn't answer (status ${status}).`);
});

const run = Effect.fn("ExeDevApi.run")(function* <Answer extends Schema.Constraint>(
  token: string,
  command: string,
  answer: Answer,
) {
  const response = yield* callService(
    "exe.dev",
    token,
    HttpClientRequest.post(commands).pipe(HttpClientRequest.bodyText(command)),
  );

  if (response.status !== 200) {
    return yield* refuse(response);
  }

  return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
    Effect.mapError(() => unavailable("exe.dev's answer wasn't one the hub understands.")),
  );
});

export const listVms = (token: string) => Effect.map(run(token, "ls", Vms), ({ vms }) => vms);

export const readSamples = (token: string, name: string) =>
  Effect.map(run(token, `stat ${name}`, Samples), ({ points }) => points ?? []);
