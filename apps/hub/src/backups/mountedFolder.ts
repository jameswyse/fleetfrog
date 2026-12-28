import { fork, type ChildProcess } from "node:child_process";

import { Effect, Option, Stream } from "effect";

import { BucketFailure } from "./bucketFailure.ts";

import type { BackupVolume } from "@fleetfrog/protocol/domain/backup";

export interface FolderLocation {
  readonly directory: string;
  readonly mounts: string;
}

export type FolderCommand =
  | ({ kind: "open"; expected: string | null } & FolderLocation)
  | { kind: "write"; bytes: Uint8Array }
  | { kind: "seal" }
  | { kind: "present"; key: string; stamp: string }
  | { kind: "publish"; key: string }
  | { kind: "read" }
  | { kind: "remove"; key: string; stamp: string };

export interface FolderReply {
  pin?: BackupVolume;
  bytes?: Uint8Array;
  sent?: number;
  stamp?: string;
  present?: boolean;
  error?: string;
}

const unavailable = (message = "Reconnect the drive, then try again.") =>
  new BucketFailure({ message, passing: false });

const workerUrl = new URL(
  import.meta.url.endsWith(".ts") ? "./folderWorker.ts" : "./backups/folderWorker.mjs",
  import.meta.url,
);

export function mountedFolder(
  location: FolderLocation = { directory: "/backups", mounts: "/proc/self/mountinfo" },
  patience = 60_000,
) {
  let active: ChildProcess | undefined;

  const start = Effect.try({
    try: () => {
      if (active) {
        throw unavailable();
      }

      const child = fork(workerUrl, [], {
        serialization: "advanced",
        execArgv: [],
        env: {},
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });

      active = child;
      child.unref();
      child.on("error", () => {
        if (child.pid === undefined && active === child) {
          active = undefined;
        } else {
          child.kill("SIGKILL");
        }
      });
      child.once("exit", () => {
        active = undefined;
      });

      return child;
    },
    catch: () => unavailable("The backup folder is busy. Try again later."),
  });

  const connect = Effect.fnUntraced(function* (expected: string | null) {
    const child = yield* Effect.acquireRelease(start, (worker) =>
      Effect.callback<void>((resume) => {
        if (active !== worker) {
          resume(Effect.void);

          return;
        }

        worker.once("exit", () => resume(Effect.void));

        if (worker.connected) {
          worker.disconnect();
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: Math.min(patience, 2_000),
          orElse: () =>
            Effect.sync(() => {
              if (active === worker) {
                worker.kill("SIGKILL");
              }
            }),
        }),
      ),
    );

    const ask = (command: FolderCommand) =>
      Effect.callback<FolderReply, BucketFailure>((resume) => {
        const controller = new AbortController();

        const done = (reply: FolderReply) => {
          controller.abort();
          resume(reply.error ? Effect.fail(unavailable(reply.error)) : Effect.succeed(reply));
        };

        const failed = () => done({ error: "Reconnect the drive, then try again." });

        const cleanup = () => {
          child.off("message", done);
          child.off("exit", failed);
          child.off("error", failed);
        };

        controller.signal.addEventListener("abort", cleanup);

        if (!child.connected) {
          failed();

          return Effect.void;
        }

        child.once("message", done);
        child.once("exit", failed);
        child.once("error", failed);
        child.send(command, (error) => {
          if (error) {
            failed();
          }
        });

        return Effect.sync(cleanup);
      }).pipe(
        Effect.timeoutOrElse({
          duration: patience,
          orElse: () =>
            Effect.fail(unavailable("The drive stopped responding. Reconnect it, then try again.")),
        }),
      );

    const { pin } = yield* ask({ kind: "open", ...location, expected });

    if (!pin) {
      return yield* unavailable();
    }

    const write = Effect.fnUntraced(function* <E, R>(
      content: Stream.Stream<Uint8Array, E, R>,
      onSent: (sent: number) => Effect.Effect<void>,
    ) {
      let bytes = 0;
      yield* Stream.runForEach(content, (chunk) =>
        ask({ kind: "write", bytes: chunk }).pipe(
          Effect.flatMap((reply) => {
            bytes += chunk.byteLength;

            return reply.sent === bytes ? onSent(bytes) : Effect.fail(unavailable());
          }),
        ),
      );
      yield* ask({ kind: "seal" });

      return bytes;
    });

    const publish = Effect.fnUntraced(function* (key: string) {
      const { stamp } = yield* ask({ kind: "publish", key });

      if (!stamp) {
        return yield* unavailable();
      }

      return stamp;
    });

    const download = Stream.paginate(0, () =>
      ask({ kind: "read" }).pipe(
        Effect.map(({ bytes }) =>
          bytes?.length ? [[bytes], Option.some(0)] : [[], Option.none<number>()],
        ),
      ),
    );

    return {
      pin,
      write,
      publish,
      present: (key: string, stamp: string) =>
        ask({ kind: "present", key, stamp }).pipe(Effect.map((reply) => reply.present === true)),
      download: Effect.succeed(download),
      remove: (key: string, stamp: string) => ask({ kind: "remove", key, stamp }),
    };
  });

  return {
    connect,
    inspect: connect(null).pipe(
      Effect.map(({ pin }) => pin),
      Effect.scoped,
    ),
  };
}
