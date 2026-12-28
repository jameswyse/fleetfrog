# fleetfrog.dev

The FleetFrog website: one static page, and a page for addresses that don't exist. Vite builds it with Tailwind, and a little TypeScript draws the pond behind the hero and runs the copy buttons.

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

Cloudflare Workers serves the site as static assets, and Workers Builds builds it from GitHub. The `website` branch deploys fleetfrog.dev and www.fleetfrog.dev, and the [release workflow](../../.github/workflows/release.yml) points that branch at each release's commit, so the site always matches the latest release. A push to any other branch that changes the site, including `main`, builds a preview at a subdomain, such as `main.fleetfrog.dev`, and Cloudflare's GitHub app comments its address on the pull request. A ruleset lets only the release app and repository admins update `website`. To fix the live site before the next release, commit the fix to `main` and cherry-pick it onto `website`. The next release replaces it. [`wrangler.jsonc`](wrangler.jsonc) configures the Worker, including its custom domains and its logs. [`worker.ts`](worker.ts) redirects www.fleetfrog.dev to fleetfrog.dev with a 301 and serves everything else from the build. The redirect has to happen in the Worker: preview URLs claim every other subdomain of fleetfrog.dev, so a Cloudflare redirect rule never sees www requests. The Worker's build settings are:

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
