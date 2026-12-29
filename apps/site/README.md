# fleetfrog.dev

The FleetFrog website: one static page, and a page for addresses that don't exist. Vite builds it with Tailwind, and a little TypeScript draws the pond behind the hero.

```sh
pnpm --filter @fleetfrog/site dev
pnpm --filter @fleetfrog/site build
# Serves the build as Cloudflare does, with the headers in public/_headers and the 404 page.
pnpm --filter @fleetfrog/site preview
```

The download links and the structured data use GitHub's `releases/latest`. The release workflow marks the new release as Latest before deploying the site. The installation guide follows the same release through the `website` branch.

For search engines and AI assistants, `public/` holds `robots.txt`, `sitemap.xml` and `llms.txt`, and `index.html` describes FleetFrog in JSON-LD structured data. Update `llms.txt` and the JSON-LD when the README changes what FleetFrog does or how to install it, and add each new page to `sitemap.xml`.

The screenshot below the hero is `src/images/screenshot.webp`, with `screenshot@2x.webp` for high-density screens. The Projects, Sessions, Usage and Audit log screenshots below it are `project.webp`, `session.webp`, `usage.webp` and `audit-log.webp` in the same folder, each with its own `@2x` file. The social preview image, `public/og.png`, shows the hero's headline above the same screenshot. `pnpm screenshots` at the repository root captures them all from a demo hub, along with the README's screenshots. The Version packages pull request runs it, so each release updates them.

## Deploying

Cloudflare Workers serves the site as static assets, and Workers Builds builds it from GitHub. The `website` branch deploys fleetfrog.dev and www.fleetfrog.dev, and the [release workflow](../../.github/workflows/release.yml) points that branch at each release's commit, so the site always matches the latest release. A push to any other branch that changes the site, including `main`, builds a preview at a subdomain, such as `main.fleetfrog.dev`, and Cloudflare's GitHub app comments its address on the pull request. A ruleset lets only the release app and repository admins update `website`. To fix the live site before the next release, commit the fix to `main` and cherry-pick it onto `website`. The next release replaces it. [`wrangler.jsonc`](wrangler.jsonc) configures the Worker, including its custom domains and its logs. [`worker.ts`](worker.ts) redirects www.fleetfrog.dev to fleetfrog.dev with a 301, answers hubs that check for updates and serves everything else from the build. The redirect has to happen in the Worker: preview URLs claim every other subdomain of fleetfrog.dev, so a Cloudflare redirect rule never sees www requests. The Worker's build settings are:

| Setting           | Value                                             |
| ----------------- | ------------------------------------------------- |
| Worker name       | `fleetfrog-website`, the name in `wrangler.jsonc` |
| Production branch | `website`                                         |
| Preview builds    | On                                                |
| Root directory    | `apps/site`                                       |
| Build command     | `sh scripts/cloudflareBuild.sh`                   |
| Deploy command    | `npx wrangler deploy`, the default                |
| Preview command   | `npx wrangler preview`, the default               |
| Build watch paths | Include `apps/site/*`                             |
| Build variable    | `SKIP_DEPENDENCY_INSTALL` set to `1`              |

Cloudflare keeps a second copy of these settings for previews, under **Settings › Builds › Previews Base**, and each branch copies it when its first preview is created. Set the build watch paths there too. Otherwise every push builds a preview and comments on its pull request.

Cloudflare's own install step would fail, because pnpm needs Cargo while the Rust agent is in the workspace and Cloudflare's build image doesn't have it. `SKIP_DEPENDENCY_INSTALL` turns that step off, and [`scripts/cloudflareBuild.sh`](scripts/cloudflareBuild.sh) moves the agent out of the checkout, installs only the site's dependencies and builds it. pnpm switches itself to the version in the root `package.json` and downloads the Node.js version pinned there. The deploy and preview commands then run the Wrangler version in this package's `package.json`.

`public/_headers` sets the page's security headers and lets browsers cache the built assets for good. Its content security policy allows nothing from other origins, so anything added from another origin, such as Cloudflare Web Analytics, needs adding there too.

## Counting hubs

Hubs ask `/api/releases/latest` for the latest version, which is the `version` in this package's `package.json`. A hub's daily check also sends its version, a rough age and whether it's the hub's first check of the week or month. [`hubChecks.ts`](hubChecks.ts) adds those to daily totals in one Durable Object, named `all`. It keeps no record of single checks, and the Worker never logs what a hub sent. A failure to count doesn't stop the answer. The preview of `main` has its own counter, separate from the one on fleetfrog.dev.

To read the live totals, open the `fleetfrog-website_HubChecks` Durable Object in the Cloudflare dashboard, choose **Data Studio**, enter the name `all` and run one of these queries. Weeks start on Monday, and days, weeks and months are in UTC.

Hubs for each day, week and month:

```sql
SELECT 'day' AS per, day AS starting, sum(hubs) AS hubs FROM hub_checks GROUP BY 2
UNION ALL
SELECT 'week', date(day, '-6 days', 'weekday 1'), sum(first_this_week) FROM hub_checks GROUP BY 2
UNION ALL
SELECT 'month', date(day, 'start of month'), sum(first_this_month) FROM hub_checks GROUP BY 2
ORDER BY per, starting DESC;
```

Yesterday's hubs by version and age:

```sql
SELECT version, age, hubs FROM hub_checks WHERE day = date('now', '-1 day') ORDER BY hubs DESC;
```
