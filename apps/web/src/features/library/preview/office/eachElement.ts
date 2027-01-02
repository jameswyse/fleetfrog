import { parser, type QualifiedTag } from "sax";

import {
  deepestTag,
  longestText,
  longestToken,
  mostNodesInPiece,
  mostTextInPiece,
  officeTooLarge,
} from "./officeLimits.ts";

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: Array<XmlElement>;
  text: string;
}

const prefixes = new Map([
  ["http://schemas.openxmlformats.org/package/2006/relationships", "rel"],
  ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "r"],
  ["http://purl.oclc.org/ooxml/officeDocument/relationships", "r"],
  ["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "x"],
  ["http://purl.oclc.org/ooxml/spreadsheetml/main", "x"],
]);

interface Reading {
  finished: boolean;
  failure?: Error;
}

const bytesAtATime = 65_536;
const onPath = Symbol("onPath");

type Open = XmlElement | typeof onPath | null;

const isElement = (open: Open | undefined): open is XmlElement =>
  open !== undefined && open !== null && open !== onPath;

function nameIn({ uri, local }: { readonly uri: string; readonly local: string }) {
  const prefix = prefixes.get(uri);

  return prefix === undefined ? null : `${prefix}:${local}`;
}

export function eachElement(
  bytes: Uint8Array,
  path: ReadonlyArray<string>,
  visit: (element: XmlElement) => boolean,
) {
  const reader = parser(true, {
    xmlns: true,
    strictEntities: true,
    position: false,
    maxTagDepth: deepestTag,
    maxBufferLength: longestToken,
  });

  const ancestors = path.slice(0, -1);
  const wanted = path.at(-1);
  const open: Array<Open> = [];
  const piece = { nodes: 0, characters: 0 };
  const reading: Reading = { finished: false };

  const stop = (failure: Error) => {
    reading.finished = true;
    reading.failure = failure;
  };

  const addText = (text: string) => {
    const element = open.at(-1);

    if (reading.finished || !isElement(element)) {
      return;
    }

    const added = text.slice(0, longestText - element.text.length);

    element.text += added;
    piece.characters += added.length;

    if (piece.characters > mostTextInPiece) {
      stop(officeTooLarge);
    }
  };

  const openTag = (tag: QualifiedTag) => {
    if (reading.finished) {
      return;
    }

    const parent = open.at(-1);
    const name = nameIn(tag);
    const follows = open.length === 0 || parent === onPath;

    if (open.length < ancestors.length) {
      open.push(follows && name === ancestors[open.length] ? onPath : null);

      return;
    }

    const starts =
      open.length === ancestors.length && follows && (wanted === "*" || wanted === name);

    if (name === null || !(starts || isElement(parent))) {
      open.push(null);

      return;
    }

    const attributes = new Map<string, string>();

    for (const attribute of Object.values(tag.attributes)) {
      const named = attribute.uri === "" ? attribute.local : nameIn(attribute);

      if (named !== null) {
        attributes.set(named, attribute.value);
      }
    }

    const element: XmlElement = { name, attributes, children: [], text: "" };

    if (isElement(parent)) {
      parent.children.push(element);
    } else {
      piece.nodes = 0;
      piece.characters = 0;
    }

    open.push(element);
    piece.nodes += 1;

    if (piece.nodes > mostNodesInPiece) {
      stop(officeTooLarge);
    }
  };

  const closeTag = () => {
    const closed = open.pop();

    if (reading.finished || !isElement(closed) || open.length !== ancestors.length) {
      return;
    }

    try {
      reading.finished = !visit(closed);
    } catch (cause) {
      stop(cause instanceof Error ? cause : new Error("The file couldn't be read.", { cause }));
    }
  };

  Object.assign(reader, {
    ondoctype: () => stop(new Error("The file declares a document type.")),
    ontext: addText,
    oncdata: addText,
    onopentag: openTag,
    onclosetag: closeTag,
  });

  for (let from = 0; from < bytes.length && !reading.finished; from += bytesAtATime) {
    reader.write(bytes.subarray(from, from + bytesAtATime));
  }

  if (reading.failure !== undefined) {
    throw reading.failure;
  }

  if (!reading.finished) {
    reader.close();
  }
}

export const childrenNamed = ({ children }: XmlElement, name: string) =>
  children.filter((child) => child.name === name);

export const childNamed = ({ children }: XmlElement, name: string) =>
  children.find((child) => child.name === name);
