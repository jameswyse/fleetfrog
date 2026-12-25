import { assert, test } from "ubqtest";

import { visibleText } from "./visibleText.ts";

test("a page's text is what a browser shows, in the lines it shows it on", () => {
  const page = `<!-- draft <b>note</b> --><HEAD><title>Pond &amp; reeds</title><style>p{}</style></HEAD>
    <p class="wide">Cut  the
      <em>tall</em> reeds&#33; &#x1F438;</p><ul><li>One<li>Two</ul><script>if (a<b) "<p>no</p>"</script>`;

  assert.equal(visibleText("index.html", page), "Pond & reeds\nCut the tall reeds! 🐸\nOne\nTwo");
});

test("a page can't put text in the search that the database refuses", () => {
  assert.equal(visibleText("a.htm", "&#0; &#xD800; &#x110000;"), "&#0; &#xD800; &#x110000;");
});

test("only web pages have separate visible text", () => {
  assert.equal(visibleText("notes.md", "Use <b> here"), null);
});
