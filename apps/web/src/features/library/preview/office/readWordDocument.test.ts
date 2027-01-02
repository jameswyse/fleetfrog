import { Schema } from "effect";
import { strToU8, zipSync } from "fflate";
import { assert, test } from "ubqtest";

import { readWordDocument } from "./readWordDocument.ts";
import { SavedWordDocument } from "./savedWordDocument.ts";
import { numbered, paragraph, pngOf, run, styled, wordOf, wordParts } from "./wordSamples.ts";
import { workbookOf } from "./workbookSamples.ts";

const text = (value: string) => ({ _tag: "Text", value });
const plain = (value: string) => ({ _tag: "Paragraph", content: [text(value)] });
const item = (...blocks: ReadonlyArray<unknown>) => ({ _tag: "ListItem", checked: null, blocks });

const list = (
  { ordered, from = null }: { readonly ordered: boolean; readonly from?: number | null },
  ...items: ReadonlyArray<unknown>
) => ({ _tag: "List", isOrdered: ordered, startNumber: from, items });

const cells = (...written: ReadonlyArray<ReadonlyArray<unknown>>) => ({
  _tag: "TableRow",
  cells: written.map((content) => ({ _tag: "TableCell", content })),
});

const blocksIn = (document: Parameters<typeof wordOf>[0]) => {
  const read = readWordDocument(wordOf(document));

  Schema.decodeSync(SavedWordDocument)(read);

  return read.blocks;
};

test("headings, and bold, italic and struck words, read from runs and from their styles", () => {
  const styles = `
    <w:style w:type="paragraph" w:styleId="Kop2"><w:name w:val="heading 2"/><w:rPr><w:b/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Sub"><w:basedOn w:val="Kop2"/></w:style>
    <w:style w:type="paragraph" w:styleId="Name"><w:name w:val="Title"/></w:style>
    <w:style w:type="paragraph" w:styleId="Loud"><w:rPr><w:b/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Body"><w:basedOn w:val="Kop2"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
    <w:style w:type="character" w:styleId="Stress"><w:rPr><w:i/></w:rPr></w:style>`;

  const body = [
    paragraph("Pond guide", styled("Name")),
    paragraph(run("Water", "<w:b/>") + run(" levels", "<w:b/><w:i/>"), styled("Sub")),
    paragraph("Ninth level", `<w:outlineLvl w:val="8"/>`),
    paragraph(
      run("Bring ") +
        run("wad", "<w:b/>") +
        run("ers", "<w:b/>") +
        run(" and ", `<w:b w:val="0"/>`) +
        run("a jar", `<w:rStyle w:val="Stress"/>`) +
        run(" not a net", "<w:strike/>") +
        run(" secret", "<w:vanish/>"),
    ),
    paragraph(run("All loud ") + run("but this", `<w:b w:val="false"/>`), styled("Loud")),
    paragraph("Plain after all", styled("Body")),
    paragraph(""),
    paragraph("   "),
  ].join("");

  assert.deepEqual<unknown>(blocksIn({ body, styles }), [
    { _tag: "Heading", level: 1, content: [text("Pond guide")] },
    {
      _tag: "Heading",
      level: 2,
      content: [text("Water"), { _tag: "Emphasis", content: [text(" levels")] }],
    },
    { _tag: "Heading", level: 6, content: [text("Ninth level")] },
    {
      _tag: "Paragraph",
      content: [
        text("Bring "),
        { _tag: "Strong", content: [text("waders")] },
        text(" and "),
        { _tag: "Emphasis", content: [text("a jar")] },
        { _tag: "Strikethrough", content: [text(" not a net")] },
      ],
    },
    {
      _tag: "Paragraph",
      content: [{ _tag: "Strong", content: [text("All loud ")] }, text("but this")],
    },
    { _tag: "Paragraph", content: [{ _tag: "Strong", content: [text("Plain after all")] }] },
  ]);
});

test("a list nests by level, keeps counting after a paragraph, and starts where the file says", () => {
  const level = (place: number, format: string, start = 1) =>
    `<w:lvl w:ilvl="${place}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/></w:lvl>`;

  const lists = `
    <w:abstractNum w:abstractNumId="0">${level(0, "decimal")}${level(1, "bullet")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="1">${level(0, "lowerLetter", 3)}</w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num>`;

  const styles = `<w:style w:type="paragraph" w:styleId="Steps"><w:pPr>${numbered(3)}</w:pPr></w:style>`;

  const body = [
    paragraph("Count", numbered(1)),
    paragraph("Frogs", numbered(1, 1)),
    paragraph("Tadpoles", numbered(1, 1)),
    paragraph("Record", numbered(1)),
    paragraph("A note"),
    paragraph("Lock up", numbered(1)),
    paragraph("Lettered", numbered(2)),
    paragraph("From a style", styled("Steps")),
    paragraph("Not a list", styled("Steps") + numbered(0)),
    paragraph("No such list", numbered(99)),
  ].join("");

  assert.deepEqual<unknown>(blocksIn({ body, lists, styles }), [
    list(
      { ordered: true },
      item(plain("Count"), list({ ordered: false }, item(plain("Frogs")), item(plain("Tadpoles")))),
      item(plain("Record")),
    ),
    plain("A note"),
    list({ ordered: true, from: 3 }, item(plain("Lock up"))),
    list({ ordered: true, from: 3 }, item(plain("Lettered"))),
    list({ ordered: true, from: 7 }, item(plain("From a style"))),
    plain("Not a list"),
    plain("No such list"),
  ]);
});

test("a table keeps its heading row, merged cells and the paragraphs in a cell", () => {
  const cell = (content: string, settings = "") =>
    `<w:tc><w:tcPr>${settings}</w:tcPr>${content}</w:tc>`;

  const row = (content: string, settings = "") =>
    `<w:tr><w:trPr>${settings}</w:trPr>${content}</w:tr>`;

  const counts =
    row(
      cell(paragraph("Week")) + cell(paragraph("Frogs")) + cell(paragraph("Notes")),
      "<w:tblHeader/>",
    ) +
    row(
      cell(paragraph("One")) + cell(paragraph("14") + paragraph("dusk"), `<w:gridSpan w:val="2"/>`),
    ) +
    row(cell(paragraph("Gone")), "<w:del/>") +
    row(cell(paragraph("Two")));

  const inner = `<w:tbl>${row(cell(paragraph("a")) + cell(paragraph("b")))}${row(cell(paragraph("c")))}</w:tbl>`;
  const outer = `<w:tbl>${row(cell(paragraph("Outside") + inner))}</w:tbl>`;
  const lineBreak = { _tag: "HardBreak" };

  assert.deepEqual<unknown>(blocksIn({ body: `<w:tbl>${counts}</w:tbl>${outer}<w:tbl/>` }), [
    {
      _tag: "Table",
      alignments: ["None", "None", "None"],
      headerRow: cells([text("Week")], [text("Frogs")], [text("Notes")]),
      bodyRows: [
        cells([text("One")], [text("14"), lineBreak, text("dusk")], []),
        cells([text("Two")], [], []),
      ],
    },
    {
      _tag: "Table",
      alignments: ["None"],
      headerRow: cells([]),
      bodyRows: [
        cells([text("Outside"), lineBreak, text("a"), text("\t"), text("b"), lineBreak, text("c")]),
      ],
    },
  ]);
});

test("a link goes only to a web or mail address, and everything else stays as its words", () => {
  const linked = (id: string, words: string) =>
    `<w:hyperlink r:id="${id}">${run(words)}</w:hyperlink>`;

  const field = (change: string) => `<w:r><w:fldChar w:fldCharType="${change}"/></w:r>`;

  const code = (written: string) =>
    `<w:r><w:instrText xml:space="preserve">${written}</w:instrText></w:r>`;

  const body = paragraph(
    [
      linked("web", "notes"),
      run(" "),
      linked("mail", "write"),
      run(" "),
      linked("script", "run"),
      run(" "),
      linked("file", "open"),
      run(" "),
      linked("inside", "part"),
      run(" "),
      `<w:hyperlink w:anchor="top">${run("top")}</w:hyperlink>`,
      run(" "),
      field("begin") +
        code(` HYPERLINK "https://example.com/`) +
        code(`field" `) +
        field("separate"),
      run("field") + field("end"),
      run(" "),
      field("begin") + code(` PAGEREF a `) + field("separate") + run("7") + field("end"),
      `<w:fldSimple w:instr=' HYPERLINK "mailto:pond@example.com" '>${run(" simple")}</w:fldSimple>`,
    ].join(""),
  );

  const links = [
    {
      id: "web",
      type: "hyperlink",
      target: "https://example.com/notes?a=1&amp;b=2",
      outside: true,
    },
    { id: "mail", type: "hyperlink", target: "mailto:pond@example.com", outside: true },
    { id: "script", type: "hyperlink", target: "javascript:alert(1)", outside: true },
    { id: "file", type: "hyperlink", target: "file:///etc/passwd", outside: true },
    { id: "inside", type: "hyperlink", target: "https://example.com/inside" },
  ];

  const link = (url: string, words: string) => ({
    _tag: "Link",
    url,
    title: null,
    content: [text(words)],
  });

  assert.deepEqual<unknown>(blocksIn({ body, links }), [
    {
      _tag: "Paragraph",
      content: [
        link("https://example.com/notes?a=1&b=2", "notes"),
        text(" "),
        link("mailto:pond@example.com", "write"),
        text(" run open part top "),
        link("https://example.com/field", "field"),
        text(" 7"),
        link("mailto:pond@example.com", " simple"),
      ],
    },
  ]);
});

test("a picture inside the file is shown, and nothing is fetched or shown from outside it", () => {
  const drawing = (id: string, extent = "") =>
    `<w:r><w:drawing><wp:inline>${extent}<wp:docPr id="1" name="p" descr="The pond"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

  const links = [
    { id: "pond", type: "image", target: "media/pond.png" },
    { id: "again", type: "image", target: "/word/media/pond.png" },
    { id: "far", type: "image", target: "https://example.com/far.png", outside: true },
    { id: "drawn", type: "image", target: "media/drawn.svg" },
    { id: "huge", type: "image", target: "media/huge.png" },
    { id: "other", type: "hyperlink", target: "media/pond.png" },
  ];

  const read = readWordDocument(
    wordOf({
      body: paragraph(
        drawing("pond", `<wp:extent cx="1905000" cy="952500"/>`) +
          ["again", "far", "drawn", "huge", "other", "missing"].map((id) => drawing(id)).join("") +
          `<w:r><w:pict><v:shape><v:imagedata r:id="pond"/></v:shape></w:pict></w:r>`,
      ),
      links,
      files: {
        "word/media/pond.png": pngOf(400, 100),
        "word/media/drawn.svg": strToU8(`<svg xmlns="http://www.w3.org/2000/svg"/>`),
        "word/media/huge.png": pngOf(100_000, 100_000),
      },
    }),
  );

  const picture = (alt: string, shown = true) => ({
    _tag: "Image",
    url: shown ? "word-picture-1" : "word-picture-unshown",
    alt,
    title: null,
  });

  assert.deepEqual<unknown>(read.blocks, [
    {
      _tag: "Paragraph",
      content: [
        picture("The pond"),
        picture("The pond"),
        ...Array.from({ length: 5 }, () => picture("The pond", false)),
        picture(""),
      ],
    },
  ]);

  const cropped = (crop: string) =>
    readWordDocument(
      wordOf({
        body: paragraph(crop),
        links,
        files: { "word/media/pond.png": pngOf(400, 100) },
      }),
    );

  for (const crop of [
    `<w:r><w:drawing><pic:blipFill><a:blip r:embed="pond"/><a:srcRect l="0" r="50000"/></pic:blipFill></w:drawing></w:r>`,
    `<w:r><w:pict><v:shape><v:imagedata r:id="pond" croptop="6554f"/></v:shape></w:pict></w:r>`,
  ]) {
    assert.deepEqual<unknown>(cropped(crop).pictures, {});
    assert.deepEqual<unknown>(cropped(crop).blocks, [
      { _tag: "Paragraph", content: [picture("", false)] },
    ]);
  }

  assert.deepEqual<unknown>(
    Object.keys(
      cropped(
        `<w:r><w:drawing><pic:blipFill><a:blip r:embed="pond"/><a:srcRect l="0" t="0"/></pic:blipFill></w:drawing></w:r>`,
      ).pictures,
    ),
    ["word-picture-1"],
  );
  assert.deepEqual<unknown>(Object.keys(read.pictures), ["word-picture-1"]);
  assert.equal(read.pictures["word-picture-1"]?.width, 200);
  assert.equal(read.pictures["word-picture-1"]?.height, 100);
  assert.match(
    read.pictures["word-picture-1"]?.source ?? "",
    /^data:image\/png;base64,iVBORw0KGgo/u,
  );
});

test("text boxes, tracked changes and notes read as the document's final text", () => {
  const box = (content: string) =>
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;

  const body = [
    paragraph(run("Beside the box") + box(paragraph("In the box"))),
    paragraph(box(paragraph("Alone in a box"))),
    paragraph(
      run("Kept ") +
        `<w:ins>${run("added ")}</w:ins><w:del><w:r><w:delText>removed </w:delText></w:r></w:del>` +
        `<w:moveFrom>${run("moved away ")}</w:moveFrom><w:moveTo>${run("moved here")}</w:moveTo>` +
        `<w:r><w:footnoteReference w:id="2"/></w:r>`,
    ),
    `<w:sdt><w:sdtContent>${paragraph(`<w:r><w:t>Line</w:t><w:br/><w:t>two</w:t><w:br w:type="page"/><w:tab/><w:t>tabbed</w:t></w:r>`)}</w:sdtContent></w:sdt>`,
  ].join("");

  const notes = `<w:footnote w:id="0" w:type="separator">${paragraph("ruled")}</w:footnote><w:footnote w:id="2">${paragraph("The note")}</w:footnote>`;

  assert.deepEqual<unknown>(blocksIn({ body, notes }), [
    plain("Beside the box"),
    plain("In the box"),
    plain("Alone in a box"),
    plain("Kept added moved here[1]"),
    { _tag: "Paragraph", content: [text("Line"), { _tag: "HardBreak" }, text("two\ttabbed")] },
    { _tag: "ThematicBreak" },
    list({ ordered: true }, item(plain("The note"))),
  ]);
});

test("a long document is cut, and a file that isn't a Word document shows nothing or is refused", () => {
  const long = readWordDocument(
    wordOf({
      body: Array.from({ length: 5200 }, (_, place) => paragraph(`Line ${place}`)).join(""),
    }),
  );

  assert.equal(long.blocks.length, 5000);
  assert.equal(long.cut, true);

  const wordy = readWordDocument(wordOf({ body: paragraph("frog ".repeat(250_000)) }));

  assert.deepEqual<unknown>(wordy.blocks, []);
  assert.equal(wordy.cut, true);
  assert.deepEqual<unknown>(
    readWordDocument(workbookOf({ sheets: [{ name: "Beds", rows: "" }] })),
    {
      blocks: [],
      pictures: {},
      cut: false,
    },
  );

  const parts = wordParts({ body: paragraph("Pond") });
  const document = new TextDecoder().decode(parts["word/document.xml"]);

  const withDocument = (changed: string) =>
    zipSync({ ...parts, "word/document.xml": strToU8(changed) });

  assert.throws(
    () =>
      readWordDocument(withDocument(`<!DOCTYPE w:document [<!ENTITY pond "pond">]>${document}`)),
    /document type/u,
  );
  assert.throws(
    () => readWordDocument(withDocument(document.replace("Pond", "&pond;"))),
    /entity/iu,
  );
  assert.throws(() => readWordDocument(strToU8("not a document")), /zip/iu);
  assert.throws(
    () => readWordDocument(zipSync({ "word/document.xml": strToU8(document) })),
    /no document/u,
  );
});

test("lists that share one numbering keep one count, and an indented list style nests", () => {
  const level = (format: string) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/></w:lvl>`;

  const lists = `
    <w:abstractNum w:abstractNumId="0">${level("decimal")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="1">${level("bullet")}</w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>
    <w:num w:numId="4"><w:abstractNumId w:val="1"/></w:num>
    <w:abstractNum w:abstractNumId="2">${level("bullet")}</w:abstractNum>
    <w:num w:numId="5"><w:abstractNumId w:val="2"/></w:num>`;

  const styles = `<w:style w:type="paragraph" w:styleId="Dots2"><w:name w:val="List Bullet 2"/><w:pPr>${numbered(4)}</w:pPr></w:style>`;

  const body = [
    paragraph("Net", numbered(1)),
    paragraph("Jar", numbered(2)),
    paragraph("With a lid", styled("Dots2")),
    paragraph("Boots", numbered(1)),
    paragraph("Then"),
    paragraph("Torch", numbered(2)),
    paragraph("A new count", numbered(3)),
    paragraph("Dot", numbered(4)),
    paragraph("Tick", numbered(5)),
  ].join("");

  assert.deepEqual<unknown>(blocksIn({ body, lists, styles }), [
    list(
      { ordered: true },
      item(plain("Net")),
      item(plain("Jar"), list({ ordered: false }, item(plain("With a lid")))),
      item(plain("Boots")),
    ),
    plain("Then"),
    list({ ordered: true, from: 4 }, item(plain("Torch"))),
    list({ ordered: true }, item(plain("A new count"))),
    list({ ordered: false }, item(plain("Dot")), item(plain("Tick"))),
  ]);
});

test("a note's links and pictures are the ones its own part names", () => {
  const linked = (words: string) => `<w:hyperlink r:id="rId1">${run(words)}</w:hyperlink>`;
  const drawn = `<w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r>`;

  const read = readWordDocument(
    wordOf({
      body: paragraph(`${linked("body")}<w:r><w:footnoteReference w:id="2"/></w:r>`),
      notes: `<w:footnote w:id="2">${paragraph(linked("source") + drawn)}</w:footnote>`,
      links: [
        { id: "rId1", type: "hyperlink", target: "https://example.com/body", outside: true },
        { id: "rId2", type: "image", target: "media/body.png" },
      ],
      noteLinks: [
        { id: "rId1", type: "hyperlink", target: "https://example.com/note", outside: true },
        { id: "rId2", type: "image", target: "media/note.png" },
      ],
      files: { "word/media/body.png": pngOf(10, 10), "word/media/note.png": pngOf(20, 30) },
    }),
  );

  const link = (url: string, words: string) => ({
    _tag: "Link",
    url,
    title: null,
    content: [text(words)],
  });

  assert.deepEqual<unknown>(read.blocks, [
    { _tag: "Paragraph", content: [link("https://example.com/body", "body"), text("[1]")] },
    { _tag: "ThematicBreak" },
    list(
      { ordered: true },
      item({
        _tag: "Paragraph",
        content: [
          link("https://example.com/note", "source"),
          { _tag: "Image", url: "word-picture-1", alt: "", title: null },
        ],
      }),
    ),
  ]);
  assert.deepEqual<unknown>(
    Object.values(read.pictures).map(({ width, height }) => [width, height]),
    [[20, 30]],
  );
});

test("a field inside another field's code stays hidden, and an address is followed only as written", () => {
  const field = (change: string) => `<w:r><w:fldChar w:fldCharType="${change}"/></w:r>`;
  const code = (written: string) => `<w:r><w:instrText>${written}</w:instrText></w:r>`;

  const body = paragraph(
    [
      field("begin") + code(" IF "),
      field("begin") + code(" MERGEFIELD pond ") + field("separate") + run("inner") + field("end"),
      code(` = "a" `) + field("separate") + run("shown") + field("end"),
      `<w:hyperlink r:id="odd">${run(" odd")}</w:hyperlink>`,
    ].join(""),
  );

  const links = [
    { id: "odd", type: "hyperlink", target: "http\u017F://example.com/odd", outside: true },
  ];

  assert.deepEqual<unknown>(blocksIn({ body, links }), [plain("shown odd")]);
});

test("a large table is read whole, and one too large for the preview is cut where it stops fitting", () => {
  const cell = `<w:tc><w:tcPr><w:gridSpan w:val="1"/></w:tcPr><w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:rPr><w:b w:val="0"/><w:i w:val="0"/></w:rPr><w:t>reed</w:t></w:r></w:p></w:tc>`;

  const tableOf = (rows: number, cellsInRow: string) =>
    `<w:tbl>${`<w:tr>${cellsInRow}</w:tr>`.repeat(rows)}</w:tbl>`;

  const rowsIn = ({ blocks }: ReturnType<typeof readWordDocument>) => {
    const [table] = blocks;

    return table?._tag === "Table" ? table.bodyRows.length : 0;
  };

  const large = readWordDocument(wordOf({ body: tableOf(1000, cell.repeat(10)) }));

  assert.equal(rowsIn(large), 1000);
  assert.equal(large.cut, false);

  const wide = readWordDocument(wordOf({ body: tableOf(1000, "<w:tc><w:p/></w:tc>".repeat(63)) }));

  assert.equal(rowsIn(wide), 952);
  assert.equal(wide.cut, true);

  const heavy = readWordDocument(wordOf({ body: tableOf(6000, cell.repeat(6)) }));

  assert.equal(rowsIn(heavy) > 4000 && rowsIn(heavy) < 5000, true);
  assert.equal(heavy.cut, true);

  const many = readWordDocument(
    wordOf({ body: tableOf(1, "<w:tc><w:p/></w:tc>".repeat(63)).repeat(950) }),
  );

  assert.equal(many.blocks.length, 476);
  assert.equal(many.cut, true);
});

test("a picture's description and a link's address count towards what the preview holds", () => {
  const described = readWordDocument(
    wordOf({
      body: paragraph(
        `<w:r><w:drawing><wp:docPr id="1" name="p" descr="${"reed ".repeat(1000)}"/><a:blip r:embed="pond"/></w:drawing></w:r>`,
      ),
      links: [{ id: "pond", type: "image", target: "media/pond.png" }],
      files: { "word/media/pond.png": pngOf(4, 4) },
    }),
  );

  const [shown] = described.blocks;

  const [pictured] = shown?._tag === "Paragraph" ? shown.content : [];

  assert.equal(pictured?._tag === "Image" && pictured.alt.length, 1000);

  const linked = readWordDocument(
    wordOf({
      body: paragraph(
        (`<w:hyperlink r:id="far">${run("far")}</w:hyperlink>` + run(" ")).repeat(600),
      ),
      links: [
        {
          id: "far",
          type: "hyperlink",
          target: `https://example.com/${"a".repeat(1900)}`,
          outside: true,
        },
      ],
    }),
  );

  assert.equal(linked.cut, true);
  assert.equal(JSON.stringify(linked).length < 1_100_000, true);

  const cell = paragraph(`<w:hyperlink r:id="far">${run("f")}</w:hyperlink>`).repeat(700);

  const inCell = readWordDocument(
    wordOf({
      body: `<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`,
      links: [
        {
          id: "far",
          type: "hyperlink",
          target: `https://example.com/${"a".repeat(1900)}`,
          outside: true,
        },
      ],
    }),
  );

  assert.equal(inCell.cut, true);
  assert.equal(JSON.stringify(inCell).length < 1_100_000, true);
});

test("a document cut before its notes shows no notes", () => {
  const read = readWordDocument(
    wordOf({
      body:
        paragraph(`${run("Pond")}<w:r><w:footnoteReference w:id="2"/></w:r>`) +
        paragraph("Reeds").repeat(5200),
      notes: `<w:footnote w:id="2">${paragraph("The note")}</w:footnote>`,
    }),
  );

  assert.equal(read.cut, true);
  assert.equal(read.blocks.length, 5000);
  assert.deepEqual<unknown>(read.blocks.at(-1), plain("Reeds"));
});

test("raised and lowered figures stay apart from the figures beside them, and a hidden heading stays hidden", () => {
  const styles = `
    <w:style w:type="paragraph" w:styleId="Secret"><w:name w:val="heading 2"/><w:rPr><w:vanish/></w:rPr></w:style>
    <w:style w:type="character" w:styleId="Mark"><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
    <w:style w:type="character" w:styleId="Seen"><w:rPr><w:vanish w:val="0"/></w:rPr></w:style>`;

  const body = [
    paragraph(
      run("10") +
        run("6", `<w:vertAlign w:val="superscript"/>`) +
        run(" cells, 1") +
        run("st", `<w:rStyle w:val="Mark"/>`) +
        run(" count, H") +
        run("2", `<w:vertAlign w:val="subscript"/>`) +
        run("O, 10") +
        run("-3", `<w:rStyle w:val="Mark"/>`) +
        run(" and 5", `<w:rStyle w:val="Mark"/><w:vertAlign w:val="baseline"/>`),
    ),
    paragraph("Not for readers", styled("Secret")),
    paragraph(run("Shown", `<w:vanish w:val="0"/>`), styled("Secret")),
    paragraph(run("Still hidden", `<w:rStyle w:val="Seen"/>`), styled("Secret")),
  ].join("");

  assert.deepEqual<unknown>(blocksIn({ body, styles }), [
    plain("10\u2076 cells, 1st count, H\u2082O, 10\u207B\u00B3 and 5"),
    { _tag: "Heading", level: 2, content: [text("Shown")] },
  ]);
});

test("a table row that starts after the first column keeps its values under their headings", () => {
  const cell = (words: string) => `<w:tc>${paragraph(words)}</w:tc>`;

  const body = `<w:tbl><w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr>
    <w:tr>${cell("Bed")}${cell("January")}${cell("February")}</w:tr>
    <w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell("12")}${cell("9")}</w:tr></w:tbl>`;

  assert.deepEqual<unknown>(blocksIn({ body }), [
    {
      _tag: "Table",
      alignments: ["None", "None", "None"],
      headerRow: cells([text("Bed")], [text("January")], [text("February")]),
      bodyRows: [cells([], [text("12")], [text("9")])],
    },
  ]);
});

test("a drawing its author hid, clipped or left half read is not shown", () => {
  const links = [{ id: "pond", type: "image", target: "media/pond.png" }];
  const files = { "word/media/pond.png": pngOf(400, 100) };
  const blip = `<pic:blipFill><a:blip r:embed="pond"/>`;
  const drawing = (within: string) => `<w:r><w:drawing>${within}</w:drawing></w:r>`;
  const read = (body: string) => readWordDocument(wordOf({ body, links, files }));

  const unseen = read(
    paragraph(
      run("Shore") +
        drawing(
          `<wp:docPr id="1" name="p" descr="Private" hidden="1"/>${blip}</pic:blipFill><w:txbxContent>${paragraph("Boxed")}</w:txbxContent>`,
        ),
    ),
  );

  assert.deepEqual<unknown>(unseen.blocks, [plain("Shore")]);
  assert.deepEqual<unknown>(unseen.pictures, {});

  const clipped = read(
    paragraph(drawing(`${blip}<a:stretch><a:fillRect l="-25000"/></a:stretch></pic:blipFill>`)),
  );

  assert.deepEqual<unknown>(clipped.pictures, {});
  assert.deepEqual<unknown>(
    Object.keys(
      read(paragraph(drawing(`${blip}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>`)))
        .pictures,
    ),
    ["word-picture-1"],
  );

  const cell = `<w:tc><w:tcPr><w:gridSpan w:val="1"/></w:tcPr><w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:rPr><w:b w:val="0"/><w:i w:val="0"/></w:rPr><w:t>reed</w:t></w:r></w:p></w:tc>`;

  const halfRead = read(
    `<w:tbl><w:tr><w:tc>${paragraph(drawing(`${blip}</pic:blipFill>`))}</w:tc></w:tr>${`<w:tr>${cell.repeat(6)}</w:tr>`.repeat(6000)}</w:tbl>`,
  );

  assert.equal(halfRead.cut, true);
  assert.deepEqual<unknown>(halfRead.pictures, {});
});
