import { activityOperations } from "./activityOperations.ts";
import { alertsList } from "./alertOperations.ts";
import {
  containersList,
  containersLogs,
  containersCleanup,
  containersUpdate,
  containersCheckUpdates,
  containersControl,
} from "./containerOperations.ts";
import { dashboardOperations } from "./dashboardOperations.ts";
import { guide } from "./guideOperation.ts";
import { libraryOperations } from "./libraryTools.ts";
import { limitsRefresh, limitsShow } from "./limitOperations.ts";
import { machinesList } from "./machineOperations.ts";
import { packageCachesList, packageCachesCleanup } from "./packageCacheOperations.ts";
import { problemOperations } from "./problemOperations.ts";
import {
  projectsList,
  projectsFind,
  projectsShow,
  projectsCreate,
  projectsRename,
  projectsLink,
  projectsAddReference,
  projectsEditReference,
  projectsRemoveReference,
  projectsOrderServices,
  projectsEditLink,
  projectsUnlink,
} from "./projectOperations.ts";
import { reposLocal } from "./repositoryOperations.ts";
import {
  sessionsList,
  sessionsOutline,
  sessionsSearch,
  sessionsShow,
  sessionsTimeline,
} from "./sessionOperations.ts";
import { transferOperations } from "./transferOperations.ts";
import { usageActions, usageShow } from "./usageOperations.ts";

export { repoPulls } from "./repositoryOperations.ts";

export const operations = [
  ...dashboardOperations,
  guide,
  projectsList,
  reposLocal,
  machinesList,
  containersCheckUpdates,
  containersList,
  containersControl,
  containersCleanup,
  packageCachesList,
  packageCachesCleanup,
  containersUpdate,
  containersLogs,
  ...transferOperations,
  alertsList,
  projectsFind,
  ...problemOperations,
  projectsShow,
  projectsCreate,
  projectsRename,
  projectsLink,
  projectsAddReference,
  projectsEditReference,
  projectsRemoveReference,
  projectsOrderServices,
  projectsEditLink,
  projectsUnlink,
  limitsShow,
  limitsRefresh,
  sessionsList,
  sessionsOutline,
  sessionsSearch,
  sessionsShow,
  sessionsTimeline,
  usageShow,
  usageActions,
  ...activityOperations,
  ...libraryOperations,
];

type OperationName = (typeof operations)[number]["name"];

export const previousToolNames = {
  guide: "guide",
  "library-storage": "library-storage",
  "library-search": "library-search",
  "library-organize": "library-organize",
  "library-comment": "library-comment",
  "actions-list": "actions",
  "actions-run": "act",
  "projects-list": "list",
  "projects-find": "locate",
  "projects-show": "read",
  "projects-create": "create",
  "projects-rename": "rename",
  "projects-link": "link",
  "projects-edit-link": "correct",
  "projects-unlink": "unlink",
  "projects-add-reference": "add-reference",
  "projects-edit-reference": "edit-reference",
  "projects-remove-reference": "remove-reference",
  "projects-order-services": "order-services",
  "problems-list": "problems",
  "problems-update": "problems-update",
  "problems-edit-update": "problems-edit-update",
  "problems-delete-update": "problems-delete-update",
  "problems-report": "report-problem",
  "problems-merge": "merge-problems",
  "problems-fix": "fix-problem",
  "repos-local": "repos",
  "machines-list": "machines",
  "containers-logs": "containers-logs",
  "containers-update": "containers-update",
  "caches-list": "caches-list",
  "caches-cleanup": "caches-cleanup",
  "containers-cleanup": "containers-cleanup",
  "containers-control": "containers-control",
  "containers-check-updates": "containers-check-updates",
  "containers-list": "containers-list",
  "files-list": "files-list",
  "files-review": "files-review",
  "files-confirm": "files-confirm",
  "files-send": "files-send",
  "files-status": "files-status",
  "files-cancel": "files-cancel",
  "alerts-list": "alerts-list",
  "limits-show": "plan-limits",
  "limits-refresh": "limits-refresh",
  "sessions-outline": "sessions-outline",
  "sessions-list": "history-sessions",
  "sessions-show": "history-session",
  "sessions-search": "history-search",
  "sessions-timeline": "history-timeline",
  "usage-show": "history-usage",
  "usage-actions": "usage-actions",
  "insights-show": "history-activity",
  "insights-failures": "history-failures",
  "library-show": "library-read",
} as const satisfies Record<OperationName, string>;
