import { Redacted } from "effect";

import { Button } from "#/ui/Button.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import { agentInstructions } from "./agentInstructions.ts";

import type { Html } from "effect/ui/html";

export function connectClient<M>(
  h: Html.H<M>,
  { address, onCreateToken }: { readonly address: string; readonly onCreateToken: () => M },
) {
  return SettingsSection(h, {
    title: "Connect a client",
    status: guideLink(h, "Setup guide on GitHub", "mcp.md"),
    children: [
      SettingsRow(h, {
        title: "MCP address",
        description: h.span.children(
          "Add it to your client, then sign in when asked.",
          h.code
            .attrs({ dir: "ltr", translate: "no" })
            .class("mt-1 block font-mono text-xs text-ink select-all")
            .children(address),
        ),
        control: CopyButton(h, {
          key: "copy-address",
          props: {
            text: Redacted.make(address),
            label: "Copy address",
            tone: "secondary",
            whenCopied: "Copied the address",
            whenRefused: "Couldn’t copy. Select the address and copy it yourself.",
          },
        }),
      }),
      SettingsRow(h, {
        title: "Token",
        description:
          "For fleetfrog-cli, a client that can’t sign in, or one that should see only some projects.",
        control: Button(h).on("click", onCreateToken).children("Create token"),
      }),
      agentInstructions(h),
    ],
  });
}
