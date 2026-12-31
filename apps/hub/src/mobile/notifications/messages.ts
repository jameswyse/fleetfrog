import { DateTime } from "effect";

import { showUnseen } from "../../approvals/untrustedText.ts";

import type { MenuBarReading } from "@fleetfrog/protocol/agent/menuBar";

import type { Notification } from "./applePush.ts";

type Reset = MenuBarReading["resets"][number];

const providers = {
  "claude-code": "Claude",
  codex: "Codex",
  "grok-build": "Grok",
  antigravity: "Antigravity",
};

export const approvalMessage: Notification = {
  topic: "approvals",
  title: "FleetFrog",
  body: "A request is waiting for your review.",
};

function describeReset(reset: Reset, zone: DateTime.TimeZone) {
  const { tool, accountNumber, kind, limits, everyLimit, nextResetAt } = reset;
  const provider = providers[tool] + (accountNumber ? ` ${accountNumber}'s` : "");
  const one = limits.length === 1;

  const news =
    kind === "early"
      ? one
        ? "limit reset early!"
        : "limits reset early!"
      : one
        ? "limit has reset!"
        : "limits have reset!";

  const next =
    nextResetAt &&
    DateTime.format(DateTime.setZone(nextResetAt, zone), {
      locale: "en-AU",
      weekday: "short",
      day: "numeric",
      month: "short",
    });

  const which = new Intl.ListFormat("en-AU").format(limits);

  const detail = [
    !everyLimit && which.length <= 160 && showUnseen(which),
    kind === "early" && everyLimit && "A nice surprise",
    kind === "saved" && "Used a saved reset",
    next && "Next reset " + next.replace(",", ""),
  ]
    .filter(Boolean)
    .join(". ");

  return { title: provider + " " + news, body: detail };
}

export function resetMessage(
  resets: readonly [Reset, ...Reset[]],
  zone: DateTime.TimeZone,
): Notification {
  const [first, ...others] = resets;
  const single = describeReset(first, zone);

  if (others.length === 0) {
    return { topic: "resets", ...single };
  }

  const names = new Set(resets.map((reset) => providers[reset.tool]));

  return {
    topic: "resets",
    title: "Your limits have reset",
    body: new Intl.ListFormat("en-AU").format(names),
  };
}
