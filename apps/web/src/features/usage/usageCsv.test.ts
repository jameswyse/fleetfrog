import { assert, test } from "ubqtest";

import { usageCsv } from "./usageCsv.ts";

const counts = {
  sessions: 2,
  input: 1200,
  cacheRead: 90,
  cacheWrite: 0,
  output: 5,
  reasoning: null,
  cost: 12.345678,
  cacheSaving: -0.5,
  cacheHitRate: 0.075,
  unpriced: 0,
};

const period = {
  from: "2026-03-30",
  to: "2026-04-01",
  by: "model",
  total: { ...counts, sessions: 3, cost: 32.345678, unpriced: 1295 },
  agents: [],
  groups: [
    { ...counts, id: '=HYPERLINK("https://example.test"),heron' },
    { ...counts, id: "swift", cost: 20 },
    { ...counts, id: null, cost: null, cacheSaving: null, cacheHitRate: null, unpriced: 1295 },
  ],
  series: [],
  topSessions: { cost: [], tokens: [] },
  uncounted: 0,
  claudeUsageMayBeIncompleteBefore: null,
  scope: { range: "month" },
} as const;

const names = { snapshot: null, fleet: null };

test("the export has whole amounts in the table's order and its total, and a name can't run as a formula", () => {
  assert.deepEqual(usageCsv(period, { names, sort: "cost", ascending: false }), {
    name: "usage-by-model-2026-03-30-to-2026-04-01.csv",
    text: [
      '\uFEFF"Model","Sessions","Input tokens","Cache read tokens","Cache write tokens","Output tokens","Reasoning tokens","Total tokens","Tokens with no price","Estimated cost (USD)","Cache savings (USD)","Cache hit rate (%)"',
      '"swift",2,1200,90,0,5,,1295,0,20,-0.5,7.5',
      `"'=HYPERLINK(""https://example.test""),heron",2,1200,90,0,5,,1295,0,12.345678,-0.5,7.5`,
      '"Unknown model",2,1200,90,0,5,,1295,1295,,,',
      '"Total",3,1200,90,0,5,,1295,1295,32.345678,-0.5,7.5',
      "",
    ].join("\r\n"),
  });
});

test("days export as dates a spreadsheet can sort", () => {
  const byDay = { ...period, by: "day", groups: [{ ...counts, id: "2026-03-31" }] } as const;

  assert.match(
    usageCsv(byDay, { names, sort: "name", ascending: false }).text,
    /^"2026-03-31",2,/mu,
  );
});

test("speed exports the premium separately without adding it to cost", () => {
  const speed = {
    ...period,
    by: "speed",
    groups: [{ ...counts, id: "fast", extraForFast: 6.172839 }],
    total: counts,
  } as const;

  const { text } = usageCsv(speed, { names, sort: "cost", ascending: false });
  assert.match(
    text,
    /"Extra for fast \(USD\)"\r\n"Fast",.*12\.345678,-0\.5,7\.5,6\.172839\r\n"Total",.*12\.345678,-0\.5,7\.5,6\.172839/u,
  );
});
