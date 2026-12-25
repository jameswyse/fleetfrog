import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { promisify } from "node:util";

import { NodeHttpClient } from "@effect/platform-node";
import { AwsClient } from "aws4fetch";
import { Config, Effect, Schedule } from "effect";

import { localDockerArgs } from "../../../../tools/database/localDockerArgs.ts";
import { openBucket, type BucketLocation } from "./bucket.ts";

const image = "versity/versitygw:v1.12.0";
const run = promisify(execFile);

const docker = (...args: readonly string[]) =>
  Effect.promise(() => run("docker", [...localDockerArgs(), ...args])).pipe(
    Effect.map(({ stdout }) => stdout.trim()),
  );

const accessKeyId = "orchard";
const secretAccessKey = "orchard-secret";
const region = "us-east-1";

export const testStorage = Effect.fnUntraced(function* ({
  space = "512m",
}: { readonly space?: string } = {}) {
  const postgres = yield* Config.String("FLEETFROG_TEST_POSTGRES_CONTAINER");

  const container = yield* Effect.acquireRelease(
    docker(
      "run",
      "--rm",
      "--detach",
      `--pid=container:${postgres}`,
      "--publish=127.0.0.1::7070",
      `--tmpfs=/storage:size=${space}`,
      `--env=ROOT_ACCESS_KEY=${accessKeyId}`,
      `--env=ROOT_SECRET_KEY=${secretAccessKey}`,
      image,
      "posix",
      "/storage",
    ),
    (id) => docker("kill", id).pipe(Effect.ignore),
  );

  const endpoint = `http://${yield* docker("port", container, "7070/tcp")}`;
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: "s3", retries: 0 });
  const bucket = `orchard-${randomUUID()}`;

  yield* Effect.tryPromise({
    try: () => client.fetch(`${endpoint}/${bucket}`, { method: "PUT" }),
    catch: () => "starting" as const,
  }).pipe(
    Effect.filterOrFail(
      ({ ok }) => ok,
      () => "starting" as const,
    ),
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 100 }),
  );

  const location: BucketLocation = {
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    addressing: "path",
  };

  const read = (key: string) =>
    Effect.promise(async () => {
      const response = await client.fetch(`${endpoint}/${bucket}/${key}`);

      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    });

  const unfinishedUploads = Effect.promise(async () => {
    const response = await client.fetch(`${endpoint}/${bucket}?uploads=`);

    return [...(await response.text()).matchAll(/<UploadId>/gu)].length;
  });

  const addEmptyFiles = (folder: string, count: number) =>
    docker(
      "exec",
      container,
      "sh",
      "-c",
      `mkdir -p /storage/${bucket}/${folder} && cd /storage/${bucket}/${folder} && seq 1 ${count} | xargs touch`,
    );

  return {
    location,
    read,
    addEmptyFiles,
    unfinishedUploads,
    keys: openBucket(location).list("").pipe(Effect.provide(NodeHttpClient.layerNodeHttp)),
  };
});

export const unreliableRoute = Effect.fnUntraced(function* (endpoint: string) {
  const { hostname, port } = new URL(endpoint);
  const sockets = new Set<Socket>();
  let allowance = Number.POSITIVE_INFINITY;
  let cuts = 0;
  let onRequest: ((forward: () => void) => void) | null = null;

  const server = createServer((client) => {
    const upstream = connect(Number(port), hostname);

    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }

    client.on("data", (chunk: Buffer) => {
      allowance -= chunk.byteLength;

      if (allowance < 0) {
        allowance = Number.POSITIVE_INFINITY;
        cuts += 1;
        client.destroy();
      } else if (onRequest !== null) {
        client.pause();
        onRequest(() => {
          upstream.write(chunk);
          client.resume();
        });
        onRequest = null;
      } else if (!upstream.write(chunk)) {
        client.pause();
        upstream.once("drain", () => client.resume());
      }
    });

    upstream.pipe(client);
  });

  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.sync(() => {
        server.close();
        sockets.forEach((socket) => socket.destroy());
      }),
  );

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a listening TCP server has an address
  const address = server.address() as AddressInfo;

  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    cutAfter: (bytes: number) => {
      allowance = bytes;
    },
    cuts: () => cuts,
    holdNextRequest: Effect.callback<() => void>((resume) => {
      onRequest = (forward) => resume(Effect.succeed(forward));
    }),
  };
});
