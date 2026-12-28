import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  type BigIntStats,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";

import type { FolderCommand, FolderReply } from "./mountedFolder.ts";

const noLinks = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const readOnly = constants.O_RDONLY | noLinks;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function requireMatch(matches: boolean): asserts matches {
  if (!matches) {
    throw new Error("Unexpected backup folder or file");
  }
}

function identify(directory: string, mounts: string, fd: number) {
  const info = readFileSync("/proc/self/fdinfo/" + String(fd), "utf8");
  const id = /^mnt_id:\s+(\d+)$/mu.exec(info)?.[1];

  requireMatch(id !== undefined);

  const line = readFileSync(mounts, "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(id + " "));

  requireMatch(line !== undefined);
  const [fields = "", filesystem = ""] = line.split(" - ");
  const [, , , root, point] = fields.split(" ");
  const [type = "", source] = filesystem.split(" ");
  const stat = fstatSync(fd, { bigint: true });
  const current = lstatSync(directory, { bigint: true });
  requireMatch(
    point === directory &&
      Boolean(root) &&
      Boolean(type) &&
      Boolean(source) &&
      current.isDirectory() &&
      current.dev === stat.dev &&
      current.ino === stat.ino &&
      (stat.mode & 0o077n) === 0n &&
      Number(stat.uid) === process.getuid?.(),
  );

  const marker = openSync("/proc/self/fd/" + String(fd) + "/.fleetfrog-volume", readOnly);

  try {
    const file = fstatSync(marker);
    requireMatch(file.isFile() && file.size <= 40 && file.nlink === 1);
    const bytes = Buffer.alloc(41);
    const volume = bytes.toString("utf8", 0, readSync(marker, bytes)).trim();
    requireMatch(/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(volume));

    return { volume, type, identity: digest(JSON.stringify([volume, type, source, root])) };
  } finally {
    closeSync(marker);
  }
}

function openFolder(directory: string, mounts: string, expected: string | null) {
  const folder = openSync(directory, readOnly | constants.O_DIRECTORY);
  const pin = identify(directory, mounts, folder);
  requireMatch(expected === null || pin.identity === expected);
  const check = () => requireMatch(identify(directory, mounts, folder).identity === expected);
  const base = "/proc/self/fd/" + String(folder) + "/";
  const workspace = base + "fleetfrog-" + randomUUID() + ".partial";
  let work: number | undefined;
  let temporary = "";
  let sealed: string | undefined;
  let flushed = 0;
  let writer: number | undefined;
  let reader: number | undefined;
  let written = 0;
  let stagedInode: bigint | undefined;
  let publishedFile: { path: string; stamp: string } | undefined;

  const closeArchive = () => {
    const file = writer ?? reader;
    writer = undefined;
    reader = undefined;

    if (file !== undefined) {
      closeSync(file);
    }
  };

  const discard = () => {
    if (work === undefined) {
      return;
    }

    try {
      closeArchive();
    } catch {
      process.exitCode = 1;
    }

    check();

    if (stagedInode !== undefined) {
      const file = lstatSync(temporary, { bigint: true, throwIfNoEntry: false });

      if (file?.isFile() && file.ino === stagedInode) {
        unlinkSync(temporary);
      }
    }

    if (lstatSync(workspace, { bigint: true }).ino === fstatSync(work, { bigint: true }).ino) {
      rmdirSync(workspace);
    }
  };

  function pathOf(key: string) {
    requireMatch(/^fleetfrog-[a-f\d-]{36}-\d{8}T\d{9}Z\.tar(?:\.age)?$/u.test(key));

    return base + key;
  }

  function stamp(file: BigIntStats | undefined) {
    if (!file?.isFile() || file.nlink !== 1n) {
      return null;
    }

    return [file.ino, file.size, file.ctimeNs, file.mtimeNs].join(":");
  }

  const currentStamp = (path: string) =>
    stamp(lstatSync(path, { bigint: true, throwIfNoEntry: false }));

  const requirePublished = () => {
    check();
    requireMatch(
      publishedFile !== undefined && currentStamp(publishedFile.path) === publishedFile.stamp,
    );
  };

  const run = (command: Exclude<FolderCommand, { kind: "open" }>): FolderReply => {
    switch (command.kind) {
      case "write": {
        if (writer === undefined) {
          check();
          requireMatch(work === undefined);
          mkdirSync(workspace, { mode: 0o700 });
          work = openSync(workspace, readOnly | constants.O_DIRECTORY);
          temporary = "/proc/self/fd/" + String(work) + "/archive";
          writer = openSync(
            temporary,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noLinks,
            0o600,
          );
          stagedInode = fstatSync(writer, { bigint: true }).ino;
        }

        const chunk = command.bytes;
        let offset = 0;

        while (offset < chunk.length) {
          const size = writeSync(writer, chunk, offset, chunk.length - offset);
          requireMatch(size > 0);
          offset += size;
        }

        written += offset;

        if (written - flushed >= 64 * 1024 * 1024) {
          fsyncSync(writer);
          flushed = written;
        }

        return { sent: written };
      }

      case "seal": {
        requireMatch(writer !== undefined);
        fsyncSync(writer);
        closeArchive();
        check();
        reader = openSync(temporary, readOnly);
        const file = fstatSync(reader, { bigint: true });
        const proof = stamp(file);
        requireMatch(proof !== null && file.ino === stagedInode && file.size === BigInt(written));
        sealed = proof;

        return {};
      }

      case "publish": {
        check();
        requireMatch(
          reader === undefined && sealed !== undefined && currentStamp(temporary) === sealed,
        );
        const file = pathOf(command.key);
        linkSync(temporary, file);
        unlinkSync(temporary);
        fsyncSync(folder);
        const linked = lstatSync(file, { bigint: true });
        requireMatch(linked.ino === stagedInode);
        stagedInode = undefined;
        const proof = stamp(linked);
        requireMatch(proof !== null);
        publishedFile = { path: file, stamp: proof };

        return { stamp: proof };
      }

      case "read": {
        requireMatch(reader !== undefined);
        const bytes = Buffer.alloc(512 * 1024);
        const size = readSync(reader, bytes);

        if (size === 0) {
          closeArchive();
        }

        return { bytes: bytes.subarray(0, size) };
      }

      case "present":
        return { present: currentStamp(pathOf(command.key)) === command.stamp };

      case "remove": {
        requirePublished();
        requireMatch(work !== undefined);
        const path = pathOf(command.key);
        const candidate = openSync(path, readOnly);

        try {
          const original = fstatSync(candidate, { bigint: true });
          requireMatch(stamp(original) === command.stamp);
          const held = "/proc/self/fd/" + String(work) + "/" + command.key;
          renameSync(path, held);
          const moved = lstatSync(held, { bigint: true });

          if (
            !moved.isFile() ||
            original.ino !== moved.ino ||
            original.dev !== moved.dev ||
            original.mtimeNs !== moved.mtimeNs ||
            original.size !== moved.size
          ) {
            linkSync(held, path);
            unlinkSync(held);
            throw new Error("The backup changed");
          }

          unlinkSync(held);
          fsyncSync(folder);
        } finally {
          closeSync(candidate);
        }

        return {};
      }

      default:
        throw new Error("Unknown folder command");
    }
  };

  return { pin, run, discard };
}

function listen() {
  let session: ReturnType<typeof openFolder> | undefined;

  const reply = (message: FolderReply) =>
    process.send?.(message, (error: Error | null) => {
      if (error && process.connected) {
        process.disconnect?.();
      }
    });

  process.once("disconnect", () => {
    try {
      session?.discard();
    } catch {
      process.exitCode = 1;
    }
  });
  process.on("message", (command: FolderCommand) => {
    try {
      if (command.kind === "open") {
        session = openFolder(command.directory, command.mounts, command.expected);
        reply({ pin: session.pin });
      } else {
        requireMatch(session !== undefined);
        reply(session.run(command));
      }
    } catch (error) {
      const full =
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOSPC" || error.code === "EDQUOT");

      reply({
        error: full
          ? "The backup folder is full. Free up space, then try again."
          : "Check the drive and its permissions, then try again.",
      });
    }
  });
}

if (import.meta.main) {
  listen();
}
