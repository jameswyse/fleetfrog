import { unzipSync } from "fflate";

import { eachElement } from "./eachElement.ts";
import {
  largestPart,
  largestUnpacked,
  mostParts,
  mostRelationships,
  officeTooLarge,
} from "./officeLimits.ts";

export interface OfficePackage {
  readonly part: (name: string) => Uint8Array | undefined;
  readonly sizeOf: (name: string) => number | undefined;
}

export interface Relationship {
  readonly type: string;
  readonly target: string;
  readonly isOutside: boolean;
}

const key = (name: string) => name.toLowerCase();

export function openPackage(file: Uint8Array): OfficePackage {
  const parts = new Map<string, { readonly name: string; readonly bytes: number }>();
  let unpacked = 0;

  unzipSync(file, {
    filter: ({ name, size, originalSize }) => {
      const bytes = Math.max(size, originalSize);

      if (parts.has(key(name))) {
        throw new Error("The file holds two parts with one name.");
      }

      unpacked += bytes;
      parts.set(key(name), { name, bytes });

      if (parts.size > mostParts || unpacked > largestUnpacked) {
        throw officeTooLarge;
      }

      return false;
    },
  });

  return {
    sizeOf: (name) => parts.get(key(name))?.bytes,
    part: (name) => {
      const saved = parts.get(key(name));

      if (saved === undefined) {
        return undefined;
      }

      if (saved.bytes > largestPart) {
        throw officeTooLarge;
      }

      return unzipSync(file, { filter: (entry) => entry.name === saved.name })[saved.name];
    },
  };
}

export function partBeside(source: string, target: string) {
  const names = target.startsWith("/") ? [] : source.split("/").slice(0, -1);

  for (const name of target.split("/")) {
    if (name === "..") {
      names.pop();
    } else if (name !== "" && name !== ".") {
      names.push(name);
    }
  }

  return names.join("/");
}

export function relationshipsOf({ part }: OfficePackage, source: string) {
  const folder = source.split("/").slice(0, -1);
  const listed = part([...folder, "_rels", `${source.split("/").at(-1) ?? ""}.rels`].join("/"));
  const relationships = new Map<string, Relationship>();

  if (listed !== undefined) {
    eachElement(listed, ["rel:Relationships", "rel:Relationship"], ({ attributes }) => {
      const target = attributes.get("Target") ?? "";
      const isOutside = attributes.get("TargetMode") === "External";

      relationships.set(attributes.get("Id") ?? "", {
        type: (attributes.get("Type") ?? "").split("/").at(-1) ?? "",
        target: isOutside ? target : partBeside(source, target),
        isOutside,
      });

      return relationships.size < mostRelationships;
    });
  }

  return relationships;
}

export function mainPart(opened: OfficePackage) {
  for (const { type, target, isOutside } of relationshipsOf(opened, "").values()) {
    if (type === "officeDocument" && !isOutside) {
      return target;
    }
  }

  return undefined;
}

export function partsRelatedTo(opened: OfficePackage, source: string) {
  const related = relationshipsOf(opened, source);

  const partOf = (relationship: Relationship | undefined) =>
    relationship === undefined || relationship.isOutside
      ? undefined
      : opened.part(relationship.target);

  const ofType = (type: string) => [...related.values()].find((other) => other.type === type);

  return { related, partOf, ofType, partOfType: (type: string) => partOf(ofType(type)) };
}
