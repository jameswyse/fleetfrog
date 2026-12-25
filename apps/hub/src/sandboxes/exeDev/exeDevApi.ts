import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { askProvider } from "../askProvider.ts";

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

const run = Effect.fn("ExeDevApi.run")(
  <Answer extends Schema.Constraint>(token: string, command: string, answer: Answer) =>
    askProvider({
      provider: "exeDev",
      key: token,
      request: HttpClientRequest.post(commands).pipe(HttpClientRequest.bodyText(command)),
      answer,
      refusals: {
        401: "exe.dev doesn't accept this token. It may be incomplete, expired or revoked, so create a new one.",
        403: () =>
          Effect.succeed(
            "exe.dev refused this token. Check that it can run ls, and that it can be used from the hub's address.",
          ),
      },
    }),
);

export const listVms = (token: string) => Effect.map(run(token, "ls", Vms), ({ vms }) => vms);

export const readSamples = (token: string, name: string) =>
  Effect.map(run(token, `stat ${name}`, Samples), ({ points }) => points ?? []);
