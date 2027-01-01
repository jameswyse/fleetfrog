import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { chooseLayout } from "./testOwner.ts";

const screenWidths = [320, 390, 768, 1280];

test("[deterministic] every page and menu grows and fits the screen with text at 200%", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const enlargeText = () => browser.evaluate(`document.documentElement.style.fontSize = "200%"`);

  const labelsLeftSmall = () =>
    browser.evaluate<ReadonlyArray<string>>(`(() => {
      const fontSize = (element) => Number.parseFloat(getComputedStyle(element).fontSize);

      const labels = [...document.body.querySelectorAll(":not(svg, svg *, script, style)")]
        .filter(({ childNodes }) =>
          [...childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== ""),
        )
        .map((element) => ({ element, before: fontSize(element) }));

      document.documentElement.style.fontSize = "200%";

      return labels
        .filter(({ element, before }) => fontSize(element) < before * 1.5)
        .map(({ element }) => element.textContent);
    })()`);

  const sidewaysScroll = () =>
    browser.evaluate<number>(
      "document.documentElement.scrollWidth - document.documentElement.clientWidth",
    );

  const overflowingStats = () =>
    browser.evaluate<
      ReadonlyArray<string>
    >(`[...document.querySelectorAll(".fleet-stats dt, .fleet-stats dd")]
      .filter(item => item.scrollWidth > item.clientWidth)
      .map(item => item.textContent)`);

  const controlsOffScreen = () =>
    browser.evaluate<ReadonlyArray<string>>(`(() => {
      const menu = document.activeElement.closest("[role='dialog']");

      return [...menu.querySelectorAll("button, select, label")]
        .filter((control) => {
          const { left, right } = control.getBoundingClientRect();

          return left < 0 || right > document.documentElement.clientWidth;
        })
        .map((control) => control.textContent || control.getAttribute("aria-label"));
    })()`);

  const endOfStepCanBeRead = () =>
    browser.evaluate<boolean>(`(() => {
      const step = document.querySelector("[aria-label='Step contents']");
      const end = step.lastElementChild;
      end.scrollIntoView({ block: "end" });
      const { left, bottom } = end.getBoundingClientRect();

      return step.contains(document.elementFromPoint(left + 1, bottom - 1));
    })()`);

  const addressOf = async (list: string, name: string | RegExp) => {
    await browser.goto(`${hub.url}${list}`);
    const link = screen.getByRole("main").getByRole("link", { name }).first();
    await expect(link).toBeVisible();

    return new URL((await link.getAttribute("href")) ?? "", hub.url).href;
  };

  try {
    await browser.setViewport({ width: 1280, height: 844 });
    const machine = await addressOf("/fleet", "MacBook Pro");
    const project = await addressOf("/projects", "Lilypad");
    const repo = await addressOf(`${new URL(project).pathname}?tab=repositories`, /^web\b/);
    const session = await addressOf("/sessions", /^A customer's endpoint was down/);
    const longSession = await addressOf("/sessions", /^Upgrade the EKS module/);

    const pages = [
      { address: `${hub.url}/fleet`, shows: "Fleet" },
      { address: `${hub.url}/containers`, shows: "Containers" },
      { address: machine, shows: "MacBook Pro" },
      {
        address: `${hub.url}/fleet/versions`,
        shows: "Tool versions",
      },
      { address: `${hub.url}/projects`, shows: "Projects" },
      { address: project, shows: "Lilypad" },
      { address: `${project}?tab=problems`, shows: "Lilypad" },
      { address: `${project}?tab=resources`, shows: "Lilypad" },
      { address: repo, shows: "web" },
      { address: `${hub.url}/repos/local-work`, shows: "Repos" },
      { address: `${hub.url}/repos/pull-requests`, shows: /jameswyse\/fleetfrog/ },
      { address: `${hub.url}/repos/grid?sessions=true`, shows: "Repos" },
      { address: `${hub.url}/repos/grid`, shows: "Repos" },
      { address: `${hub.url}/repos/archive`, shows: "Archive" },
      { address: `${hub.url}/repos/trash`, shows: "Trash" },
      { address: `${hub.url}/library`, shows: "Library" },
      { address: session, shows: /^A customer's endpoint was down/ },
      { address: `${session}?view=timeline`, shows: /^A customer's endpoint was down/ },
      { address: longSession, shows: /^Upgrade the EKS module/ },
      { address: `${hub.url}/settings/backups`, shows: "Backups" },
    ];

    for (const { address, shows } of pages) {
      await browser.goto(address);
      await expect(screen.getByRole("heading", { name: shows }).first()).toBeVisible();

      if (shows === "Fleet") {
        await expect(screen.getByRole("region", { name: "Fleet stats" })).toBeVisible();
      }

      expect(await labelsLeftSmall()).toEqual([]);

      if (address.includes("/repos/")) {
        await screen
          .getByRole("button", {
            name: /^Search (repositories|local work|pull requests|Archive|Trash)$/,
          })
          .press("/");
        await expect(screen.getByRole("searchbox").first()).toBeFocused();
      }

      for (const width of screenWidths) {
        await browser.setViewport({ width, height: 844 });
        await expect.poll(sidewaysScroll).toBe(0);

        if (address.endsWith("?tab=problems") && width === 320) {
          await screen
            .getByRole("button", { name: /^More actions for The API guide still names/ })
            .click();
          const edit = screen.getByRole("button", { name: "Edit", exact: true });
          await expect(edit).toBeInViewport({ ratio: 1 });
          await expect.poll(sidewaysScroll).toBe(0);
          await edit.press("Escape");
        }

        if (address.endsWith("?tab=resources") && width === 320) {
          await screen.getByRole("button", { name: /^Edit Lilypad · Jira/ }).click();
          await screen.getByRole("button", { name: "Remove reference" }).click();
          const keep = screen.getByRole("button", { name: "Keep link" });
          await expect(keep).toBeAttached();
          await expect
            .poll(() =>
              browser.evaluate<boolean>(`(() => {
            const dialog = document.querySelector('[role="dialog"]');
            return dialog && dialog.scrollWidth <= dialog.clientWidth;
          })()`),
            )
            .toBe(true);
          await keep.click();
          await screen.getByRole("button", { name: "Cancel", exact: true }).click();
        }

        if (shows === "Fleet") {
          await expect.poll(overflowingStats).toEqual([]);
        }

        if (address.includes("/repos/")) {
          await expect
            .poll(() =>
              browser.evaluate<boolean>(`(()=>{
            const search=document.querySelector("input[type=search]");
            if(!search) return false;
            const style=getComputedStyle(search);
            const rect=search.getBoundingClientRect();
            const space=rect.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
            return space>=5*parseFloat(style.fontSize);
          })()`),
            )
            .toBe(true);
        }
      }
    }

    await browser.setViewport({ width: 768, height: 600 });
    await browser.goto(`${session}?view=timeline`);
    await enlargeText();
    await screen
      .getByRole("button", { name: /^Reply/ })
      .first()
      .click();
    await expect(screen.getByRole("region", { name: "Step contents" })).toBeAttached();
    await expect.poll(endOfStepCanBeRead).toBe(true);

    for (const [width, height] of [
      [320, 844],
      [320, 568],
      [844, 390],
    ] as const) {
      await browser.setViewport({ width, height });
      await browser.goto(`${hub.url}/repos/grid`);
      await enlargeText();
      await expect(screen.getByRole("button", { name: "MacBook Pro, online, MP" })).toBeAttached();
      await expect(screen.getByRole("rowheader").last()).toBeAttached();
      await browser.evaluate(
        `[...document.querySelectorAll("th[scope='row']")].at(-1).scrollIntoView({ block: "end" })`,
      );
      await expect(screen.getByRole("rowheader").last()).toBeInViewport();
      await expect(screen.getByRole("columnheader", { name: "Repository" })).toBeInViewport();
      const machines = screen.getByRole("columnheader").getByRole("button");
      await expect(machines.first()).toBeInViewport();
      await screen.getByRole("button", { name: "View options" }).click();
      const sort = screen.getByRole("dialog").getByRole("radio").first();
      await sort.focus();
      await expect(sort).toBeInViewport();
      await screen.getByRole("button", { name: "Preview", exact: true }).click();
      const back = screen.getByRole("button", { name: "Back to options" });

      if (width === 320) {
        await expect(machines.last()).not.toBeInViewport();
      }

      await back.press("ArrowRight");
      await expect(machines.last()).toBeInViewport({ ratio: 1 });
      await back.click();
      await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    }

    await browser.setViewport({ width: 1600, height: 390 });
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("tab", { name: "Groups" }).click();
    await screen.getByRole("button", { name: "New group" }).click();
    const groupName = screen.getByRole("textbox", { name: "Name", exact: true });
    await expect(groupName).toBeFocused();
    await expect(groupName).toBeInViewport();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();

    await browser.setViewport({ width: 320, height: 844 });

    for (const list of ["fleet", "projects", "library?browse=folders"]) {
      await browser.goto(`${hub.url}/${list}`);
      await enlargeText();
      await screen.getByRole("button", { name: "View options" }).click();
      await expect(screen.getByRole("dialog")).toBeVisible();
      await expect.poll(controlsOffScreen).toEqual([]);
      await expect(
        screen.getByRole("dialog").getByRole("button", { name: /^Sort / }),
      ).toBeInViewport();
      await browser.keyboard.press("Escape");
      await expect(screen.getByRole("dialog")).toBeHidden();
    }

    for (const [address, field, name] of [
      ["fleet", "Group", /^Homelab \d/],
      ["projects", "Condition", /^Repo problems/],
      ["settings/audit-log", "Machine", "Mac Studio"],
    ] as const) {
      await browser.goto(`${hub.url}/${address}`);
      await enlargeText();
      await screen.getByRole("button", { name: "Filters" }).click();
      await screen.getByRole("button", { name: field, exact: true }).click();
      const choice = screen.getByRole("group", { name: field }).getByRole("button", { name });
      await choice.focus();
      await expect(choice).toBeInViewport();
      await expect.poll(sidewaysScroll).toBe(0);
    }

    for (const list of ["library", "sessions"]) {
      await browser.goto(`${hub.url}/${list}`);
      await enlargeText();
      await screen.getByRole("button", { name: "Filters" }).click();
      await screen.getByRole("button", { name: "Project" }).click();
      const choices = screen.getByRole("group", { name: "Project" });

      const lilypad = choices.getByRole("button", {
        name: list === "library" ? /^Lilypad$/ : /^Lilypad \d/,
      });

      await lilypad.focus();
      await expect(lilypad).toBeInViewport();
      await expect.poll(sidewaysScroll).toBe(0);
      await screen.getByRole("button", { name: "Project, back to all filters" }).click();
      await expect(screen.getByRole("button", { name: "Project" })).toBeFocused();
      await expect(screen.getByRole("button", { name: "Project" })).toBeInViewport();
    }
  } finally {
    await hub.close();
  }
});

test("[deterministic] the phone Library starts with rows and remembers More details", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/library`);
    const item = screen.getByRole("link", { name: "How webhook deliveries retry" });

    const actions = screen.getByRole("button", {
      name: "Actions for How webhook deliveries retry",
    });

    const height = async () => (await item.boundingBox())?.height;
    await expect.poll(height).toBe(44);
    await expect(screen.getByRole("link", { name: "Staging deliveries" })).toBeInViewport();

    for (const target of [item, actions]) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
    await expect(item).toBeVisible();
    expect(await browser.evaluate("document.documentElement.scrollWidth")).toBe(320);
    await browser.evaluate(`document.documentElement.style.fontSize = ""`);

    await browser.setViewport({ width: 1440, height: 960 });
    await expect(screen.getByRole("button", { name: "Regular" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect.poll(height).toBe(68);

    await browser.setViewport({ width: 390, height: 844 });
    await browser.reload();
    await expect.poll(height).toBe(44);
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("switch", { name: "More details" }).click();
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect.poll(height).toBe(68);
    await browser.reload();
    await expect(item).toBeVisible();
    await expect.poll(height).toBe(68);
  } finally {
    await hub.close();
  }
});

test("[deterministic] phone Local work keeps the checkout status and pull request in reach", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/repos/local-work`);

    const row = screen
      .getByRole("list", { name: "Local work" })
      .getByRole("link", { name: /^web, feat\/checkout-v2, Mac Studio/ });

    const session = row.getByText(/Split checkout into steps: address/);
    await expect(row).toContainText("5 changes");
    await expect(row).toContainText("4 to push");
    await expect(session).toBeHidden();
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("switch", { name: "More details" }).click();
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect(session).toBeVisible();
    await browser.reload();
    await expect(session).toBeVisible();
    await browser.setViewport({ width: 320, height: 844 });
    await row.click();

    const folder = screen.getByRole("region", { name: "Selected folder" });
    const details = folder.getByRole("button", { name: "Checkout details" });
    const pull = folder.getByRole("link", { name: /#812/ });
    const commit = folder.getByText("Last commit");
    await expect(pull).toContainText("draft");
    await expect
      .poll(() =>
        browser.evaluate<boolean>(`(() => {
            const actions = [...document.querySelectorAll('[aria-labelledby="checkout-actions"] button')]
              .filter(button => button.offsetWidth > 0)
              .map(button => button.getBoundingClientRect());
            return actions.length === 5 && actions.every(({ top, width, height }) =>
              top === actions[0].top && width >= 44 && height >= 44
            );
          })()`),
      )
      .toBe(true);
    await expect(folder).toContainText("4 to push");
    await expect(commit).toBeHidden();
    await details.click();
    await expect(commit).toBeVisible();
    await expect(folder).toContainText("Redesign checkout");
    await expect(pull).toBeVisible();
    await expect(folder.getByText("4 to push", { exact: true })).toBeVisible();
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth"))
      .toBe(320);
    await browser.evaluate('document.documentElement.style.fontSize = ""');
    await details.click();
    await expect(commit).toBeHidden();
    await browser.setViewport({ width: 1280, height: 844 });
    await expect(commit).toBeVisible();
    await expect(details).toBeHidden();
  } finally {
    await hub.close();
  }
});

test("[deterministic] the Repos summary fits machine and repo names on a narrow phone", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  const clipped = () =>
    browser.evaluate<ReadonlyArray<string>>(`(() => {
      const rows = document.querySelectorAll('#repository-panel :is(h3, a[href^="/fleet/"], [data-summary-selection])');
      return [...rows].flatMap(row => [row, ...row.querySelectorAll("span:not(.sr-only)")])
        .filter(item => item.scrollWidth > item.clientWidth)
        .map(item => item.textContent);
    })()`);

  try {
    await browser.setViewport({ width: 320, height: 844 });
    await browser.goto(`${hub.url}/repos/grid`);
    await screen.getByRole("button", { name: "Summary", exact: true }).click();
    await expect(screen.getByRole("link", { name: /^MacBook Pro/ })).toBeVisible();
    await expect(
      screen.getByRole("button", { name: /^excalidraw.*Mac Studio/ }).first(),
    ).toBeVisible();
    await expect.poll(clipped).toEqual([]);
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    await expect.poll(clipped).toEqual([]);
  } finally {
    await hub.close();
  }
});

test("[deterministic] a repo and the summary take focus when large text makes them cover the page", async ({
  app,
  browser,
  screen,
}) => {
  await browser.setViewport({ width: 1280, height: 844 });
  await app.open("/repos/grid");
  const repo = screen.getByRole("rowheader").getByRole("button", { name: /^dirty-project/ });
  await expect(repo).toBeVisible();
  await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
  await repo.click();
  await expect(screen.getByRole("heading", { name: "dirty-project" })).toBeFocused();
  await screen.getByRole("button", { name: "Close" }).click();
  await screen.getByRole("button", { name: "Summary" }).click();
  await expect(screen.getByRole("heading", { name: "Summary" })).toBeFocused();
});

test("[deterministic] refreshing GitHub readings leaves the first pull request group in place", async ({
  screen,
  browser,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.addInitScript(`
      globalThis.WebSocket = class extends WebSocket {
        constructor(url) {
          super(url);
          this.addEventListener("message", ({ data, isTrusted }) => {
            if (!isTrusted || !data.includes('"latestReadAt"')) return;
            globalThis.showReading = (pending, stale) => {
              const reading = data.replace('"pending":0', '"pending":' + pending)
                .replace('"stale":0', '"stale":' + stale);
              this.dispatchEvent(new MessageEvent("message", { data: reading }));
            };
          });
        }
      };
    `);
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/repos/pull-requests`);

    const first = screen
      .getByRole("region", { name: "Pull requests", exact: true })
      .getByRole("heading")
      .first();

    await expect(first).toBeVisible();
    const top = async () => (await first.boundingBox())?.y;
    const start = await top();
    await expect(screen.getByText(/^Last read /)).toBeVisible();
    await browser.evaluate("showReading(3, 0)");
    await expect(screen.getByText("Reading 3 repos…")).toBeVisible();
    expect(await top()).toBe(start);
    await browser.evaluate("showReading(0, 2)");
    await expect(screen.getByText("Old readings for 2 repos")).toBeVisible();
    expect(await top()).toBe(start);

    const quietFooter = await browser.evaluate<boolean>(`(() => {
      const list = document.querySelector('[role="region"][aria-label="Pull requests"]');
      const reading = [...document.querySelectorAll("main time")]
        .find(time => time.parentElement.textContent.startsWith("Last read "));
      return reading.getBoundingClientRect().top >= list.getBoundingClientRect().bottom &&
        !reading.closest('[aria-live], [role="status"], [role="alert"]');
    })()`);

    expect(quietFooter).toBe(true);
  } finally {
    await hub.close();
  }
});

test("[deterministic] Actions results and one token link per owner on a phone", async ({
  screen,
  browser,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.addInitScript(`
      globalThis.WebSocket = class extends WebSocket {
        constructor(url) {
          super(url);
          this.addEventListener("message", (event) => {
            if (!event.isTrusted || !event.data.includes('"latestReadAt"')) return;
            event.stopImmediatePropagation();
            globalThis.showActions = (actions) => {
              const data = JSON.stringify(JSON.parse(event.data, (_, row) => {
                if (!row?.number || !row?.label || !("checks" in row)) return row;
                if (row.label.startsWith("lilypad-hq/")) return { ...row, checks: null, actions };
                if (row.label === "effect-ts/effect") return { ...row, checks: null, actions: "passed" };
                return row;
              }));
              this.dispatchEvent(new MessageEvent("message", { data }));
            };
            showActions("needs-access");
          });
        }
      };
    `);
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/repos/pull-requests?all=true`);
    const setup = screen.getByRole("button", { name: "Set up checks for lilypad-hq" });
    const token = screen.getByRole("link", { name: "lilypad-hq token" });
    await expect(setup).toHaveCount(4);
    await expect(token).toHaveCount(1);
    await setup.first().press("Enter");
    await expect(token).toBeVisible();
    await screen.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(token).toBeHidden();
    await expect(setup).toHaveCount(0);
    await expect(screen.getByRole("link", { name: /Colour tokens v2/ })).toBeFocused();
    const passed = screen.getByRole("button", { name: "Actions passed", exact: true });
    await passed.press("Enter");
    await expect(screen.getByRole("dialog", { name: "Actions passed" })).toContainText(
      "Open the pull request on GitHub for all checks.",
    );
    await browser.reload();
    await expect(passed).toBeVisible();
    await expect(setup).toHaveCount(0);
    await expect(token).toHaveCount(0);
    await browser.evaluate('showActions("unavailable")');
    await expect(screen.getByRole("button", { name: "Unavailable" })).toHaveCount(4);
    await browser.evaluate('showActions("needs-access")');
    await expect(screen.getByRole("button", { name: "Unavailable" })).toHaveCount(0);
    await expect(setup).toHaveCount(0);
    await browser.evaluate('showActions("none")');
    await expect(screen.getByRole("button", { name: "No runs" })).toHaveCount(4);
    await browser.evaluate('showActions("needs-access")');
    await expect(setup).toHaveCount(4);
    await expect(token).toHaveCount(1);
  } finally {
    await hub.close();
  }
});

test("[deterministic] compare a GitHub head with local work and return to the right copy", async ({
  screen,
  browser,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 1280, height: 844 });
    await browser.goto(`${hub.url}/repos/pull-requests`);
    const repo = screen.getByRole("heading", { name: /jameswyse\/fleetfrog/ });
    await expect(repo).toBeVisible();
    await expect(screen.getByText("Some pull requests in 1 repo may be missing")).toBeHidden();
    const list = screen.getByRole("region", { name: "Pull requests", exact: true });
    const change = list.getByRole("listitem").filter({ hasText: "Run the hub with a demo fleet" });
    await expect(change).toContainText("Passed");
    await expect(change).toContainText("Ready to merge");
    const warning = "Local commit differs from GitHub";
    const title = change.getByRole("link", { name: /Run the hub with a demo fleet/ });
    await expect(title).toContainText(warning);
    await expect(
      list.getByRole("link", { name: /Keep the grid's header in view/ }),
    ).not.toContainText(warning);

    const reviewers = list.getByRole("button", {
      name: "Reviewers, 1 approved, 1 requested changes, 1 awaiting review",
    });

    await reviewers.press("Enter");
    const people = screen.getByRole("dialog", { name: /Reviewers/ });
    await expect(people).toContainText("@moss requested changes");
    await people.press("Escape");
    await expect(reviewers).toBeFocused();
    await expect(change.getByRole("button", { name: "Reviewers, 2 approved" })).toBeVisible();
    await expect(change.getByRole("link", { name: /^MacBook Pro/ })).toBeHidden();
    await screen.getByRole("button", { name: "Regular", exact: true }).click();
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("checkbox", { name: "Local work" }).click();
    await screen.getByRole("switch", { name: "Group by repo" }).click();
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect(list.getByRole("link", { name: /Update the webhook guide/ })).toBeVisible();
    await expect(change).toContainText("#47 · jameswyse/fleetfrog · ");
    await expect(title).not.toContainText(warning);
    await expect(change.getByText(warning, { exact: true })).toHaveCount(1);
    await expect(change.getByRole("link", { name: /Last session in this folder/ })).toBeVisible();
    const copy = change.getByRole("link", { name: /^MacBook Pro/ }).first();
    await copy.click();
    await expect(
      screen.getByRole("button", { name: "More actions for this checkout" }),
    ).toBeVisible();
    await screen.getByRole("button", { name: "Close", exact: true }).click();
    await expect(copy).toBeFocused();
    await screen.getByRole("link", { name: /All open/ }).click();
    await expect(screen.getByRole("heading", { name: /^Open pull requests\b/ })).toBeVisible();
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("switch", { name: "Group by repo" }).click();
    await screen.getByRole("checkbox", { name: "Branch" }).click();
    const move = screen.getByRole("button", { name: "Move Branch" });
    await move.press("Space");
    await move.press("ArrowUp");
    await move.press("Space");
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect(repo).toBeVisible();
    await list
      .getByRole("button", { name: "Sort by Updated, currently descending" })
      .first()
      .click();
    await expect(
      list.getByRole("button", { name: "Sort by Updated, currently ascending" }).first(),
    ).toBeVisible();
    await browser.reload();
    await expect(
      list.getByRole("button", { name: "Sort by Updated, currently ascending" }).first(),
    ).toBeVisible();
    await expect(repo).toBeVisible();
    await expect(list).toContainText("fix/webhook-retries");
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("button", { name: "Show all", exact: true }).click();
    await screen.getByRole("button", { name: "Preview", exact: true }).click();
    const back = screen.getByRole("button", { name: "Back to options" });
    await back.press("ArrowRight");
    await expect
      .poll(() =>
        browser.evaluate<boolean>(
          `document.querySelector('[role="region"][aria-label="Pull requests"]').scrollLeft > 0`,
        ),
      )
      .toBe(true);
    await back.click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await browser.setViewport({ width: 390, height: 844 });
    await expect(copy).toBeHidden();
    await expect(change.getByText("Local commit differs from GitHub")).toBeVisible();
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("switch", { name: "More details" }).click();
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect(copy).toBeVisible();
    await browser.reload();
    await expect(copy).toBeVisible();
    await browser.setViewport({ width: 1280, height: 844 });
    const search = screen.getByRole("searchbox", { name: "Search pull requests" });
    await screen.getByRole("button", { name: "Search pull requests" }).click();
    await search.fill("nothing-matches-this");
    await expect(
      screen.getByText("No matches in the available readings.", { exact: false }),
    ).toBeVisible();
    await search.fill("webhook");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await screen
      .getByRole("navigation", { name: "Repos view" })
      .getByRole("link", { name: "Grid" })
      .click();
    await chooseLayout(screen, "Sessions");
    const table = screen.getByRole("table");
    await expect(table).toContainText("Update the webhook guide");
    await chooseLayout(screen, "Git");
    await expect(table).toContainText("fix/webhook-retries");
  } finally {
    await hub.close();
  }
});

test("[deterministic] Repos and Containers keep summary and detail panels below the toolbar", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const aligned = () =>
    browser.evaluate<boolean>(`(() => {
    const row = document.querySelector(".page-toolbar")?.getBoundingClientRect();
    const panel = document.querySelector("aside")?.getBoundingClientRect();
    return !!row && !!panel && row.right > panel.left && panel.top >= row.bottom && Math.abs(innerHeight - panel.bottom) <= 1;
  })()`);

  try {
    await browser.setViewport({ width: 1280, height: 680 });

    for (const [path, label, open] of [
      [
        "/repos/grid",
        "Search repositories",
        screen
          .getByRole("rowheader")
          .getByRole("button", { name: /^web\b/ })
          .first(),
      ],
      [
        "/containers",
        "Search containers",
        screen.getByRole("link", { name: /^lilypad-api-1/ }).first(),
      ],
    ] as const) {
      await browser.goto(hub.url + path);
      await expect(screen.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
      await expect.poll(aligned).toBe(true);
      await open.click();
      await expect(screen.getByRole("heading", { name: "Summary", exact: true })).toBeHidden();
      await expect.poll(aligned).toBe(true);
      await browser.keyboard.press("/");
      await expect(screen.getByRole("searchbox", { name: label })).toBeFocused();
    }
  } finally {
    await hub.close();
  }
});

test("[deterministic] list search expands in place, leaves the Problems count alone and returns focus on Escape", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.goto(`${hub.url}/projects`);
    const trigger = screen.getByRole("button", { name: "Search projects" });
    const field = screen.getByRole("searchbox", { name: "Search projects" });
    const problems = screen.getByRole("link", { name: /^Problems\s*5$/ });
    const actions = screen.getByRole("button", { name: "View options" });
    await expect(problems).toBeVisible();
    await expect(screen.getByRole("link", { name: "Lilypad", exact: true })).toBeVisible();
    await expect(field).toBeHidden();
    await trigger.click();
    await expect(field).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await field.fill("Recipe Box");
    await expect(screen.getByRole("link", { name: "Lilypad", exact: true })).toBeHidden();
    await expect(problems).toBeVisible();
    await problems.focus();
    await expect(field).toHaveValue("Recipe Box");
    await field.press("Escape");
    await expect(field).toHaveValue("");
    await field.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(actions).toBeVisible();
    await browser.keyboard.press("/");
    await expect(field).toBeFocused();
    await problems.focus();
    await expect(field).toBeHidden();
    await expect(problems).toBeFocused();
  } finally {
    await hub.close();
  }
});

test("[deterministic] list search keeps its query when filtering on a phone and its groups still under a held press", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/projects`);
    const field = screen.getByRole("searchbox", { name: "Search projects" });
    const filters = screen.getByRole("button", { name: "Filters", exact: true });
    const count = screen.getByRole("status").filter({ hasText: "2 projects" });
    const view = screen.getByRole("button", { name: "View options" });
    const overview = screen.getByRole("link", { name: "Overview", exact: true });
    await screen.getByRole("button", { name: "Search projects" }).click();
    await field.fill("Lilypad");
    await expect(count).toBeVisible();
    await expect.poll(async () => (await count.boundingBox())?.width ?? 0).toBeGreaterThan(1);
    await overview.focus();
    await expect(field).toHaveValue("Lilypad");
    await expect(view).toBeVisible();
    await expect(screen.getByRole("button", { name: "Result count" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Clear the search" })).toBeVisible();
    await expect.poll(async () => (await field.boundingBox())?.width ?? 0).toBeGreaterThan(130);
    await filters.click();
    await screen.getByRole("button", { name: "Condition", exact: true }).click();
    await screen.getByRole("button", { name: /^Open problems/ }).click();
    await expect(screen.getByRole("button", { name: "Filters, 1 active" })).toBeVisible();
    await expect(field).toHaveValue("Lilypad");
    await expect(screen.getByRole("link", { name: "Lilypad", exact: true })).toBeVisible();
    await expect(screen.getByRole("link", { name: "Lilypad platform", exact: true })).toBeHidden();

    await browser.setViewport({ width: 1280, height: 680 });
    await browser.goto(`${hub.url}/projects`);
    await screen.getByRole("button", { name: "Search projects" }).click();
    const work = screen.getByRole("button", { name: /^Work\s*2$/ });
    await expect.poll(async () => (await field.boundingBox())?.width).toBe(320);
    const box = await work.boundingBox();

    if (!box) {
      throw new Error("The Work shortcut is missing.");
    }

    await browser.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await browser.mouse.down();

    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await work.boundingBox()).toEqual(box);
    } finally {
      await browser.mouse.up();
    }

    await expect(work).toHaveAttribute("aria-pressed", "true");
    await expect(field).toBeHidden();
  } finally {
    await hub.close();
  }
});

test("[deterministic] grouped searches show their matches and filtered toolbars settle", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 1280, height: 844 });

    for (const [page, count] of [
      ["projects?q=Lilypad", "2 projects"],
      ["fleet?q=Mac", "2 machines"],
    ] as const) {
      await browser.goto(`${hub.url}/${page}`);
      const result = screen.getByRole("status").filter({ hasText: count });
      await expect(result).toBeVisible();
      expect((await result.boundingBox())?.width ?? 0).toBeGreaterThan(1);
    }

    for (const [page, width] of [
      ['fleet?filters=["online"]', 1280],
      ['sessions?agents=["codex"]', 660],
    ] as const) {
      await browser.setViewport({ width, height: 844 });
      await browser.goto(`${hub.url}/${page}`);
      await expect(screen.getByRole("button", { name: "Filters, 1 active" })).toBeVisible();
      await expect
        .poll(() =>
          browser.evaluate<number>(`async () => {
        const widths = new Set();
        for (let frame = 0; frame < 8; frame++) {
          await new Promise(requestAnimationFrame);
          widths.add(document.querySelector("[data-filter-bar] input").offsetWidth);
        }
        return widths.size;
      }`),
        )
        .toBe(1);
    }
  } finally {
    await hub.close();
  }
});

test("[deterministic] saved Grid searches stay readable at 200% on a phone", async ({
  app,
  screen,
  browser,
}) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/repos/grid?q=example");
  await browser.evaluate('document.documentElement.style.fontSize = "200%"');
  const search = screen.getByRole("searchbox", { name: "Search repositories" });
  await expect(search).toHaveValue("example");
  await expect
    .poll(() =>
      browser.evaluate<number>(`(() => {
    const input = document.querySelector(".page-toolbar input[aria-label='Search repositories']");
    const style = getComputedStyle(input);
    return (input.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) / parseFloat(style.fontSize);
  })()`),
    )
    .toBeGreaterThanOrEqual(5);
});

test("[deterministic] Back restores the Containers list after switching resource tabs", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60_000) });

  try {
    await browser.setViewport({ width: 1280, height: 540 });
    await browser.goto(hub.url + "/containers");
    const tabs = screen.getByRole("navigation", { name: "Docker resources" });
    const images = tabs.getByRole("link", { name: "Images" });
    await expect(images).toBeVisible();

    const position = () =>
      browser.evaluate<number>(`(() => {
      const link = document.querySelector("details a[href*='item=']");
      return Math.round(link.getBoundingClientRect().top);
    })()`);

    await expect(screen.getByRole("link", { name: /^lilypad-api-1/ }).first()).toBeVisible();
    const before = await position();
    await browser.evaluate("() => window.scrollBy(0, 150)");
    await expect.poll(position).toBe(before - 150);
    await images.click();
    await expect(images).toHaveAttribute("aria-current", "page");
    await browser.back();
    await expect(tabs.getByRole("link", { name: "Containers" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect.poll(position).toBe(before - 150);
  } finally {
    await hub.close();
  }
});

test("[deterministic] collapsed toolbars keep every control in reach at 175% and 200% text", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(145_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(hub.url + "/projects");
    const project = screen.getByRole("main").getByRole("link", { name: "Lilypad" }).first();
    await expect(project).toBeVisible();
    const path = new URL((await project.getAttribute("href")) ?? "", hub.url).pathname;
    const issues: string[] = [];

    for (const route of [
      "/repos/pull-requests",
      "/repos/clean-up",
      "/repos/grid",
      "/repos/local-work",
      "/containers",
      "/containers?kind=images",
      "/containers?kind=volumes",
      "/containers?kind=networks",
      "/fleet",
      "/projects",
      "/projects?tab=problems",
      "/sessions",
      "/library",
      "/library?browse=folders",
      "/usage",
      "/usage?source=actions",
      "/insights",
      ...["repositories", "library", "sessions", "problems", "usage"].map(
        (tab) => path + "?tab=" + tab,
      ),
    ]) {
      await browser.goto(hub.url + route);

      if (route.endsWith("clean-up")) {
        await screen.getByRole("checkbox", { name: /^MacBook Pro/ }).check();
        await screen.getByRole("button", { name: "Measure 1 machine" }).click();
      }

      if (route.endsWith("pull-requests")) {
        await expect(screen.getByRole("link", { name: /^All open/ })).toBeVisible();
      }

      await expect
        .poll(() => browser.evaluate<boolean>('!!document.querySelector(".page-toolbar")'))
        .toBe(true);

      for (const percent of [175, 200]) {
        await browser.evaluate(`document.documentElement.style.fontSize="${percent}%"`);

        await browser.evaluate("() => document.fonts.ready.then(() => true)");

        const blocked = await browser.evaluate<string[]>(`(() => {
          const row=document.querySelector(".page-toolbar");
          const controls=[...row.querySelectorAll("button, a, select")].filter(c => !c.closest("[inert]") && c.checkVisibility({visibilityProperty:true}) && c.getBoundingClientRect().width>1);
          return controls.filter((c,i) => {
            const a=c.getBoundingClientRect();
            return a.left < -1 || a.right>innerWidth+1 || controls.slice(i+1).some(other=>{
              const b=other.getBoundingClientRect();
              return Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
            });
          }).map(c=>c.getAttribute("aria-label")??c.textContent.trim());
        })()`);

        if (blocked.length) {
          issues.push(route + " " + String(percent) + "% " + blocked.join(", "));
        }
      }
    }

    expect(issues).toEqual([]);
  } finally {
    await hub.close();
  }
});
