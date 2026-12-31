import { Layer } from "effect";

import { ActionDispatcher } from "./actions/actionDispatcher.ts";
import { ActivityFeed } from "./activity/activityFeed.ts";
import { ActivityStore } from "./activity/activityStore.ts";
import { AgentSessions } from "./agents/agentSessions.ts";
import { AgentUpdates } from "./agents/agentUpdates.ts";
import { FileTransfers } from "./agents/fileTransfers.ts";
import { FolderRequests } from "./agents/folderRequests.ts";
import { InspectionRequests } from "./agents/inspectionRequests.ts";
import { T3ProjectRequests } from "./agents/t3ProjectRequests.ts";
import { TransferRelay } from "./agents/transferRelay.ts";
import { Alerts } from "./alerts/alerts.ts";
import { OpenReviews } from "./approvals/openReviews.ts";
import { AuthSettingsStore } from "./auth/authSettingsStore.ts";
import { DashboardSessions } from "./auth/dashboardSessions.ts";
import { LoginThrottle } from "./auth/loginThrottle.ts";
import { OidcSignIn } from "./auth/oidcSignIn.ts";
import { ProviderIconStore } from "./auth/providerIconStore.ts";
import { UserStore } from "./auth/userStore.ts";
import { BackupEncryption } from "./backups/backupEncryption.ts";
import { BackupStore } from "./backups/backupStore.ts";
import { BucketBackups } from "./backups/bucketBackups.ts";
import { CheckoutStore } from "./catalogue/checkoutStore.ts";
import { FleetFeed } from "./catalogue/fleetFeed.ts";
import { ChangeNotices } from "./dashboard/changeNotices.ts";
import { DashboardAddresses } from "./dashboard/dashboardAddresses.ts";
import { DashboardPresence } from "./dashboard/dashboardPresence.ts";
import { ActionsUsageReader } from "./github/actionsUsage.ts";
import { GithubBilling } from "./github/githubBilling.ts";
import { GithubJobs } from "./github/githubJobs.ts";
import { GithubReadings } from "./github/githubReadings.ts";
import { GithubStore } from "./github/githubStore.ts";
import { CallPreparer } from "./history/activity/callPreparer.ts";
import { CopyFinder } from "./history/copies/copyFinder.ts";
import { HistoryIngest } from "./history/historyIngest.ts";
import { TranscriptReplacer } from "./history/replacements/transcriptReplacer.ts";
import { SaveWriters } from "./history/saveWriters.ts";
import { SessionDescriber } from "./history/sessionDescriber.ts";
import { VisitorAddress } from "./http/visitorAddress.ts";
import { ReleaseCheck } from "./installation/releaseCheck.ts";
import { folderStorage } from "./library/folderStorage.ts";
import { LibraryUpkeep } from "./library/libraryUpkeep.ts";
import { ContainerControls } from "./machines/containerControl.ts";
import { ContainerLogs } from "./machines/containerLogs.ts";
import { DiskUseMeasurements } from "./machines/diskUseMeasurements.ts";
import { LiveUsage } from "./machines/liveUsage.ts";
import { MachineGroupStore } from "./machines/machineGroupStore.ts";
import { MachineStore } from "./machines/machineStore.ts";
import { PackageCacheActions } from "./machines/packageCacheActions.ts";
import { PhonePush } from "./mobile/notifications/applePush.ts";
import { AgentCertificate } from "./pairing/agentCertificate.ts";
import { PairingOffers } from "./pairing/pairingOffers.ts";
import { Database } from "./persistence/database.ts";
import { configuredStore } from "./projects/projectStore.ts";
import { SandboxConnections } from "./sandboxes/sandboxConnections.ts";
import { SandboxesPlaceStore } from "./sandboxes/sandboxesPlaceStore.ts";
import { AutomationStore } from "./settings/automationStore.ts";
import { CleanupStore } from "./settings/cleanupStore.ts";
import { LibrarySettingsStore } from "./settings/librarySettingsStore.ts";
import { PollingStore } from "./settings/pollingStore.ts";
import { PreferencesStore } from "./settings/preferencesStore.ts";
import { PriceStore } from "./settings/priceStore.ts";
import { RepositoryLayoutStore } from "./settings/repositoryLayoutStore.ts";
import { RunnerPriceStore } from "./settings/runnerPriceStore.ts";
import { TraceStore } from "./settings/traceStore.ts";
import { T3ProjectUpdates } from "./t3Projects/t3ProjectUpdates.ts";
import { TailscaleReadings } from "./tailscale/tailscaleReadings.ts";
import { TailscaleStore } from "./tailscale/tailscaleStore.ts";
import { UsageCounter } from "./usage/usageCounter.ts";

const Stores = Layer.mergeAll(
  Alerts.layer,
  OpenReviews.layer,
  PhonePush.layer,
  MachineStore.layer,
  MachineGroupStore.layer,
  CheckoutStore.layer,
  ActivityStore.layer,
  PollingStore.layer,
  CleanupStore.layer,
  AutomationStore.layer,
  TraceStore.layer,
  PriceStore.layer,
  RunnerPriceStore.layer,
  PreferencesStore.layer,
  RepositoryLayoutStore.layer,
  LibrarySettingsStore.layer,
  BackupStore.layer,
  BackupEncryption.layer,
  GithubStore.layer,
  SandboxConnections.layer,
  SandboxesPlaceStore.layer,
  TailscaleStore.layer,
);

const Auth = Layer.mergeAll(
  OidcSignIn.layer,
  DashboardSessions.layer,
  DashboardAddresses.layer,
  LoginThrottle.layer,
  VisitorAddress.layer,
  ProviderIconStore.layer,
).pipe(Layer.provideMerge(UserStore.layer), Layer.provideMerge(AuthSettingsStore.layer));

const Pairing = PairingOffers.layer.pipe(Layer.provideMerge(AgentCertificate.layer));

const Fleet = Layer.merge(FleetFeed.layer, ActivityFeed.layer).pipe(
  Layer.provideMerge(AgentUpdates.layer),
  Layer.provideMerge(FileTransfers.layer),
  Layer.provideMerge(TransferRelay.layer),
  Layer.provideMerge(ReleaseCheck.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      GithubBilling.layer,
      GithubJobs.layer,
      GithubReadings.layer,
      TailscaleReadings.layer,
    ),
  ),
  Layer.provideMerge(AgentSessions.layer),
  Layer.provideMerge(Layer.merge(DashboardPresence.layer, LiveUsage.layer)),
);

const Requests = Layer.mergeAll(
  ActionsUsageReader.layer,
  HistoryIngest.layer,
  TranscriptReplacer.layer,
  SessionDescriber.layer,
  CopyFinder.layer,
  CallPreparer.layer,
  SaveWriters.layer,
  UsageCounter.layer,
  ActionDispatcher.layer,
  ContainerControls.layer,
  ContainerLogs.layer,
  FolderRequests.layer,
  T3ProjectRequests.layer,
  InspectionRequests.layer,
  DiskUseMeasurements.layer,
  PackageCacheActions.layer,
);

const Files = BucketBackups.layer.pipe(Layer.provideMerge(folderStorage));

export const StoredServices = T3ProjectUpdates.layer.pipe(
  Layer.provideMerge(Requests),
  Layer.provideMerge(LibraryUpkeep.layer),
  Layer.provideMerge(Fleet),
  Layer.provideMerge(Files),
  Layer.provideMerge(Layer.mergeAll(Stores, Auth, Pairing, ChangeNotices.layer)),
);

export const HubServices = StoredServices.pipe(
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(Database),
);
