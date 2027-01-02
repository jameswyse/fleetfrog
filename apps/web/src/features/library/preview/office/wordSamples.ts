import { strToU8, zipSync } from "fflate";

const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const linkNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageLinks = "http://schemas.openxmlformats.org/package/2006/relationships";

export const wordNamespaces = [
  `xmlns:w="${wordNamespace}"`,
  `xmlns:r="${linkNamespace}"`,
  `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`,
  `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"`,
  `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`,
  `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`,
  `xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`,
  `xmlns:v="urn:schemas-microsoft-com:vml"`,
].join(" ");

export interface WordLink {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly outside?: boolean;
}

const linksOf = (links: ReadonlyArray<WordLink>) =>
  `<Relationships xmlns="${packageLinks}">${links
    .map(
      ({ id, type, target, outside }) =>
        `<Relationship Id="${id}" Type="${linkNamespace}/${type}" Target="${target}"${outside ? ` TargetMode="External"` : ""}/>`,
    )
    .join("")}</Relationships>`;

export const run = (text: string, settings = "") =>
  `<w:r><w:rPr>${settings}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

export const paragraph = (content: string, settings = "") =>
  `<w:p><w:pPr>${settings}</w:pPr>${content.startsWith("<") ? content : run(content)}</w:p>`;

export const styled = (style: string) => `<w:pStyle w:val="${style}"/>`;

export const numbered = (list: number, level = 0) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`;

export const pngOf = (width: number, height: number) => {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  view.setUint32(16, width);
  view.setUint32(20, height);

  return bytes;
};

export function wordParts({
  body,
  styles = "",
  lists = "",
  notes = "",
  links = [],
  noteLinks = [],
  files = {},
}: {
  readonly body: string;
  readonly styles?: string;
  readonly lists?: string;
  readonly notes?: string;
  readonly links?: ReadonlyArray<WordLink>;
  readonly noteLinks?: ReadonlyArray<WordLink>;
  readonly files?: Readonly<Record<string, Uint8Array>>;
}) {
  const part = (root: string, content: string) =>
    strToU8(`<w:${root} ${wordNamespaces}>${content}</w:${root}>`);

  return {
    "_rels/.rels": strToU8(
      linksOf([{ id: "rId1", type: "officeDocument", target: "word/document.xml" }]),
    ),
    "word/document.xml": part("document", `<w:body>${body}<w:sectPr/></w:body>`),
    "word/_rels/document.xml.rels": strToU8(
      linksOf([
        { id: "rIdStyles", type: "styles", target: "styles.xml" },
        { id: "rIdLists", type: "numbering", target: "numbering.xml" },
        { id: "rIdNotes", type: "footnotes", target: "footnotes.xml" },
        ...links,
      ]),
    ),
    "word/styles.xml": part("styles", styles),
    "word/numbering.xml": part("numbering", lists),
    "word/footnotes.xml": part("footnotes", notes),
    "word/_rels/footnotes.xml.rels": strToU8(linksOf(noteLinks)),
    ...files,
  };
}

export const wordOf = (document: Parameters<typeof wordParts>[0]) => zipSync(wordParts(document));
