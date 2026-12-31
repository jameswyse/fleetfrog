import { Layer } from "effect";

import { ApprovalHandlers } from "../approvals/approvalHandlers.ts";
import { BackupHandlers } from "../backups/backupHandlers.ts";
import { ProjectHandlers } from "../client/projectHandlers.ts";
import { GithubHandlers } from "../github/githubHandlers.ts";
import { LibrarySettingsHandlers } from "../library/librarySettingsHandlers.ts";
import { SandboxHandlers } from "../sandboxes/sandboxHandlers.ts";
import { T3ProjectHandlers } from "../t3Projects/t3ProjectHandlers.ts";
import { TailscaleHandlers } from "../tailscale/tailscaleHandlers.ts";
import { AccountHandlers } from "./accountHandlers.ts";
import { ActivityHandlers } from "./activityHandlers.ts";
import { AuthenticationHandlers } from "./authenticationHandlers.ts";
import { FleetHandlers } from "./fleetHandlers.ts";
import { UserHandlers } from "./userHandlers.ts";

export const DashboardHandlers = Layer.mergeAll(
  FleetHandlers,
  ActivityHandlers,
  AccountHandlers,
  UserHandlers,
  AuthenticationHandlers,
  LibrarySettingsHandlers,
  BackupHandlers,
  GithubHandlers,
  SandboxHandlers,
  TailscaleHandlers,
  ProjectHandlers,
  ApprovalHandlers,
  T3ProjectHandlers,
);
