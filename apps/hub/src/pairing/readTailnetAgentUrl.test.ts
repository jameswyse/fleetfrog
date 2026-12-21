import { assert, describe, test } from "ubqtest";

import { agentUrlFromServeConfig } from "./readTailnetAgentUrl.ts";

describe("agentUrlFromServeConfig", () => {
  test("picks the HTTPS port that forwards to the agent port", () => {
    const config = {
      Web: {
        "fleetfrog.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:7420" } } },
        "fleetfrog.tail1234.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:7421" } } },
      },
    };

    assert.equal(agentUrlFromServeConfig(config, 7421), "wss://fleetfrog.tail1234.ts.net:8443");
  });

  test("leaves out port 443", () => {
    const config = {
      Web: {
        "hub.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://localhost:7421" } } },
      },
    };

    assert.equal(agentUrlFromServeConfig(config, 7421), "wss://hub.tail1234.ts.net");
  });

  test("finds nothing when Serve forwards only other servers", () => {
    const config = {
      Web: {
        "epicdev.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } },
      },
    };

    assert.equal(agentUrlFromServeConfig(config, 7421), null);
    assert.equal(agentUrlFromServeConfig({}, 7421), null);
  });
});
