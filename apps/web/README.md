# Convert a dashboard page to Effect UI

React remains the default until the last page moves. Run commands from the repository root. With a hub listening on port 7420, start Vite with the temporary switch.

```sh
FLEETFROG_EFFECT_UI=1 pnpm --filter @fleetfrog/web dev --host 0.0.0.0
```

Set `FLEETFROG_HUB_URL` to proxy another hub. Use a signed-in account on a hub with Projects enabled to visit Projects, History and project groups. For local setup see [the Projects guide](../../docs/design/projects-prototype.md). Use the memory store for development.

## Replace the placeholder

1. Find the path and search schema in [routes.ts](src/app/routes.ts). Follow the tag in [page.ts](src/app/page.ts) to the feature's `.ts` file. Replace its export and keep the React `.tsx` file. Put the page's components, commands and tests alongside it. Fleet lives in `features/fleet` even while its links are under Settings.
2. Declare the component's props with a one-route subset. The shell supplies the route, document title, sidebar and access checks. [redirectFor.ts](src/app/redirectFor.ts) handles redirects, including the signed-in exception for project groups. The hub enforces permissions.
3. Read search values from props. Build links with `AppRoute.Running.href({ search })` and issue `Router.patchSearch` for in-place edits. The path is the component key, so editing the search keeps the page mounted. Use `rel="external"` for same-origin links that must load a document, such as sign-in through a provider.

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

[effectMain.ts](src/effectMain.ts) mounts the app once and supplies the shared services. Declare stream queries as above. Read the latest value from `h.queries` or `$.queries`. Keep local edits in the model and name messages after what happened.

- [SessionService](src/rpc/SessionService.ts) supplies `CurrentSession`, refresh, sign-in, sign-out, method changes and user updates. Use `restore: false` for sensitive components and `Schema.Redacted` throughout password handling.
- [Hub](src/rpc/Hub.ts) supplies `LiveFleet` and `LiveRuns`. The fleet value includes connection status, the last snapshot with its receipt time, and the outdated flag. Use `hub.request(client => client.SomeRpc(input))` for one response. Handle any domain errors that need special treatment inside the callback, before the service converts remaining failures to display text.
- [PreferencesService](src/features/preferences/PreferencesService.ts) supplies `CurrentPreferences` and accepts a patch through `change`.
- [RepositoryLayoutService](src/features/projects/RepositoryLayoutService.ts) supplies `CurrentLayout`. Pass a pure layout update to `change`. The service reapplies pending edits when another tab saves a newer revision.

For writes, capture the service in a `Command.Service` layer. Return success and failure messages, issue the command from `update`, and provide its layer on the component. Follow [SaveTheme in UserMenu.ts](src/features/shell/UserMenu.ts). Leave shared services to the entry.

## Use shared controls

Import the `.ts` files in [ui](src/ui). Pass the view's `h` first. For example, `Button(h, { tone: "primary", onPress: Message.RequestedSave() }).children("Save")`. Use `Icon(h, Plus)` with named imports from `lucide`.

Use `TextField` and `Switch` from `TextField.ts`. Give `Dialog`, `Tabs` and `Menu` a stable key and keep their selection or open state in the parent. Menu uses the kit's Popover for mixed content such as the theme picker. Use `SidebarPage` for the heading and breadcrumbs inside a sidebar. Keep positioning and sizing in classes because the hub blocks inline style attributes.

## Test the change

Read `pnpm --filter @fleetfrog/web exec ubq guide` before adding tests. Use a Story for updates, an HtmlScene for controls and focus commands, and an HtmlPlay with test layers for effects. See [ClientEditor.test.ts](src/features/history/ClientEditor.test.ts) and [routes.test.ts](src/app/routes.test.ts).

```sh
pnpm --filter @fleetfrog/web test:unit src/app/routes.test.ts
FLEETFROG_EFFECT_UI=1 pnpm --filter @fleetfrog/web build
FLEETFROG_EFFECT_UI=1 pnpm test:e2e tests/e2e/navigation.e2e.ts --grep 'all dashboard sections'
pnpm test:e2e tests/e2e/navigation.e2e.ts tests/e2e/authentication.e2e.ts
pnpm verify
```

Prefix any e2e command with `FLEETFROG_EFFECT_UI=1` to select that build. The full authentication suite still needs the React administration forms for setup. Check the converted screen at desktop and narrow widths, including keyboard navigation, failure states, deep links and Back.
