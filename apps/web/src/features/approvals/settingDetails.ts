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

type Row = readonly [label: string, value: string];

const changeTo = (before: string | number, after: string | number) => `${before} → ${after}`;

const destination = ({ endpoint, bucket, folder }: BackupPlan) =>
  `${new URL(endpoint).origin}/${bucket}${folder ? "/" + folder : ""}`;

const schedule = ({ every, hour, timeZone }: BackupPlan) =>
  `Every ${every} at ${String(hour).padStart(2, "0")}:00 (${timeZone})`;

const limits = [
  ["keep", "Latest"],
  ["keepDaily", "Daily"],
  ["keepWeekly", "Weekly"],
  ["keepMonthly", "Monthly"],
  ["keepYearly", "Yearly"],
] as const;

export function destructiveSetting({ change, backups }: Review) {
  if (change._tag === "SetBackups") {
    return (
      !backups ||
      destination(backups) !== destination(change.input) ||
      schedule(backups) !== schedule(change.input) ||
      limits.some(([key]) => change.input[key] < backups[key])
    );
  }

  return (
    change._tag === "DisconnectGithub" ||
    change._tag === "DisconnectTailscale" ||
    change._tag === "DisconnectSandboxes" ||
    change._tag === "TurnOffBackups" ||
    change._tag === "BackUpNow"
  );
}

function retention(plan: BackupPlan) {
  return limits
    .flatMap(([key, label]) => (plan[key] > 0 ? [`${plan[key]} ${label.toLowerCase()}`] : []))
    .join(" · ");
}

function backupChanges(
  current: BackupPlan | null,
  next: BackupPlan & { readonly replaceKeys: boolean },
): Row[] {
  if (!current) {
    return [
      ["Backups", changeTo("Off", "On")],
      ["Endpoint", new URL(next.endpoint).origin],
      ["Bucket", next.bucket],
      ...(next.folder ? [["Folder", next.folder] as const] : []),
      ["Region", next.region],
      ["Schedule", schedule(next)],
      ["Keep", retention(next)],
    ];
  }

  const from = destination(current);
  const to = destination(next);
  const keepBefore = retention(current);
  const keepAfter = retention(next);
  const rows: Row[] = [["Destination", from === to ? to : changeTo(from, to)]];

  const compare = (label: string, before: string, after: string) => {
    if (before !== after) {
      rows.push([label, changeTo(before, after)]);
    }
  };

  compare("Region", current.region, next.region);
  compare("Schedule", schedule(current), schedule(next));

  if (next.replaceKeys) {
    rows.push(["Access keys", changeTo("Saved", "New")]);
  }

  if (from === to && keepBefore === keepAfter && rows.length === 1) {
    rows.push(["Settings", "No changes"]);
  }

  rows.push(["Keep", keepBefore === keepAfter ? keepAfter : changeTo(keepBefore, keepAfter)]);

  return rows;
}

const exposure = "Bucket readers can access all data and impersonate machines.";

const details = (rows: Row[], ...warnings: string[]) => ({ rows, warnings });

export function settingDetails({ change, connected, login, ignored, backups, encrypted }: Review) {
  const target: Row[] = backups ? [["Destination", destination(backups)]] : [];
  const token = login ? `Saved for ${login}` : "None";
  const encryption: Row = ["Encryption", encrypted ? "On" : "Off"];
  const credential = changeTo(connected ? "Saved" : "None", "New");
  const backupWarnings = encrypted ? [] : [exposure];

  switch (change._tag) {
    case "ConnectGithub":
      return details(
        [["Token", changeTo(token, "New")]],
        "Repository viewers will see open pull requests.",
      );
    case "DisconnectGithub":
      if (!connected) {
        return details([["Connection", "Off"]]);
      }

      return details(
        [["Token", changeTo(token, "Removed")]],
        "Disconnecting does not revoke the GitHub token.",
      );
    case "ConnectTailscale":
      return details([["Client secret", credential]]);
    case "DisconnectTailscale":
      if (!connected) {
        return details([["Connection", "Off"]]);
      }

      return details(
        [
          ["Client secret", changeTo("Saved", "Removed")],
          ...(ignored ? [["Ignored devices", changeTo(ignored, 0)] as const] : []),
        ],
        "Key expiry warnings stop. Tailscale keeps the credential.",
      );
    case "ConnectSandboxes":
      return details([[guides[change.input.provider].label, credential]]);
    case "DisconnectSandboxes":
      if (!connected) {
        return details([["Connection", "Off"]]);
      }

      return details(
        [[guides[change.input.disconnectProvider].label, changeTo("Saved", "Removed")]],
        `Fleet hides ${sandboxProviderNames[change.input.disconnectProvider]} machines. The credential is not revoked.`,
      );
    case "SetBackups":
      return details([...backupChanges(backups, change.input), encryption], ...backupWarnings);
    case "TurnOffBackups":
      if (!backups) {
        return details([["Backups", "Off"]]);
      }

      return details(
        [
          ...target,
          ["Schedule", changeTo(schedule(backups), "Off")],
          ["Access keys", changeTo("Saved", "Removed")],
        ],
        "Existing backups stay in the bucket.",
      );
    case "BackUpNow":
      if (!backups) {
        return details([["Backups", "Off"]]);
      }

      return details(
        [...target, ["Keep", retention(backups)], encryption],
        ...backupWarnings,
        "Changing settings can cancel this backup.",
      );
    case "ShowBackupKey":
      if (!encrypted) {
        return details([encryption]);
      }

      return details(
        [["Backup key", changeTo("Hidden", "Visible")]],
        "Anyone with this key can decrypt your backups.",
      );
    case "SetBackupEncryption":
      if (encrypted === change.input.encrypted) {
        return details([encryption]);
      }

      return details(
        [
          ...target,
          ["Encryption", change.input.encrypted ? changeTo("Off", "On") : changeTo("On", "Off")],
        ],
        change.input.encrypted ? "You need the key to restore new backups." : exposure,
      );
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
        "This bucket only · List, read, write, delete. AWS also requires s3:ListBucketMultipartUploads and s3:AbortMultipartUpload.",
      ),
      externalLink(
        h,
        "Create a dedicated AWS IAM user",
        "https://console.aws.amazon.com/iam/home#/users",
      ),
      guideLink(h, "Other S3 providers", "backups.md#back-up-to-a-bucket-automatically"),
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
    h.p.class("text-ink-muted").children(guide.permissions),
    guide.command &&
      h.code.class("block rounded-md bg-fill p-3 text-xs select-all").children(guide.command),
    externalLink(h, text, href),
    field(guide.label, "credential", guide.placeholder),
  ];
}
