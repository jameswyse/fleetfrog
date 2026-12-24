import { assert, test } from "ubqtest";

import { hasScripts, inertHtml } from "./inertHtml.ts";

const scriptsOff = { runsScripts: false };

test("a tag that could contact another site gets a harmless first attribute, which browsers keep over a later one", () => {
  for (const [saved, served] of [
    [
      '<link rel="preconnect" href="//a.test">',
      '<link rel=stylesheet  rel="preconnect" href="//a.test">',
    ],
    ["<LINK/rel=preconnect>", "<LINK rel=stylesheet /rel=preconnect>"],
    ["<link\nrel=dns-prefetch>", "<link rel=stylesheet \nrel=dns-prefetch>"],
    ['<iframe srcdoc="&lt;link&gt;">', '<iframe srcdoc  srcdoc="&lt;link&gt;">'],
    ["<frame src=//a.test>", "<frame src=about:blank  src=//a.test>"],
    ["<meta name=referrer content=unsafe-url>", "<meta name  name=referrer content=unsafe-url>"],
    ["<a href=//a.test>", "<a rel=noreferrer  href=//a.test>"],
  ] as const) {
    assert.equal(inertHtml(saved, scriptsOff), served);
  }
});

test("a page keeps its text, its colour scheme and tags that only start the same way", () => {
  for (const html of [
    '<meta name="color-scheme" content="light dark">',
    "<article><abbr>PSU</abbr> &lt;link rel=icon&gt;</article>",
  ]) {
    assert.equal(inertHtml(html, scriptsOff), html);
  }
});

test("a script that compares two values still works when scripts are on", () => {
  const html = "<script>for (let i = 0; i<a ; i++) total += i<a/2 ? 1 : 0;</script>";

  assert.equal(inertHtml(html, { runsScripts: true }), html);
});

test("only a page with scripts is said to have them", () => {
  for (const html of [
    "<script src=app.js></script>",
    '<body onload="start()">',
    '<a href="javascript:start()">Start</a>',
  ]) {
    assert.equal(hasScripts(html), true, html);
  }

  for (const html of [
    "<style>p { color: red }</style><p>A description of only = signs, typescript and one = two.</p>",
    '<link rel="stylesheet" href="site.css"><p data-on="1">Pump</p>',
  ]) {
    assert.equal(hasScripts(html), false, html);
  }
});
