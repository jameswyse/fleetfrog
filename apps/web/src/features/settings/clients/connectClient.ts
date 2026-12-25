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
    status: guideLink(h, "Setup guide", "mcp.md"),
    children: [
      SettingsRow(h, {
        title: "MCP address",
        description: h.span.children(
          h.code
            .attrs({ dir: "ltr", translate: "no" })
            .class("block font-mono text-xs text-ink select-all")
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
          "For fleetfrog-cli, a client that can’t sign in, or access to only some projects.",
        control: Button(h).on("click", onCreateToken).children("Create token"),
      }),
      agentInstructions(h),
    ],
  });
}
