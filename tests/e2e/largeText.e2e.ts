import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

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
      { address: machine, shows: "MacBook Pro" },
      { address: `${hub.url}/fleet/versions`, shows: "Compare coding agent versions" },
      { address: `${hub.url}/projects`, shows: "Projects" },
      { address: project, shows: "Lilypad" },
      { address: `${project}?tab=resources`, shows: "Lilypad" },
      { address: repo, shows: "web" },
      { address: `${hub.url}/repos/local-work`, shows: "Repos" },
      { address: `${hub.url}/repos/grid`, shows: "Repos" },
      { address: `${hub.url}/library`, shows: "Library" },
      { address: session, shows: /^A customer's endpoint was down/ },
      { address: `${session}?view=timeline`, shows: /^A customer's endpoint was down/ },
      { address: longSession, shows: /^Upgrade the EKS module/ },
      { address: `${hub.url}/settings/backups`, shows: "Backups" },
    ];

    for (const { address, shows } of pages) {
      await browser.goto(address);
      await expect(screen.getByRole("heading", { name: shows }).first()).toBeVisible();
      expect(await labelsLeftSmall()).toEqual([]);

      for (const width of screenWidths) {
        await browser.setViewport({ width, height: 844 });
        await expect.poll(sidewaysScroll).toBe(0);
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

    for (const height of [844, 568]) {
      await browser.setViewport({ width: 320, height });
      await browser.goto(`${hub.url}/repos/grid`);
      await enlargeText();
      await expect(screen.getByRole("rowheader").last()).toBeAttached();
      await browser.evaluate(
        `[...document.querySelectorAll("th[scope='row']")].at(-1).scrollIntoView({ block: "end" })`,
      );
      await expect(screen.getByRole("rowheader").last()).toBeInViewport();
      await expect(screen.getByRole("columnheader", { name: "Repository" })).toBeInViewport();
    }

    await browser.setViewport({ width: 320, height: 844 });

    for (const list of ["fleet", "projects", "library"]) {
      await browser.goto(`${hub.url}/${list}`);
      await enlargeText();
      await screen.getByRole("button", { name: "View options" }).click();
      await expect(screen.getByRole("dialog")).toBeVisible();
      await expect.poll(controlsOffScreen).toEqual([]);
      await expect(screen.getByRole("button", { name: /^Sort / })).toBeInViewport();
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
      const lilypad = choices.getByRole("button", { name: /^Lilypad \d/ });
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
