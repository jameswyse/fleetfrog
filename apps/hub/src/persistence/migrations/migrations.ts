import { initial } from "./0001_initial.ts";
import { projects } from "./0002_projects.ts";
import { history } from "./0003_history.ts";
import { historyUsage } from "./0004_history_usage.ts";
import { sessionProjects } from "./0005_session_projects.ts";
import { historyTools } from "./0006_history_tools.ts";
import { clientProjects } from "./0007_client_projects.ts";
import { projectDirectory } from "./0008_project_directory.ts";
import { repositories } from "./0009_repositories.ts";
import { removeIntegrations } from "./0010_remove_integrations.ts";
import { wireFields } from "./0011_wireFields.ts";
import { preferences } from "./0012_preferences.ts";
import { settingsChanges } from "./0013_settingsChanges.ts";
import { projectRows } from "./0014_projects.ts";
import { optionalPolling } from "./0015_optionalPolling.ts";
import { worktreeCleanup } from "./0016_worktreeCleanup.ts";
import { machineReadings } from "./0017_machineReadings.ts";
import { machineIcons } from "./0018_machineIcons.ts";
import { machineGroups } from "./0019_machineGroups.ts";
import { hideEmptyGroups } from "./0020_hideEmptyGroups.ts";
import { machineGroupOrder } from "./0021_machineGroupOrder.ts";
import { projectGroupOrder } from "./0022_projectGroupOrder.ts";
import { addProjectsView } from "./0023_projectsView.ts";
import { sessionCollection } from "./0024_sessionCollection.ts";
import { usage } from "./0025_usage.ts";
import { usagePrices } from "./0026_usagePrices.ts";
import { limits } from "./0027_limits.ts";
import { sessionIndexes } from "./0028_sessionIndexes.ts";
import { sessionExcerpts } from "./0029_sessionExcerpts.ts";
import { claudeCollection } from "./0030_claudeCollection.ts";
import { projectRecords } from "./0031_projectRecords.ts";
import { sessionTools } from "./0032_sessionTools.ts";
import { sessionLineage } from "./0033_sessionLineage.ts";
import { library } from "./0034_library.ts";
import { clientSignIns } from "./0035_clientSignIns.ts";
import { recordedVersions } from "./0036_recordedVersions.ts";
import { auditLog } from "./0037_auditLog.ts";
import { unchosenUsageColumns } from "./0038_unchosenUsageColumns.ts";
import { projectProblems } from "./0039_projectProblems.ts";
import { taggedTitles } from "./0040_taggedTitles.ts";
import { sessionCopies } from "./0041_sessionCopies.ts";
import { providerAddress } from "./0042_providerAddress.ts";
import { removeHistoryQuarantine } from "./0043_removeHistoryQuarantine.ts";
import { everyDisk } from "./0044_everyDisk.ts";
import { machineFeatures } from "./0045_machineFeatures.ts";
import { saveWriters } from "./0046_saveWriters.ts";
import { optionalWorkarounds } from "./0047_optionalWorkarounds.ts";
import { searchWithinSessions } from "./0048_searchWithinSessions.ts";
import { longerSearchList } from "./0049_longerSearchList.ts";
import { wrappedPrompts } from "./0050_wrappedPrompts.ts";
import { sessionActivityOrder } from "./0051_sessionActivityOrder.ts";
import { sessionActivity } from "./0052_sessionActivity.ts";
import { diskReadings } from "./0053_diskReadings.ts";
import { bucketBackups } from "./0054_bucketBackups.ts";
import { machineLinks } from "./0055_machineLinks.ts";
import { preparedCalls } from "./0056_preparedCalls.ts";
import { githubConnection } from "./0057_githubConnection.ts";
import { unusedIndexes } from "./0058_unusedIndexes.ts";
import { sessionReplacements } from "./0059_sessionReplacements.ts";
import { boatConnection } from "./0060_boatConnection.ts";
import { piSessions } from "./0061_piSessions.ts";
import { eachProgram } from "./0062_eachProgram.ts";
import { openCodeSessions } from "./0063_openCodeSessions.ts";
import { githubOwners } from "./0064_githubOwners.ts";
import { networkAndTemperature } from "./0066_networkAndTemperature.ts";
import { sandboxesPlace } from "./0067_sandboxesPlace.ts";
import { optionalFleetColumns } from "./0068_optionalFleetColumns.ts";
import { quickerGitStatus } from "./0069_quickerGitStatus.ts";
import { marksBesideNames } from "./0070_marksBesideNames.ts";
import { ignoredGithubOwners } from "./0071_ignoredGithubOwners.ts";
import { libraryArchives } from "./0072_libraryArchives.ts";
import { t3CodeThreads } from "./0073_t3CodeThreads.ts";
import { exeDevConnection } from "./0074_exeDevConnection.ts";
import { eventPositions } from "./0075_eventPositions.ts";
import { flyConnection } from "./0076_flyConnection.ts";
import { tailscale } from "./0077_tailscale.ts";
import { backupPeriods } from "./0078_backupPeriods.ts";
import { libraryVisibleText } from "./0079_libraryVisibleText.ts";
import { libraryFolders } from "./0080_libraryFolders.ts";
import { kimiCodeSessions } from "./0081_kimiCodeSessions.ts";
import { antigravitySessions } from "./0082_antigravitySessions.ts";
import { failureReasons } from "./0083_failureReasons.ts";
import { sessionMoves } from "./0084_sessionMoves.ts";
import { setPrices } from "./0085_setPrices.ts";
import { backupRecipient } from "./0086_backupRecipient.ts";
import { backupCheck } from "./0087_backupCheck.ts";
import { slashCommandPrompts } from "./0088_slashCommandPrompts.ts";
import { zcodeSessions } from "./0089_zcodeSessions.ts";
import { usageBranches } from "./0090_usageBranches.ts";
import { editedFiles } from "./0091_editedFiles.ts";
import { stepsWithReceipts } from "./0092_stepsWithReceipts.ts";
import { recordedMessages } from "./0093_recordedMessages.ts";
import { automation } from "./0094_automation.ts";
import { emptyTrash } from "./0095_emptyTrash.ts";
import { diskUse } from "./0096_diskUse.ts";
import { clientLastUsed } from "./0097_clientLastUsed.ts";
import { trashFirstSeen } from "./0098_trashFirstSeen.ts";
import { replacedSlashCommands } from "./0099_replacedSlashCommands.ts";
import { savedTitles } from "./0100_savedTitles.ts";
import { antigravityLimits } from "./0101_antigravityLimits.ts";
import { threadGroups } from "./0102_threadGroups.ts";
import { codingAgents } from "./0103_codingAgents.ts";
import { insights } from "./0104_insights.ts";
import { skillLoads } from "./0105_skillLoads.ts";
import { threadMessages } from "./0106_threadMessages.ts";
import { reattachedSkills } from "./0107_reattachedSkills.ts";
import { runnerPrices } from "./0108_runnerPrices.ts";
import { clientSettings } from "./0109_clientSettings.ts";
import { unavailableCheckouts } from "./0110_unavailableCheckouts.ts";
import { pullRequests } from "./0111_pullRequests.ts";
import { problemReportNames } from "./0112_problemReportNames.ts";
import { clientFleetActions } from "./0113_clientFleetActions.ts";
import { wrappedRequests } from "./0114_wrappedRequests.ts";
import { approvalRequests } from "./0115_approvalRequests.ts";
import { permanentApprovals } from "./0116_permanentApprovals.ts";
import { settingsApprovals } from "./0117_settingsApprovals.ts";
import { personalApprovals } from "./0118_personalApprovals.ts";
import { activityRereads } from "./0119_activityRereads.ts";
import { earlierCalls } from "./0120_earlierCalls.ts";
import { usageBreakdowns } from "./0121_usageBreakdowns.ts";
import { machineSshNames } from "./0122_machineSshNames.ts";
import { libraryExpiry } from "./0123_libraryExpiry.ts";
import { sessionOrigins } from "./0124_sessionOrigins.ts";
import { parkedBranchFastForward } from "./0125_parkedBranchFastForward.ts";
import { codexResponseIds } from "./0126_codexResponseIds.ts";
import { pageStorage } from "./0127_pageStorage.ts";
import { cleanupBatches } from "./0128_cleanupBatches.ts";
import { settingApprovals } from "./0129_settingApprovals.ts";
import { accountApprovals } from "./0130_accountApprovals.ts";
import { storedInsights } from "./0131_storedInsights.ts";
import { adminApprovals } from "./0132_adminApprovals.ts";
import { mergedProblems } from "./0133_mergedProblems.ts";
import { oauthTokens } from "./0134_oauthTokens.ts";
import { servicesOrdered } from "./0135_servicesOrdered.ts";
import { insightVisits } from "./0136_insightVisits.ts";
import { upgradeClone } from "./0137_upgradeClone.ts";
import { oidcCallbacks } from "./0138_oidcCallbacks.ts";
import { buildClearance } from "./0139_buildClearance.ts";
import { storageAllowance } from "./0140_storageAllowance.ts";
import { backupFolder } from "./0141_backupFolder.ts";
import { menuBarChanges } from "./0142_menuBarChanges.ts";
import { alerts } from "./0143_alerts.ts";
import { dismissedAlerts } from "./0144_dismissedAlerts.ts";
import { alertsTurnedOff } from "./0145_alertsTurnedOff.ts";
import { limitResets } from "./0146_limitResets.ts";
import { projectActions } from "./0147_projectActions.ts";
import { t3SenderNotices } from "./0148_t3SenderNotices.ts";
import { gpuReadings } from "./0149_gpuReadings.ts";
import { containers } from "./0150_containers.ts";
import { problemDescriptions } from "./0151_problemDescriptions.ts";
import { machineFleetStats } from "./0152_machineFleetStats.ts";
import { problemUpdates } from "./0153_problemUpdates.ts";
import { actionsUsage } from "./0154_actionsUsage.ts";
import { containerControl } from "./0155_containerControl.ts";
import { sharedArchives } from "./0156_sharedArchives.ts";
import { fileTransfers } from "./0157_fileTransfers.ts";
import { containerLogs } from "./0159_containerLogs.ts";
import { trashCaches } from "./0160_trashCaches.ts";
import { containerCleanup } from "./0161_containerCleanup.ts";
import { serviceUpdates } from "./0162_serviceUpdates.ts";
import { pullRequestColumns } from "./0163_pullRequestColumns.ts";
import { cacheHitRate } from "./0164_cacheHitRate.ts";
import { receiptIndex } from "./0165_receiptIndex.ts";
import { saveOrigins } from "./0166_saveOrigins.ts";
import { agentPermissions } from "./0167_agentPermissions.ts";
import { tracing } from "./0168_tracing.ts";
import { connectedDevices } from "./0169_connectedDevices.ts";
import { claudeResponses } from "./0170_claudeResponses.ts";
import { messageEndings } from "./0171_messageEndings.ts";
import { problemsOnly } from "./0172_problemsOnly.ts";
import { statsOnlyMachines } from "./0173_statsOnlyMachines.ts";
import { repositoriesPermission } from "./0175_repositoriesPermission.ts";
import { archiveDeletion } from "./0176_archiveDeletion.ts";
import { mobileNotifications } from "./0177_mobileNotifications.ts";
import { t3Projects } from "./0178_t3Projects.ts";
import { disconnectedDevices } from "./0179_disconnectedDevices.ts";
import { syncRequests } from "./0180_syncRequests.ts";
import { packageCacheEvents } from "./0181_packageCacheEvents.ts";
import { linkedMachines } from "./0182_linkedMachines.ts";
import { libraryTree } from "./0183_libraryTree.ts";
import { libraryCommentApprovals } from "./0184_libraryCommentApprovals.ts";
import { libraryCreatedColumn } from "./0185_libraryCreatedColumn.ts";
import { fleetUptimeColumn } from "./0186_fleetUptimeColumn.ts";
import { iconArt } from "./0187_iconArt.ts";
import { openIconNames } from "./0188_openIconNames.ts";
import { diskGrowth } from "./0189_diskGrowth.ts";
import { libraryIcons } from "./0190_libraryIcons.ts";
import { skills } from "./0191_skills.ts";
import { machineSkills } from "./0192_machineSkills.ts";
import { skillSources } from "./0193_skillSources.ts";
import { skillSourceChecks } from "./0194_skillSourceChecks.ts";
import { sessionQueueAndGuards } from "./0195_sessionQueueAndGuards.ts";
import { resetsClearedLate } from "./0196_resetsClearedLate.ts";
import { sessionsEndedShort } from "./0197_sessionsEndedShort.ts";
import { machineLibraryFolders } from "./0198_machineLibraryFolders.ts";

export const migrations = {
  "0001_initial": initial,
  "0002_projects": projects,
  "0003_history": history,
  "0004_history_usage": historyUsage,
  "0005_session_projects": sessionProjects,
  "0006_history_tools": historyTools,
  "0007_client_projects": clientProjects,
  "0008_project_directory": projectDirectory,
  "0009_repositories": repositories,
  "0010_remove_integrations": removeIntegrations,
  "0011_wireFields": wireFields,
  "0012_preferences": preferences,
  "0013_settingsChanges": settingsChanges,
  "0014_projects": projectRows,
  "0015_optionalPolling": optionalPolling,
  "0016_worktreeCleanup": worktreeCleanup,
  "0017_machineReadings": machineReadings,
  "0018_machineIcons": machineIcons,
  "0019_machineGroups": machineGroups,
  "0020_hideEmptyGroups": hideEmptyGroups,
  "0021_machineGroupOrder": machineGroupOrder,
  "0022_projectGroupOrder": projectGroupOrder,
  "0023_projectsView": addProjectsView,
  "0024_sessionCollection": sessionCollection,
  "0025_usage": usage,
  "0026_usagePrices": usagePrices,
  "0027_limits": limits,
  "0028_sessionIndexes": sessionIndexes,
  "0029_sessionExcerpts": sessionExcerpts,
  "0030_claudeCollection": claudeCollection,
  "0031_projectRecords": projectRecords,
  "0032_sessionTools": sessionTools,
  "0033_sessionLineage": sessionLineage,
  "0034_library": library,
  "0035_clientSignIns": clientSignIns,
  "0036_recordedVersions": recordedVersions,
  "0037_auditLog": auditLog,
  "0038_unchosenUsageColumns": unchosenUsageColumns,
  "0039_projectProblems": projectProblems,
  "0040_taggedTitles": taggedTitles,
  "0041_sessionCopies": sessionCopies,
  "0042_providerAddress": providerAddress,
  "0043_removeHistoryQuarantine": removeHistoryQuarantine,
  "0044_everyDisk": everyDisk,
  "0045_machineFeatures": machineFeatures,
  "0046_saveWriters": saveWriters,
  "0047_optionalWorkarounds": optionalWorkarounds,
  "0048_searchWithinSessions": searchWithinSessions,
  "0049_longerSearchList": longerSearchList,
  "0050_wrappedPrompts": wrappedPrompts,
  "0051_sessionActivityOrder": sessionActivityOrder,
  "0052_sessionActivity": sessionActivity,
  "0053_diskReadings": diskReadings,
  "0054_bucketBackups": bucketBackups,
  "0055_machineLinks": machineLinks,
  "0056_preparedCalls": preparedCalls,
  "0057_githubConnection": githubConnection,
  "0058_unusedIndexes": unusedIndexes,
  "0059_sessionReplacements": sessionReplacements,
  "0060_boatConnection": boatConnection,
  "0061_piSessions": piSessions,
  "0062_eachProgram": eachProgram,
  "0063_openCodeSessions": openCodeSessions,
  "0064_githubOwners": githubOwners,
  "0066_networkAndTemperature": networkAndTemperature,
  "0067_sandboxesPlace": sandboxesPlace,
  "0068_optionalFleetColumns": optionalFleetColumns,
  "0069_quickerGitStatus": quickerGitStatus,
  "0070_marksBesideNames": marksBesideNames,
  "0071_ignoredGithubOwners": ignoredGithubOwners,
  "0072_libraryArchives": libraryArchives,
  "0073_t3CodeThreads": t3CodeThreads,
  "0074_exeDevConnection": exeDevConnection,
  "0075_eventPositions": eventPositions,
  "0076_flyConnection": flyConnection,
  "0077_tailscale": tailscale,
  "0078_backupPeriods": backupPeriods,
  "0079_libraryVisibleText": libraryVisibleText,
  "0080_libraryFolders": libraryFolders,
  "0081_kimiCodeSessions": kimiCodeSessions,
  "0082_antigravitySessions": antigravitySessions,
  "0083_failureReasons": failureReasons,
  "0084_sessionMoves": sessionMoves,
  "0085_setPrices": setPrices,
  "0086_backupRecipient": backupRecipient,
  "0087_backupCheck": backupCheck,
  "0088_slashCommandPrompts": slashCommandPrompts,
  "0089_zcodeSessions": zcodeSessions,
  "0090_usageBranches": usageBranches,
  "0091_editedFiles": editedFiles,
  "0092_stepsWithReceipts": stepsWithReceipts,
  "0093_recordedMessages": recordedMessages,
  "0094_automation": automation,
  "0095_emptyTrash": emptyTrash,
  "0096_diskUse": diskUse,
  "0097_clientLastUsed": clientLastUsed,
  "0098_trashFirstSeen": trashFirstSeen,
  "0099_replacedSlashCommands": replacedSlashCommands,
  "0100_savedTitles": savedTitles,
  "0101_antigravityLimits": antigravityLimits,
  "0102_threadGroups": threadGroups,
  "0103_codingAgents": codingAgents,
  "0104_insights": insights,
  "0105_skillLoads": skillLoads,
  "0106_threadMessages": threadMessages,
  "0107_reattachedSkills": reattachedSkills,
  "0108_runnerPrices": runnerPrices,
  "0109_clientSettings": clientSettings,
  "0110_unavailableCheckouts": unavailableCheckouts,
  "0111_pullRequests": pullRequests,
  "0112_problemReportNames": problemReportNames,
  "0113_clientFleetActions": clientFleetActions,
  "0114_wrappedRequests": wrappedRequests,
  "0115_approvalRequests": approvalRequests,
  "0116_permanentApprovals": permanentApprovals,
  "0117_settingsApprovals": settingsApprovals,
  "0118_personalApprovals": personalApprovals,
  "0119_activityRereads": activityRereads,
  "0120_earlierCalls": earlierCalls,
  "0121_usageBreakdowns": usageBreakdowns,
  "0122_machineSshNames": machineSshNames,
  "0123_libraryExpiry": libraryExpiry,
  "0124_sessionOrigins": sessionOrigins,
  "0125_parkedBranchFastForward": parkedBranchFastForward,
  "0126_codexResponseIds": codexResponseIds,
  "0127_pageStorage": pageStorage,
  "0128_cleanupBatches": cleanupBatches,
  "0129_settingApprovals": settingApprovals,
  "0130_accountApprovals": accountApprovals,
  "0131_storedInsights": storedInsights,
  "0132_adminApprovals": adminApprovals,
  "0133_mergedProblems": mergedProblems,
  "0134_oauthTokens": oauthTokens,
  "0135_servicesOrdered": servicesOrdered,
  "0136_insightVisits": insightVisits,
  "0137_upgradeClone": upgradeClone,
  "0138_oidcCallbacks": oidcCallbacks,
  "0139_buildClearance": buildClearance,
  "0140_storageAllowance": storageAllowance,
  "0141_backupFolder": backupFolder,
  "0142_menuBarChanges": menuBarChanges,
  "0143_alerts": alerts,
  "0144_dismissedAlerts": dismissedAlerts,
  "0145_alertsTurnedOff": alertsTurnedOff,
  "0146_limitResets": limitResets,
  "0147_projectActions": projectActions,
  "0148_t3SenderNotices": t3SenderNotices,
  "0149_gpuReadings": gpuReadings,
  "0150_containers": containers,
  "0151_problemDescriptions": problemDescriptions,
  "0152_machineFleetStats": machineFleetStats,
  "0153_problemUpdates": problemUpdates,
  "0154_actionsUsage": actionsUsage,
  "0155_containerControl": containerControl,
  "0156_sharedArchives": sharedArchives,
  "0157_fileTransfers": fileTransfers,
  "0159_containerLogs": containerLogs,
  "0160_trashCaches": trashCaches,
  "0161_containerCleanup": containerCleanup,
  "0162_serviceUpdates": serviceUpdates,
  "0163_pullRequestColumns": pullRequestColumns,
  "0164_cacheHitRate": cacheHitRate,
  "0165_receiptIndex": receiptIndex,
  "0166_saveOrigins": saveOrigins,
  "0167_agentPermissions": agentPermissions,
  "0168_tracing": tracing,
  "0169_connectedDevices": connectedDevices,
  "0170_claudeResponses": claudeResponses,
  "0171_messageEndings": messageEndings,
  "0172_problemsOnly": problemsOnly,
  "0173_statsOnlyMachines": statsOnlyMachines,
  "0175_repositoriesPermission": repositoriesPermission,
  "0176_archiveDeletion": archiveDeletion,
  "0177_mobileNotifications": mobileNotifications,
  "0178_t3Projects": t3Projects,
  "0179_disconnectedDevices": disconnectedDevices,
  "0180_syncRequests": syncRequests,
  "0181_packageCacheEvents": packageCacheEvents,
  "0182_linkedMachines": linkedMachines,
  "0183_libraryTree": libraryTree,
  "0184_libraryCommentApprovals": libraryCommentApprovals,
  "0185_libraryCreatedColumn": libraryCreatedColumn,
  "0186_fleetUptimeColumn": fleetUptimeColumn,
  "0187_iconArt": iconArt,
  "0188_openIconNames": openIconNames,
  "0189_diskGrowth": diskGrowth,
  "0190_libraryIcons": libraryIcons,
  "0191_skills": skills,
  "0192_machineSkills": machineSkills,
  "0193_skillSources": skillSources,
  "0194_skillSourceChecks": skillSourceChecks,
  "0195_sessionQueueAndGuards": sessionQueueAndGuards,
  "0196_resetsClearedLate": resetsClearedLate,
  "0197_sessionsEndedShort": sessionsEndedShort,
  "0198_machineLibraryFolders": machineLibraryFolders,
};
