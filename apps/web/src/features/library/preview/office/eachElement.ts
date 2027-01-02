import { parser, type QualifiedTag } from "sax";

import {
  deepestTag,
  longestCell,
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
  ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "w"],
  ["http://purl.oclc.org/ooxml/wordprocessingml/main", "w"],
  ["http://schemas.openxmlformats.org/drawingml/2006/main", "a"],
  ["http://purl.oclc.org/ooxml/drawingml/main", "a"],
  ["http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "wp"],
  ["http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing", "wp"],
  ["http://schemas.openxmlformats.org/drawingml/2006/picture", "pic"],
  ["http://purl.oclc.org/ooxml/drawingml/picture", "pic"],
  ["http://schemas.openxmlformats.org/markup-compatibility/2006", "mc"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingShape", "wps"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingGroup", "wpg"],
  ["urn:schemas-microsoft-com:vml", "v"],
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

const nothing: ReadonlySet<string> = new Set();

export function eachElement(
  bytes: Uint8Array,
  path: ReadonlyArray<string>,
  visit: (element: XmlElement) => boolean,
  {
    unread = nothing,
    longestText = longestCell,
    mostNodes = mostNodesInPiece,
    visitCut,
  }: {
    readonly unread?: ReadonlySet<string>;
    readonly longestText?: number;
    readonly mostNodes?: number;
    readonly visitCut?: (started: XmlElement) => void;
  } = {},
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

  const finishWith = (visited: () => boolean) => {
    try {
      reading.finished = !visited();
    } catch (cause) {
      stop(cause instanceof Error ? cause : new Error("The file couldn't be read.", { cause }));
    }
  };

  const stopTooLarge = () => {
    const started = open[ancestors.length];

    if (visitCut === undefined || !isElement(started)) {
      stop(officeTooLarge);
    } else {
      finishWith(() => {
        visitCut(started);

        return false;
      });
    }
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
      stopTooLarge();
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

    if (name === null || unread.has(name) || !(starts || isElement(parent))) {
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

    if (piece.nodes > mostNodes) {
      stopTooLarge();
    }
  };

  const closeTag = () => {
    const closed = open.pop();

    if (reading.finished || !isElement(closed) || open.length !== ancestors.length) {
      return;
    }

    finishWith(() => visit(closed));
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
