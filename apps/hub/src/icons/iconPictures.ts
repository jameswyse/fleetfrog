import { hash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";

import { Schema } from "effect";

const decodeIndex = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Tuple([Schema.Int, Schema.String, Schema.String])),
  ),
);

function readIndex() {
  const entries = decodeIndex(readFileSync(new URL("./pictures.json", import.meta.url), "utf8"));
  const locations = new Map<string, { offset: number; length: number }>();
  const names = new Map<string, string>();
  let offset = 0;

  for (const [key, [length, digest]] of Object.entries(entries)) {
    locations.set(key, { offset, length });
    names.set(digest, key);
    offset += length;
  }

  return { locations, names };
}

let index: ReturnType<typeof readIndex> | undefined;

function catalogue() {
  return (index ??= readIndex());
}

export function knownIcon(icon: string | null | undefined) {
  return (
    !icon ||
    !(icon.startsWith("logo:") || icon.startsWith("device:")) ||
    catalogue().locations.has(icon)
  );
}

export function pictureBytes(icon: string) {
  const location = catalogue().locations.get(icon);

  if (!location) {
    return null;
  }

  const { length, offset } = location;
  const file = openSync(new URL("./pictures.bin", import.meta.url), "r");

  try {
    const bytes = Buffer.alloc(length);

    return readSync(file, bytes, 0, length, offset) === length ? bytes : null;
  } finally {
    closeSync(file);
  }
}

export function pictureIcon(icon: string | null) {
  if (!icon || !(icon.startsWith("logo:") || icon.startsWith("device:"))) {
    return icon;
  }

  const bytes = pictureBytes(icon);

  return bytes ? "data:image/png;base64," + bytes.toString("base64") : null;
}

export function withPicture<T extends { readonly icon: string | null }>(row: T) {
  return { ...row, icon: pictureIcon(row.icon) };
}

export function fromEarlierDashboard<T extends { readonly icon: string | null }>(
  row: T,
  stored?: string | null,
) {
  if (row.icon === null && stored && !knownIcon(stored)) {
    return { ...row, icon: stored };
  }

  const prefix = "data:image/png;base64,";

  if (!row.icon?.startsWith(prefix)) {
    return row;
  }

  const digest = hash("sha256", Buffer.from(row.icon.slice(prefix.length), "base64"), "base64");
  const name = catalogue().names.get(digest);

  return name ? { ...row, icon: name } : row;
}
