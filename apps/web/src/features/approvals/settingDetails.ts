import { externalLink, guideLink } from "#/ui/guideLink.ts";
import { TextField } from "#/ui/TextField.ts";
import { sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import {
  githubGuide,
  tailscaleGuide,
  boatGuide,
  exeDevGuide,
  flyGuide,
} from "../settings/connections/credentialGuide.ts";

import type { Html } from "effect/ui/html";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { BackupPlan, RequestedSetting } from "@fleetfrog/protocol/dashboard/settingApproval";

type Review = Extract<ApprovalFindings, { _tag: "ChangeSettings" }>;

const guides = { boat: boatGuide, exeDev: exeDevGuide, fly: flyGuide };

function backupPlan<M>(h: Html.H<M>, title: string, plan: BackupPlan) {
  const {
    endpoint,
    region,
    bucket,
    folder,
    every,
    hour,
    timeZone,
    keep,
    keepDaily,
    keepWeekly,
    keepMonthly,
    keepYearly,
  } = plan;

  return h.div.class("space-y-1").children(
    h.h3.class("font-medium").children(title),
    h.p
      .attr("dir", "ltr")
      .class("font-mono text-xs")
      .children(new URL(endpoint).origin, "/", bucket, folder && "/" + folder),
    h.p.children(
      `Region ${region}. Every ${every} at ${String(hour).padStart(2, "0")}:00 (${timeZone}).`,
    ),
    h.p.children(
      `Keep the latest ${keep}, ${keepDaily} daily, ${keepWeekly} weekly, ${keepMonthly} monthly and ${keepYearly} yearly. One backup can count towards several limits.`,
    ),
  );
}

export function settingDetails<M>(
  h: Html.H<M>,
  { change, connected, login, ignored, backups, encrypted }: Review,
) {
  const encryption = encrypted
    ? "New backups are encrypted."
    : "Anyone who can read the bucket can read everyone's data and connect as your machines.";

  const current = backups && backupPlan(h, "Current destination and schedule", backups);

  switch (change._tag) {
    case "ConnectGithub":
      return [
        h.p.children(
          connected ? `Replace the token saved for ${login}.` : "Add a GitHub connection.",
          " Everyone who can see a repository in FleetFrog will see its open pull requests.",
        ),
      ];
    case "DisconnectGithub":
      return [
        h.p.children(
          `Forget the token from ${login} for ${change.input.disconnectOwner}. To revoke the token, remove it on GitHub too.`,
        ),
      ];
    case "ConnectTailscale":
      return [
        h.p.children(
          connected
            ? "Replace the saved client secret. Ignored devices stay hidden."
            : "Connect Tailscale so admins can see device details and key expiry warnings.",
        ),
      ];
    case "DisconnectTailscale":
      return [
        h.p.children(
          `Forget the client secret and the list of ignored devices (${ignored}). Key expiry warnings will stop. Revoke the credential on Tailscale too to stop it working elsewhere.`,
        ),
      ];
    case "ConnectSandboxes":
      return [
        h.p.children(
          connected
            ? "Replace the saved credential."
            : `Show admins your ${sandboxProviderNames[change.input.provider]} machines in Cloud sandboxes.`,
        ),
      ];
    case "DisconnectSandboxes":
      return [
        h.p.children(
          `Forget the saved credential and hide this provider in Fleet. To revoke access elsewhere, remove the credential on ${sandboxProviderNames[change.input.disconnectProvider]} too.`,
        ),
      ];
    case "SetBackups":
      return [
        current,
        backupPlan(h, "Proposed destination and schedule", change.input),
        h.p.children(
          change.input.replaceKeys
            ? "Use the new access keys you enter below. "
            : "Keep the saved access keys. ",
          encryption,
        ),
        h.p.children(
          "FleetFrog can back up straight away and delete older backups outside these limits. Check that you control this destination.",
        ),
      ];
    case "TurnOffBackups":
      return [
        current,
        h.p.children(
          "Stop scheduled backups and forget the access keys. Files already in the bucket stay there.",
        ),
      ];
    case "BackUpNow":
      return [
        current,
        h.p.children(encryption, " Older backups outside these limits may be deleted."),
        h.p.children(
          "Changing backup settings can cancel this run. Check Backups for a new successful upload.",
        ),
      ];
    case "ShowBackupKey":
      return [
        h.p.children(
          "Show the decryption key only to you on this page. Keep it out of chat. Anyone with this key can open your encrypted backups.",
        ),
      ];
    case "SetBackupEncryption":
      return [
        current,
        h.p.children(
          change.input.encrypted
            ? "New backups will be encrypted. Save your key before you approve."
            : "New backups will be unencrypted. Anyone who can read the bucket can read everyone's data and connect as your machines.",
          " Backups already in the bucket stay as they are.",
        ),
      ];
    default:
      return change satisfies never;
  }
}

function connectionGuide(change: RequestedSetting) {
  if (change._tag === "ConnectGithub") {
    return githubGuide;
  }

  if (change._tag === "ConnectTailscale") {
    return tailscaleGuide;
  }

  if (change._tag === "ConnectSandboxes") {
    return guides[change.input.provider];
  }

  return null;
}

export function credentialFields<M>(
  h: Html.H<M>,
  change: RequestedSetting,
  { disabled }: { disabled: boolean },
) {
  const field = (label: string, name: string, placeholder?: string) =>
    TextField(h, {
      name,
      label,
      element: h.input.attrs({
        type: "password",
        autocomplete: "off",
        autocapitalize: "none",
        spellcheck: "false",
        required: "",
        readonly: disabled ? "" : undefined,
        placeholder,
      }),
    });

  if (change._tag === "SetBackups" && change.input.replaceKeys) {
    return [
      h.p.children(
        "Create a dedicated user. Give its key permission to list, read, write and delete objects only in this bucket. On AWS, also allow s3:ListBucketMultipartUploads and s3:AbortMultipartUpload.",
      ),
      externalLink(
        h,
        "Choose or create an IAM user on AWS",
        "https://console.aws.amazon.com/iam/home#/users",
      ),
      guideLink(h, "Other S3-compatible providers", "backups.md#back-up-to-a-bucket-automatically"),
      field("Access key ID", "accessKeyId"),
      field("Secret access key", "credential"),
    ];
  }

  const guide = connectionGuide(change);

  if (!guide) {
    return [];
  }

  const account = change._tag === "ConnectGithub" ? change.input.owner : null;
  const { text, href } = guide.create(account, []);

  return [
    h.div.class("space-y-2 text-ink-muted").children(
      guide.explain({ account, connected: true, dialog: null }).map((line) => h.p.children(line)),
      change._tag === "ConnectGithub" &&
        h.p.children(
          "Optional read permissions include Actions for jobs, and Plan (personal) or Administration (organisation) for costs.",
        ),
    ),
    guide.command &&
      h.code.class("block rounded-md bg-fill p-3 text-xs select-all").children(guide.command),
    externalLink(h, text, href),
    field(guide.label, "credential", guide.placeholder),
  ];
}
