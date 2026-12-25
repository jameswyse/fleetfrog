import assert from "node:assert/strict";

import { Effect, Option, Stream } from "effect";

import { withDashboard } from "../../tools/e2e/dashboard.ts";
import { storageKey } from "./installation.ts";

import type { BackupStatus } from "../../packages/protocol/src/domain/backup.ts";
import type { Installation } from "./installation.ts";
import type { Orchard } from "./orchard.ts";

const bucket = "orchard";
const root = `/storage/${bucket}`;
const ballast = "/data/library/items/ballast";

const outcomeOf = ({ finished, failed }: Pick<BackupStatus, "finished" | "failed">) =>
  JSON.stringify([finished?.at.epochMilliseconds, failed?.at.epochMilliseconds]);

export function startStorage(hub: Installation, { cookie }: Orchard) {
  const inStorage = (script: string) => hub.compose(["exec", "-T", "storage", "sh", "-c", script]);

  hub.compose(["up", "--detach", "storage"]);
  inStorage(`mkdir -p ${root}`);

  const list = (script: string) =>
    inStorage(script)
      .toString()
      .split("\n")
      .filter((line) => line !== "");

  const until = (reached: (status: BackupStatus) => boolean) =>
    withDashboard(
      hub.url,
      (client) =>
        client
          .WatchBackups()
          .pipe(Stream.filter(reached), Stream.runHead, Effect.map(Option.getOrThrow)),
      { cookie },
    );

  const backUpNow = () => withDashboard(hub.url, (client) => client.BackUpNow(), { cookie });

  const finishedAfter = async (previous: string) => {
    const { failed } = await until(
      (status) => status.running === null && outcomeOf(status) !== previous,
    );

    assert.equal(failed, null);
  };

  return {
    save: async () => {
      await withDashboard(
        hub.url,
        (client) =>
          client.SetBackups({
            settings: {
              ...storageKey,
              endpoint: "http://storage:7070",
              region: "us-east-1",
              bucket,
              folder: "garden",
              every: "day",
              hour: 3,
              timeZone: "UTC",
              keep: 1,
              keepDaily: 0,
              keepWeekly: 0,
              keepMonthly: 0,
              keepYearly: 0,
            },
          }),
        { cookie },
      );

      await finishedAfter(outcomeOf({ finished: null, failed: null }));
    },
    encrypt: () =>
      withDashboard(
        hub.url,
        (client) =>
          client.ShowBackupKey().pipe(
            Effect.tap(({ recipient }) => client.SetBackupEncryption({ recipient })),
            Effect.map(({ secret }) => secret),
          ),
        { cookie },
      ),
    backUpAgain: async () => {
      const before = await until(({ running, next }) => running === null && next !== null);
      await backUpNow();
      await finishedAfter(outcomeOf(before));
    },
    lastCheck: async () => (await until(({ checked }) => checked !== null)).checked,
    refuseUnreadableBackup: async () => {
      const asRoot = (script: string) =>
        hub.compose(["exec", "-T", "--user", "root", "hub", "sh", "-c", script]);

      const brokenTool = "/usr/local/bin/pg_restore";
      asRoot(`printf '#!/bin/sh\\nexit 1\\n' > ${brokenTool} && chmod 755 ${brokenTool}`);
      await withDashboard(hub.url, (client) => client.SetBackupEncryption({ encrypted: false }), {
        cookie,
      });
      await backUpNow();
      const { failed } = await until((status) => status.failed !== null);
      asRoot(`rm ${brokenTool}`);

      return failed?.reason;
    },
    growLibrary: () => {
      const inHub = (script: string) => hub.compose(["exec", "-T", "hub", "sh", "-c", script]);
      inHub(`head -c 400000000 /dev/urandom > ${ballast}`);
      const shrink = () => inHub(`rm -f ${ballast}`);

      return { shrink, [Symbol.asyncDispose]: async () => void shrink() };
    },
    uploading: async () => {
      await backUpNow();
      await until(({ running }) => running !== null && running.sent > 0);
    },
    interrupted: async () => {
      const { failed } = await until(({ failed: failure }) => failure !== null);
      assert.equal(failed?.reason, "The backup was interrupted before it finished.");
    },
    files: () =>
      list(`cd ${root} && find . -type f -not -path './.sgwtmp/*' | sed 's|^./||' | sort`),
    unfinishedUploads: () => list(`find ${root}/.sgwtmp -type f 2>/dev/null || true`).length,
    write: (name: string) => inStorage(`echo seeds > ${root}/${name}`),
    read: (name: string | undefined) => inStorage(`cat ${root}/${name}`),
    remove: () => hub.compose(["rm", "--stop", "--force", "storage"]),
  };
}
