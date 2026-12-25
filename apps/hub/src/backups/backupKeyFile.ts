import path from "node:path";

import { Effect, FileSystem, Option } from "effect";

import { HubConfig } from "../hubConfig.ts";
import { ageKeyIn, type AgeKey } from "./ageFiles.ts";

const keyFile = Effect.map(HubConfig, ({ dataDirectory }) =>
  path.join(dataDirectory, "backup-key"),
);

export const readBackupKey = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.readFileString(yield* keyFile).pipe(
    Effect.flatMap(ageKeyIn),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<AgeKey>())),
  );
});

export const saveBackupKey = Effect.fnUntraced(function* ({ secret }: AgeKey) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* keyFile;
  const unfinished = `${file}.new`;

  yield* fs.remove(unfinished, { force: true });
  yield* fs.writeFileString(unfinished, `${secret}\n`, { mode: 0o600 });
  yield* fs.rename(unfinished, file);
});
