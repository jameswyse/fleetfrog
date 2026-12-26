import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import { demoToolVersion } from "./demoSessionData.ts";

import type { DemoMachineKey } from "./demoFleetData.ts";

const servers: ReadonlyArray<DemoMachineKey> = ["homelab", "nas", "dns-primary", "dns-backup"];

const otherVersions: Partial<Record<HistoryTool, Partial<Record<DemoMachineKey, string | null>>>> =
  {
    deepseek: { macbook: "0.3.0", studio: "0.3.0", workstation: "0.3.0-rc.4" },
    "grok-build": { macbook: "1.0.116", studio: "1.0.116" },
    opencode: { macbook: "2.6.7", workstation: "2.6.7", homelab: "2.6.7" },
    "kimi-code": { workstation: null },
  };

export const demoCodingAgents = (machine: DemoMachineKey): ReadonlyArray<CodingAgentProgram> =>
  HistoryTool.literals.map((tool) => {
    const version = servers.includes(machine)
      ? otherVersions[tool]?.[machine]
      : (demoToolVersion(machine, tool) ?? otherVersions[tool]?.[machine]);

    return version === undefined
      ? CodingAgentProgram.cases.NotInstalled.make({ tool })
      : CodingAgentProgram.cases.Installed.make({ tool, version });
  });
