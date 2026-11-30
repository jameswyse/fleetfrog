import { assert, describe, test } from "ubqtest";

import { makeActionOutput } from "./actionOutput.ts";

describe("makeActionOutput", () => {
  test("cuts a line at the limit and keeps the next whole", () => {
    const output = makeActionOutput();

    output.write("a".repeat(70 * 1024));
    output.write("more\nnext\n");

    const tail = output.tail();

    assert.equal(tail.length, 2);
    assert.equal(tail[0]?.length, 64 * 1024);
    assert.equal(tail[1], "next");
  });

  test("removes credentials from the lines sent to the hub", () => {
    const output = makeActionOutput();

    output.write("Fetching https://a:b@host/one\nhttps://c:d@host/two");

    assert.equal(output.progress(), "https://host/two");
    assert.deepEqual(output.tail(), ["Fetching https://host/one", "https://host/two"]);
  });
});
