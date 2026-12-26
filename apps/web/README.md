# FleetFrog dashboard

The dashboard runs as one Effect UI app. With a hub listening on port 7420, start Vite from the repository root.

```sh
pnpm --filter @fleetfrog/web dev --host 0.0.0.0
```

Set `FLEETFROG_HUB_URL` to proxy another hub. Sign in to visit `/projects` and `/sessions`. For local setup see the [development guide](../../docs/development/README.md).

## Work on a page

1. Find the path and search schema in [routes.ts](src/app/routes.ts). Follow the tag in [page.ts](src/app/page.ts) to the feature's `.ts` file. Put the page's components, commands and tests alongside it. The fleet inventory lives in `features/repositories` and owner-created projects in `features/projects`. The session list and reader live in `features/sessions`, and session collection and client access in `features/settings`. [settingsPages.ts](src/features/settings/settingsPages.ts) lists each settings page's group and the names its search finds, so update it when you add or rename a setting. The machine list, pairing and machine settings live in `features/fleet`. Both halves of the Trash page live in `features/trash`.
2. Declare the component's props with a one-route subset. The shell supplies the route, document title, sidebar and access checks. [redirectFor.ts](src/app/redirectFor.ts) handles redirects. The hub enforces permissions.
3. Read search values from props. Build links with `AppRoute.Running.href({ search })` and issue `Router.patchSearch` for in-place edits. The page key includes the path, so editing the search keeps the page mounted. Leaving a signed-in account clears its drafts, including on Authentication. Use `rel="external"` for same-origin links that must load a document, such as sign-in through a provider.

Use `Component.lazy` in [page.ts](src/app/page.ts) for each page, and pass the shared `fallback` so a failed download offers a reload. The [build check](dashboardSize.ts) limits the dashboard's initial JavaScript to 460 kB after gzip. It counts the entry script and its static imports.

For example, the Running page can read the existing runs stream.

```ts
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { LiveRuns } from "#/rpc/Hub.ts";

export const RunningPage = Html.component({
  name: "RunningPage",
  props: Schema.Struct({ route: AppRoute.subset(["Running"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { runs: { query: LiveRuns, args: () => ({}) } },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const runs = h.queries.runs;

    return h.section(
      h.h1("Running"),
      AsyncResult.isSuccess(runs) && h.p(String(runs.value.active.length)),
    );
  },
});
```

## Read data and make changes

[effectMain.ts](src/effectMain.ts) mounts the app once and supplies the shared services. Its router sets `restore: false`, so it doesn't save component models or query results, which can include account, machine and session details, in the browser's history. Put a selection that should survive Back or a reload in the URL. Declare stream queries as above. Read the latest value from `h.queries` or `$.queries`. Keep local edits in the model and name messages after what happened.

- [SessionService](src/rpc/SessionService.ts) supplies `CurrentSession`, refresh, sign-in, sign-out, method changes and user updates. The session service runs its HTTP submissions through the same `runWrite` helper as the RPC clients. Use `Schema.Redacted` throughout password handling.
- [Hub](src/rpc/Hub.ts) supplies `LiveFleet` and `LiveRuns`. The fleet value includes connection status, the last snapshot with its receipt time, and the outdated flag. Use `hub.request(client => client.SomeRpc(input))` for a read that should stop when the page closes. Handle domain errors inside the callback if the page needs more than the display message.
- [OwnerClient](src/rpc/OwnerClient.ts) supplies Projects and Sessions. Read it in a query or command layer and pass the signed-in owner to `request`, `watch` or `write`. Keep every step of a submitted change inside the `write` callback so navigation can stop the page without cancelling the change. A read-only test can provide `Layer.mock(OwnerClient, { watch: () => Stream.make(snapshot) })`. To test a write, build `Layer.effect(OwnerClient, makeOwnerClient(() => Effect.succeed(connection)))` with a fake connection in the outer test scope. Then closing the page leaves the service running, as it does in the dashboard.
- [PreferencesService](src/features/preferences/PreferencesService.ts) supplies `CurrentPreferences` and accepts a patch through `change`.
- [RepositoryLayoutService](src/features/repositories/RepositoryLayoutService.ts) supplies `CurrentLayout`. Pass a pure layout update to `change`. The service reapplies pending edits when another tab saves a newer revision.

Use `hub.watch` for live dashboard reads. Each update is `Ready` or `Failed`. A failed update includes `retrying` so a page can keep waiting for a result. A closed socket waits for the next connection. Temporary storage or RPC failures report the error and retry after two seconds while the page is open. A refusal or a missing batch stops that subscription until the client changes.

For a write, use `hub.write(client => client.SomeRpc(input))`. The hub service keeps the submitted work running when the page closes and binds it to the client that received it. Put any queue wait, related RPCs and updates to shared state inside the callback so they finish together. A page command queue disappears on navigation. If the hub cannot confirm the result, show the message from `HubRequestUnconfirmed` and let the user check before retrying.

For writes, capture the service in a `Command.Service` layer. Return success and failure messages, issue the command from `update`, and provide its layer on the component. Follow [SaveTheme in UserMenu.ts](src/features/shell/UserMenu.ts). Leave shared services to the entry.

## Use shared controls

Import the `.ts` files in [ui](src/ui). Pass the view's `h` first. For example, `Button(h, { tone: "primary", onPress: Message.RequestedSave() }).children("Save")`. Use `Icon(h, Plus)` with named imports from `lucide`.

Use `TextField` and `Switch` from `TextField.ts`. Create typed tabs with `makeTabs` and pass `header` to place the tab list inside a sticky heading. Give `Dialog`, `Tabs` and `Menu` a stable key and keep their selection or open state in the parent. Menu uses the kit's Popover for mixed content such as the theme picker. Use `SidebarPage` for the heading and breadcrumbs of a page inside a sidebar, or of a plain page such as Trash. Use [pageEscape](src/ui/pageEscape.ts) for page shortcuts so an open popover gets the first Escape. Mark its element with `escapeRegion`, so a region inside another gets Escape first.

Keep positioning and sizing in classes because the hub blocks inline style attributes. The kit's `SortableList` and `SortableGroup` rely on those attributes for touch handles and drag previews. Under the hub's policy their previews appear in the centre of the screen and touching a handle can scroll the page. Keep the dashboard's existing reorder controls until those styles can come from a stylesheet.

By default, `Menu` moves focus to its first available control. Set `initialFocus: false` for a picker where a second Enter should close the menu without choosing anything.

When a menu item opens a `Dialog`, the item disappears before the dialog closes. Give the trigger a ref so the page can return focus to it. For a menu per user, declare `const actions = Html.ref("User actions", "button")` once and pass `triggerRef: actions.at(user.id)` to `Menu`. In the parent, clear the editor and focus the same trigger on dismissal.

```ts
ClosedEditor: ($, { userId }) =>
  $.evolve({ editing: null }).run(
    HtmlCommand.focus(actions.at(userId), () => Component.noop),
  ),
```

Import `Component` from `effect/ui` and `Html` and `HtmlCommand` from `effect/ui/html`. For a single menu, pass the ref directly in both places.

## Test the change

Read `pnpm --filter @fleetfrog/web exec ubq guide` before adding tests. Use a Story for updates, an HtmlScene for controls and focus commands, and an HtmlPlay with test layers for effects. See [ClientEditor.test.ts](src/features/settings/clients/ClientEditor.test.ts) and [routes.test.ts](src/app/routes.test.ts).

```sh
pnpm --filter @fleetfrog/web test:unit src/app/routes.test.ts
pnpm build --filter=@fleetfrog/web
FLEETFROG_E2E_NARROW=1 pnpm test:e2e:deterministic
pnpm test:e2e tests/e2e/navigation.e2e.ts tests/e2e/authentication.e2e.ts
pnpm verify
```

Check the page at desktop and narrow widths, including keyboard navigation, failure states, deep links and Back.

## Run repository actions

Use the `.ts` components in [actions](src/features/actions) and [branches](src/features/branches). Keep the selected targets in the page model while a dialog is open. For repository actions, keep the chosen keys and pass the latest fleet and matching repositories to the dialog. For actions on specific checkouts, worktrees or branches, pass the targets the user chose. Unmount on either event. Use a new key if the target changes without closing. The dialog owns the draft, validation, submission and retry. `Closed` dismisses it. `Started({ batchId })` means the hub accepted the batch. Read the runs to see how it finished.

For example, this page opens a pull confirmation for one repository. Its parent supplies the fleet and repository from the same snapshot.

```ts
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { PullDialog } from "#/features/actions/PullDialog.ts";
import { Button } from "#/ui/Button.ts";
import { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";

const Message = UiSchema.TaggedEnum({ RequestedPull: {}, ClosedPull: {} });

export const RepositoryPull = Html.component({
  name: "RepositoryPull",
  props: Schema.Struct({ fleet: Fleet, repository: Repository }),
  model: Schema.NullOr(Fleet),
  message: Message,
}).make({
  init: () => null,
  update: {
    RequestedPull: ($) => $.props.fleet,
    ClosedPull: () => null,
  },
  view: (h, fleet) => {
    const repositoryKey = h.props.repository.key;
    return h.div(
      Button(h, { onPress: Message.RequestedPull() }).children("Pull"),
      fleet !== null &&
        PullDialog(h, {
          key: repositoryKey,
          props: { fleet, scope: { _tag: "Repository", repositoryKey } },
          onEmit: { Closed: () => Message.ClosedPull(), Started: () => Message.ClosedPull() },
        }),
    );
  },
});
```

Mount `RepositoryPull` with the repository key. Pass the following `props` and handle both events unless the table says otherwise. Use [actionAvailability.ts](src/features/actions/actionAvailability.ts) and the viewer's permissions to decide which actions to offer.

| Component                      | Props                                                                                                                                                                                                 |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CloneDialog`                  | `fleet`, `repository`                                                                                                                                                                                 |
| `PullDialog`                   | `fleet`, `scope` for all, a machine, a repository or a group of repositories                                                                                                                          |
| `StashDialog`, `DiscardDialog` | `repository`, `machine`, `checkout`, `git` from the checkout's read status                                                                                                                            |
| `SwitchBranchDialog`           | `machine`, `checkout`, `branch`, `changedFiles` from `git.changed.total`, `discardUnavailable` from `hiddenTrashReason`                                                                               |
| `TidyBranchesDialog`           | The stash props plus `ignoredBranches`. Omit `initiallyChosen` for merged branches excluding the default, or pass an array of branch names for an explicit selection.                                 |
| `ArchiveDialog`                | `repository`, `machine`, `receivedAt`, main `checkout`, `fromWorktree` as the linked path or `null`. Keep the machine and its snapshot timestamp live for folder changes.                             |
| `TrashCheckoutDialog`          | `label`, `machine`, `checkout`                                                                                                                                                                        |
| `RemoveWorktreeDialog`         | `machine`, `mainPath`, `worktree` as a path                                                                                                                                                           |
| `CleanUpWorktreesDialog`       | `machine`, selected `worktrees`, live `finished` from `finishedWorktrees`. Handle only `Closed`. It keeps the submitted count and flags unknown results after an interruption or unconfirmed request. |

Place `SwitchBranchMenu` with the stash props. Key it by machine and checkout path. Handle `SelectedWorktree({ path })` by navigating to that working tree and `Started({ batchId })` like the dialogs. The menu checks active runs, switches clean checkouts directly and opens `SwitchBranchDialog` for tracked changes.

For an action without a dialog, import `StartBatch`, `batchResults` and `startBatch` from [StartBatch.ts](src/features/actions/StartBatch.ts). Spread `...batchResults` into the page's `UiSchema.TaggedEnum` and provide `Component.provide(StartBatch.layer)`. Use the `submission` fields and `ready` initial values from [ActionForm.ts](src/features/actions/ActionForm.ts). Issue `$.evolve({ pending: true, error: null }).run(startBatch(request))` once for a `BatchRequest`. Ignore repeat submissions while pending.

Clear pending on both `Started({ batchId })` and `FailedToConfirm({ error })`. Show `error.message` as supplied. Use `error._tag` to distinguish `HubRequestFailed`, a refusal or a request that couldn't be sent, from `HubRequestUnconfirmed`, where the hub may have started the batch. A storage failure can arrive after the hub commits the write. Never retry automatically. Dismissing the dialog lets the request finish, but only a mounted caller receives the result.

Declare `LiveRuns` as in the Running example. On success pass `h.queries.runs.value` to [runLookup.ts](src/features/actions/runLookup.ts). Use `activeRunOn(runs, repository.checkouts)` for a repository and `activeRunFor(runs, { machineId, checkout })` for a working tree. For a machine without a checkout use `activeCloneFor` or `latestCloneFor` with `{ machineId, repositoryKey }`. Render an active run with `RunActivity(h, { run, layout: "Stacked", align: "Start" })`. Use `RunStateText(h, { run })` for a status line, including a finished run from `recentRunFor({ runs, target: { machineId, checkout }, now })`, where `now` is epoch milliseconds.
