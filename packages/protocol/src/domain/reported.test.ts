import { Schema } from "effect";
import { assert, describe, test } from "ubqtest";

import { ScanReport } from "../agent/rpcs.ts";
import { maximumReportedItems, maximumReportedText } from "./reported.ts";

const ReportJson = Schema.toCodecJson(ScanReport);
const decodeReport = Schema.decodeUnknownSync(ReportJson);

describe("reported text and lists", () => {
  test("cuts a report's long text and long lists rather than refusing it", () => {
    const report = decodeReport({
      _tag: "Status",
      changed: [],
      removedPaths: [
        "x".repeat(maximumReportedText + 1),
        ...Array.from({ length: maximumReportedItems }, (_, index) => `/home/a/${index}`),
      ],
      completedAt: "2026-10-03T00:00:00.000Z",
    });

    assert(report._tag === "Status");
    assert.equal(report.removedPaths.length, maximumReportedItems);
    assert.equal(report.removedPaths[0]?.length, maximumReportedText);
  });

  test("keeps a report within the limits as it was", () => {
    const report = {
      _tag: "Status",
      changed: [],
      removedPaths: ["/home/a/shop"],
      completedAt: "2026-10-03T00:00:00.000Z",
    };

    assert.deepEqual(Schema.encodeSync(ReportJson)(decodeReport(report)), report);
  });
});
