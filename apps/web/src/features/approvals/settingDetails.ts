import { AppRoute } from "#/app/routes.ts";
import { shownFolder } from "#/features/settings/agents/shownFolder.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { externalLink, guideLink } from "#/ui/guideLink.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  permissionNames,
  consequences,
  libraryFolderWarnings,
} from "@fleetfrog/protocol/domain/agentSettings";
import { sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import { purposeLabels } from "../fleet/PurposeSelect.ts";
import { limits, retention, schedule } from "../settings/backups/backupSummary.ts";
import {
  githubGuide,
  tailscaleGuide,
  boatGuide,
  exeDevGuide,
  flyGuide,
} from "../settings/connections/credentialGuide.ts";
import { describeAllowance } from "../settings/library/storageAllowance.ts";

import type { Html } from "effect/ui/html";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { BackupPlan, RequestedSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import type { BackupPolicy } from "@fleetfrog/protocol/domain/backup";

type Review = Extract<ApprovalFindings, { _tag: "ChangeSettings" }>;

const guides = { boat: boatGuide, exeDev: exeDevGuide, fly: flyGuide };

type Row = readonly [
  label: string,
  value: string | { readonly text: string; readonly href: string },
  tone?: "changed" | "quiet",
  detail?: string | undefined,
];

const changeTo = (before: string | number, after: string | number) => `${before} → ${after}`;

const destination = ({ endpoint, bucket, folder }: BackupPlan) =>
  `${new URL(endpoint).origin}/${bucket}${folder ? "/" + folder : ""}`;

const dangerLabels: Partial<Record<RequestedSetting["_tag"], string>> = {
  DeleteProjectGroup: "Delete group",
  DeleteUser: "Delete user",
  RevokeClient: "Revoke access",
  DisconnectGithub: "Disconnect GitHub",
  DisconnectTailscale: "Disconnect Tailscale",
  TurnOffBackups: "Turn off backups",
  DisableBackupFolder: "Turn off folder",
  BackUpToFolder: "Back up now",
  SetBackupSchedule: "Save schedule",
  SetBackupFolder: "Save folder",
  BackUpNow: "Back up now",
};

export function destructiveLabel({ change, backups }: Review) {
  if (change._tag === "SetBackups") {
    return !backups ||
      destination(backups) !== destination(change.input) ||
      schedule(backups) !== schedule(change.input) ||
      limits.some(([key]) => change.input[key] < backups[key])
      ? "Save backup settings"
      : null;
  }

  if (change._tag === "DisconnectSandboxes") {
    return "Disconnect " + sandboxProviderNames[change.input.disconnectProvider];
  }

  return dangerLabels[change._tag] ?? null;
}

function backupChanges(
  current: BackupPlan | null,
  next: BackupPlan & { readonly replaceKeys: boolean },
  previous: BackupPolicy | undefined,
): Row[] {
  if (!current) {
    const value = (display: (policy: BackupPolicy) => string) => {
      const before = previous && display(previous);
      const after = display(next);

      return before && before !== after ? changeTo(before, after) : after;
    };

    return [
      ["Bucket backups", changeTo("Off", "On")],
      ["Endpoint", new URL(next.endpoint).origin],
      ["Bucket", next.bucket],
      ...(next.folder ? [["Folder", next.folder] as const] : []),
      ["Region", next.region],
      ["Schedule", value(schedule)],
      ["Keep", value(retention)],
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

function accessRows({ client, clientHint, change, projectNames }: Review) {
  const changed: Row[] = [];
  const rows: Row[] = [];
  const name = (client?.label ?? "Unnamed client") + (clientHint ? " (" + clientHint + ")" : "");

  if (client) {
    if (
      change._tag === "UpdateClient" &&
      change.input.label &&
      client.label !== change.input.label
    ) {
      changed.push(["Client", changeTo(name, change.input.label), "changed"]);
    } else {
      rows.push(["Client", name]);
    }

    if (client.signedIn) {
      rows.push(["Signed in through", client.signedIn.through]);
    }
  }

  if (change._tag !== "CreateToken" && change._tag !== "UpdateClient") {
    return rows;
  }

  const next = change.input;

  if (change._tag === "CreateToken") {
    rows.push(["Client", change.input.label, "changed"]);
  }

  const projects = (ids: typeof next.projects) =>
    ids === "all"
      ? "All, including future projects"
      : ids.map((id) => projectNames?.[id] ?? id).join(", ");

  const compare = (label: string, before: string | undefined, after: string, detail?: string) => {
    if (before !== undefined && before !== after) {
      changed.push([label, changeTo(before, after), "changed", detail]);
    } else {
      rows.push([label, after, !client && after === "Yes" ? "changed" : "quiet", detail]);
    }
  };

  const on = (value: boolean | undefined) => (value ? "Yes" : "No");
  const all = next.projects === "all";
  const edit = client?.access === "edit";
  const previousAll = client?.projects === "all";

  const library = (every: boolean) =>
    edit ? "Read, save and archive" : every ? "Read all items" : "Read selected projects’ items";

  const fleet = (every: boolean) =>
    every ? "All machines and repos" : "Linked machines and repos";

  const sameProjects =
    client &&
    client.projects !== "all" &&
    next.projects !== "all" &&
    client.projects.toSorted().join() === next.projects.toSorted().join();

  compare(
    "Projects",
    client && projects(client.projects),
    projects(sameProjects ? client.projects : next.projects),
  );
  rows.push(["Project access", edit ? "Read and edit" : "Read only", "quiet"]);
  compare("Library", client && library(previousAll), library(all));
  compare("Fleet", client && fleet(previousAll), fleet(all));
  const history = change._tag === "UpdateClient" && change.input.historyRead;
  const scope = (every: boolean) => (every ? "All projects" : "Selected projects");
  const moved = history && client?.historyRead && all !== previousAll;
  compare(
    "Read sessions",
    client && (moved ? scope(previousAll) : on(client.historyRead)),
    moved ? scope(all) : on(history),
    history
      ? all
        ? "Prompts, tool results, usage, plan limits, credits and spending"
        : "Prompts, tool results and usage"
      : undefined,
  );
  compare("Change settings", client && on(client.settingsWrite), on(next.settingsWrite));
  compare("Repo and machine actions", client && on(client.fleetActions), on(next.fleetActions));

  if (client?.containerControl) {
    compare("Control Docker containers", on(true), on(all));
  }

  if (client?.containerCleanup) {
    compare("Request Docker clean-up", on(true), on(all));
  }

  if (client?.skillsEdit) {
    compare("Edit skills", on(true), on(all));
  }

  if (client?.containersRead) {
    compare("Read Docker inventory", on(true), on(all));
  }

  return [...changed, ...rows];
}

function userRows({ user }: Review): Row[] {
  return user
    ? [
        ["Name", user.displayName],
        ["Email", user.email],
      ]
    : [];
}

function moveAccess(move: NonNullable<Review["moveReview"]>) {
  const { source, destination: project } = move;

  if (move.copies > 0) {
    return `Clients with session access to ${project} can read each copy if they also have access to its previous projects.`;
  }

  if (move.earlier || (move.from && !source)) {
    return `Only clients with session access to ${project} and all previous projects will be able to read this conversation.`;
  }

  return source
    ? `Only clients with session access to both ${source} and ${project} will be able to read this conversation.`
    : `Clients with session access to ${project} will be able to read this conversation.`;
}

export function settingDetails(review: Review) {
  const {
    change,
    connected,
    login,
    ignored,
    backups,
    mounted,
    encrypted,
    problemReview: problem,
  } = review;

  const folder: Row[] = mounted
    ? [
        ["Mounted folder", "/backups"],
        ["Drive ID", mounted.drive.volume],
      ]
    : [];

  const target: Row[] = backups ? [["Destination", destination(backups)]] : [];
  const token = login ? `Saved for ${login}` : "None";
  const encryption: Row = ["Encryption", encrypted ? "On" : "Off"];
  const credential = changeTo(connected ? "Saved" : "None", "New");
  const backupWarnings = encrypted ? [] : [exposure];

  if (change._tag === "ChangeAgent") {
    const op = change.input.operation;
    const rows: Row[] = [["Machine", review.host?.name ?? "Unavailable"]];

    if (op._tag === "Permission") {
      rows.push([permissionNames[op.tier], op.allow ? "Turn on" : "Turn off", "changed"]);

      for (const root of review.transferFolders ?? []) {
        rows.push(["Folder", shownFolder(root)]);
      }

      return details(rows, op.allow ? consequences[op.tier] : "Work already running may finish.");
    }

    rows.push(["Folder", shownFolder(op.path), "changed"]);

    const saved = op._tag === "ShowInLibrary" ? review.transferFolders : undefined;

    for (const root of saved ?? []) {
      rows.push(["Saved folder", shownFolder(root)]);
    }

    const receives = op._tag === "RemoveTransferFolder" && op.receive;

    return details(
      rows,
      {
        RemoveTransferFolder: receives
          ? "Stop receiving files here. Existing files stay in place."
          : "Stop sending files from here. Existing files stay in place.",
        Exclude: "Stop collecting sessions here. Existing sessions stay on the hub.",
        Include: "Past and future sessions here can be sent to the hub.",
        ShowInLibrary: [
          libraryFolderWarnings.ShowInLibrary,
          ...(saved ? [libraryFolderWarnings[saved.length ? "turnsOnSaved" : "turnsOn"]] : []),
        ].join(" "),
        HideFromLibrary: `${libraryFolderWarnings.HideFromLibrary} ${libraryFolderWarnings.lastTurnsOff}`,
      }[op._tag],
    );
  }

  if (change._tag === "SetMachineSessions" || change._tag === "SetSessionCollection") {
    const tool = change._tag === "SetSessionCollection" ? agentNames[change.input.tool] : null;

    const enabled =
      change._tag === "SetMachineSessions" ? change.input.sessions : change.input.enabled;

    const rows: Row[] = [
      ["Machine", review.host?.name ?? "Unavailable"],
      [
        tool ? tool + " sessions" : "Session collection",
        enabled ? "Off → On" : "On → Off",
        "changed",
      ],
    ];

    if (!tool && enabled && review.host) {
      const tools = review.host.sessionCollection
        .filter((c) => c.enabled)
        .map((c) => agentNames[c.tool]);

      rows.push(["Tools", tools.join(", ") || "None"]);
    }

    if (tool && !review.host?.features.sessions) {
      rows.push(["Machine collection", "Off"]);
    }

    return details(
      rows,
      ...(enabled ? [] : ["Sessions missed while collection is off may not be recoverable."]),
    );
  }

  switch (change._tag) {
    case "CreateUser":
      return details([
        ["Name", change.input.displayName],
        ["Email", change.input.email],
        ["Role", "User"],
        ...(change.input.storageAllowanceBytes === undefined ||
        change.input.storageAllowanceBytes === null
          ? []
          : [
              ["Library allowance", describeAllowance(change.input.storageAllowanceBytes)] as const,
            ]),
        ...(!change.input.setPassword ? [["Password", "None"] as const] : []),
      ]);

    case "UpdateUser": {
      const rows: Row[] = [];
      const previous = review.user;

      for (const [field, label] of [
        ["displayName", "Name"],
        ["email", "Email"],
      ] as const) {
        const before = previous?.[field];
        const next = change.input[field] ?? before;

        if (next === undefined) {
          continue;
        }

        if (before === next) {
          rows.push([label, next, "quiet"]);
        } else {
          rows.unshift([label, before ? changeTo(before, next) : next, "changed"]);
        }
      }

      const allowance = change.input.storageAllowanceBytes;
      const before = previous?.storageAllowanceBytes ?? null;

      if (allowance !== undefined && allowance !== before) {
        rows.unshift([
          "Library allowance",
          changeTo(describeAllowance(before), describeAllowance(allowance)),
          "changed",
        ]);
      }

      if (previous?.role === "admin") {
        rows.push(["Current role", "Admin", "quiet"]);
      }

      return details(rows);
    }

    case "DemoteUser":
      return details(
        [...userRows(review), ["Role", "Admin → User", "changed"]],
        "This signs them out of every session.",
      );
    case "DeleteUser":
      return details(
        userRows(review),
        "Their account, projects, sessions and Library files will be deleted permanently.",
      );
    case "SetUserPassword":
      return details(userRows(review), "This signs them out of every session.");
    case "UnlinkTailscale":
      return details(
        [...userRows(review), ["Tailscale", "Linked → Unlinked"]],
        "This signs them out of other sessions.",
      );
    case "EnableTailscale":
      return details([
        ...userRows(review),
        ...(login ? [["Tailscale login", login] satisfies Row] : []),
        ["Tailscale sign-in", "Off → On"],
        ["Who can sign in", "Everyone on the tailnet"],
      ]);
    case "EnablePasswords":
      return details(
        [...userRows(review), ["Password sign-in", "Off → On"]],
        "This signs you out of other sessions.",
      );

    case "DisableSignIn": {
      const method = { passwords: "Password", provider: "OpenID Connect", tailscale: "Tailscale" }[
        change.input.disable
      ];

      if (!connected) {
        return details([[method + " sign-in", "Off"]]);
      }

      return details(
        [[method + " sign-in", "On → Off"]],
        "Everyone except this session will be signed out.",
      );
    }

    case "SetOidcSettings": {
      const next = change.input;
      const before = review.provider;
      const rows: Row[] = [];
      const same: Row[] = [];

      for (const [key, label] of [
        ["providerName", "Provider"],
        ["issuerUrl", "Issuer URL"],
        ["clientId", "Client ID"],
        ["requiredGroup", "Sign-in group"],
      ] as const) {
        const value = next[key] ?? "None";

        if (!before) {
          rows.push([label, value]);
        } else if (before[key] === next[key]) {
          same.push([label, value, "quiet"]);
        } else {
          rows.push([label, changeTo(before[key] ?? "None", value), "changed"]);
        }
      }

      if (before?.adminGroup) {
        same.push(["Admin group", before.adminGroup, "quiet"]);
      }

      if (next.replaceSecret && before) {
        rows.push(["Client secret", "Replace", "changed"]);
      }

      return details(
        [
          ...rows,
          ...(review.providerSignIn === "Enable" ? [["Sign-in", "Off → On"] as const] : []),
          ...same,
        ],
        ...(review.providerSignIn === "Replace"
          ? ["Changing access ends all other sessions."]
          : []),
      );
    }

    case "EnableGravatar":
      return details([
        ["Gravatar", "Off → On"],
        ["Shared with Gravatar", "Email address hashes"],
      ]);

    case "PairMachine": {
      const { purpose, features } = change.input;

      return details([
        ["Purpose", purpose ? purposeLabels[purpose] : "None"],
        ["Repositories", features.repositories ? "On" : "Off"],
        ["Session collection", features.sessions ? "On" : "Off"],
      ]);
    }

    case "ReconnectMachine":
      return details(
        [["Machine", review.host?.name ?? "Unavailable"]],
        "Pairing again replaces the current agent’s access.",
      );

    case "CreateToken":
    case "UpdateClient":
      return details(accessRows(review));
    case "RevokeClient":
      return details(accessRows(review), "This client will lose all access.");

    case "MoveSession": {
      const move = review.moveReview;

      if (!move) {
        return details([]);
      }

      const { title, source, destination: project, copies, subagents } = move;

      return details(
        [
          ["Session", title],
          ["From", source ?? "No project"],
          ["To", project],
          ...(copies ? [["Other copies", String(copies)] as const] : []),
          ...(subagents ? [["Subagents", String(subagents)] as const] : []),
        ],
        moveAccess(move),
      );
    }

    case "DismissProblem":
    case "ReopenProblem":
      return details(
        problem
          ? [
              ["Project", problem.project],
              [
                "Problem",
                {
                  text: problem.title,
                  href: AppRoute.Project.href({
                    params: { projectId: problem.projectId },
                    search: { tab: "problems", problem: change.input.problem },
                  }),
                },
              ],
              ...(problem.description ? [["Description", problem.description] as const] : []),
              ...(problem.workaround ? [["Workaround", problem.workaround] as const] : []),
              ["Reports", String(problem.reports)],
              ...(problem.note ? [["Closing note", problem.note] as const] : []),
            ]
          : [],
        change._tag === "DismissProblem"
          ? "New reports won't reopen this problem."
          : "This removes the closing record and its note.",
      );

    case "DeleteProjectGroup":
      return details(
        review.groupReview
          ? [
              ["Group", review.groupReview.name],
              ["Projects", String(review.groupReview.members)],
            ]
          : [],
        "The projects stay in FleetFrog without a group.",
      );
    case "ChangePassword":
      return details([], "This signs you out everywhere else.");
    case "LinkGithub":
      return details([]);
    case "UnlinkGithub":
      return details([["GitHub username", login ?? "Set"]]);
    case "EnableLibraryScripts":
      return details(
        [["Library scripts", "Off → On"]],
        "Pages can send files and what you type to other sites.",
      );
    case "ShowPersonalDetails":
      return details([["Blur emails and usernames", "On → Off"]]);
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

    case "SetBackupFolder": {
      const plan = backups ?? mounted?.policy ?? review.savedPolicy ?? change.input;

      return details(
        [
          ["Mounted folder", "/backups"],
          [
            "Drive ID",
            mounted ? changeTo(mounted.drive.volume, change.input.volume) : change.input.volume,
          ],
          ["Schedule", schedule(plan)],
          ["Keep", retention(plan)],
          encryption,
        ],
        ...(encrypted ? [] : ["Anyone with the files can read the backups."]),
      );
    }

    case "DisableBackupFolder":
      return details(
        [...folder, ["Folder backups", changeTo("On", "Off")]],
        "Existing backups stay on the drive.",
      );
    case "BackUpToFolder":
      return details([
        ...folder,
        ["Keep", mounted ? retention(mounted.policy) : "Off"],
        encryption,
      ]);

    case "SetBackupSchedule": {
      const old = backups ?? mounted?.policy;

      return details(
        [
          ...target,
          ...folder,
          [
            "Schedule",
            old ? changeTo(schedule(old), schedule(change.input)) : schedule(change.input),
          ],
          [
            "Keep",
            old ? changeTo(retention(old), retention(change.input)) : retention(change.input),
          ],
        ],
        "Older backups outside these limits are deleted.",
      );
    }

    case "SetBackups": {
      const previous = backups ?? mounted?.policy ?? review.savedPolicy;
      const reduces = previous && limits.some(([key]) => change.input[key] < previous[key]);

      return details(
        [
          ...backupChanges(backups, change.input, previous),
          ...(mounted
            ? [["Shared schedule and retention", "Also apply to /backups"] as const]
            : []),
          encryption,
        ],
        ...(reduces ? ["Older backups outside these limits are deleted."] : []),
        ...backupWarnings,
      );
    }

    case "TurnOffBackups":
      if (!backups) {
        return details([["Backups", "Off"]]);
      }

      return details(
        [
          ...target,
          [mounted ? "Bucket backups" : "Schedule", changeTo(schedule(backups), "Off")],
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
          ...folder,
          ["Encryption", change.input.encrypted ? changeTo("Off", "On") : changeTo("On", "Off")],
        ],
        change.input.encrypted
          ? "You need the key to restore new backups."
          : mounted
            ? "Anyone with the files can read the backups."
            : exposure,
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
  { disabled, email }: { disabled: boolean; email: string },
) {
  const field = (label: string, name: string, placeholder?: string, autocomplete = "off") =>
    TextField(h, {
      name,
      label,
      element: h.input.attrs({
        type: "password",
        autocomplete,
        autocapitalize: "none",
        spellcheck: "false",
        required: "",
        readonly: disabled ? "" : undefined,
        placeholder,
      }),
    });

  if (change._tag === "SetOidcSettings" && change.input.replaceSecret) {
    return [field("Client secret", "credential")];
  }

  if (
    change._tag === "SetUserPassword" ||
    change._tag === "EnablePasswords" ||
    (change._tag === "CreateUser" && change.input.setPassword)
  ) {
    return [
      field("New password", "credential", "8 to 256 characters", "new-password"),
      field("Confirm new password", "confirm", undefined, "new-password"),
    ];
  }

  if (change._tag === "ChangePassword") {
    return [
      h.input.attrs({
        hidden: "",
        readonly: "",
        name: "username",
        autocomplete: "username",
        value: email,
      }),
      field("Current password", "currentPassword", undefined, "current-password"),
      field("New password", "credential", "8 to 256 characters", "new-password"),
      field("Confirm new password", "confirm", undefined, "new-password"),
    ];
  }

  if (change._tag === "LinkGithub") {
    return [
      TextField(h, {
        label: "GitHub username",
        name: "credential",
        hint: "Find your pull requests and review requests.",
        element: h.input.attrs({
          type: "text",
          autocomplete: "section-github username",
          autocapitalize: "none",
          spellcheck: "false",
          required: "",
          readonly: disabled ? "" : undefined,
          "data-personal": "",
        }),
      }),
    ];
  }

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
