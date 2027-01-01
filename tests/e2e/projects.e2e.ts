import { expect } from "e2e";

import { openPage } from "./testFleet.ts";
import {
  button,
  createProject,
  link,
  linkRepository,
  projectReposTab,
  showProjectList,
  testOwner,
} from "./testOwner.ts";

testOwner(
  "[deterministic] a slow load keeps one loader from the sign-in check until the page is ready",
  async ({ fleet, browser, screen }) => {
    const session = Promise.withResolvers<void>();

    await browser.route(/\/auth\/session$/, async (route) => {
      await session.promise;
      await route.continue();
    });

    await browser.addInitScript(`
      const answered = Promise.withResolvers();
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (data) {
        answered.promise.then(() => send.call(this, data));
      };
      window.letHubAnswer = answered.resolve;
    `);

    const loaderState = () =>
      browser.evaluate<{
        delay: number;
        startTime: number;
        centerX: number;
        centerY: number;
      }>(`() => {
        const message = document.querySelector(".page-loader > p");
        const [animation] = message.parentElement.getAnimations();
        const box = message.getBoundingClientRect();
        return {
          delay: animation.effect.getTiming().delay,
          startTime: animation.startTime,
          centerX: Math.round(box.x + box.width / 2),
          centerY: Math.round(box.y + box.height / 2),
        };
      }`);

    await browser.goto(`${fleet.url}/projects`);
    const loader = screen.getByText("Loading…", { exact: true }).first();
    await expect(loader).toBeVisible();
    const first = await loaderState();
    expect(first.delay).toBeGreaterThan(0);

    session.resolve();
    await expect(browser.locator('main [data-loading="page"]')).toBeAttached();
    expect(await loaderState()).toEqual(first);

    await browser.evaluate("() => window.letHubAnswer()");
    await expect(button(screen, "Create project")).toBeVisible();
    await expect(loader).toBeHidden();
  },
);

testOwner(
  "[deterministic] opening the problems tab directly keeps the loading layout stable",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    const problems = new URL(await browser.url());
    problems.searchParams.set("tab", "problems");

    const session = Promise.withResolvers<void>();
    const problemsResponse = Promise.withResolvers<void>();
    let problemsHeld = false;

    await browser.route(/\/auth\/session$/, async (route) => {
      await session.promise;
      await route.continue();
    });
    await browser.route(/\/client\/$/, async (route) => {
      if (route.request.postData?.includes('"tag":"ReadProblems"')) {
        problemsHeld = true;
        await problemsResponse.promise;
      }

      await route.continue();
    });
    await browser.addInitScript(`
      window.largestLayoutShift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) {
            window.largestLayoutShift = Math.max(window.largestLayoutShift, entry.value);
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    `);

    const loader = browser.locator(".page-loader > p:visible");

    try {
      await browser.goto(problems.href);
      await expect(loader).toHaveCount(1);
      session.resolve();
      await expect.poll(() => problemsHeld).toBe(true);
      await expect(browser.locator('main [data-loading="pane"]')).toBeAttached();
      expect(await loader.count()).toBe(1);
    } finally {
      session.resolve();
      problemsResponse.resolve();
    }

    await expect(screen.getByText("No open problems.")).toBeVisible();
    await expect(loader).toHaveCount(0);

    const shift = await browser.evaluate<number>(`
      () => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.largestLayoutShift)));
      })
    `);

    expect(shift).toBeLessThan(0.1);
  },
);

testOwner(
  "[deterministic] an empty Repos tab keeps the project search shortcut",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await projectReposTab(screen, 0).click();
    await button(screen, "Link repos").press("/");
    await expect(screen.getByRole("searchbox", { name: "Search projects" })).toBeFocused();
  },
);

testOwner(
  "[deterministic] Projects links an inventory repository and shows both machines' copies",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "clone-project");
    const repos = projectReposTab(screen, 1);
    const search = screen.getByRole("searchbox", { name: "Search repositories" });
    await repos.click();
    await button(screen, "Search repositories").press("/");
    await expect(search).toBeFocused();
    await search.fill("clone");
    await search.press("Tab");
    await expect(button(screen, "Clear the search")).toBeFocused();
    await browser.keyboard.press("Tab");

    if (await browser.evaluate<boolean>("matchMedia('(width < 47rem)').matches")) {
      const actions = button(screen, "Actions");
      await expect(actions).toBeVisible();
      await actions.click();
      await expect(button(screen, "Fetch 1 repo")).toBeVisible();
      await button(screen, "Pull 1 repo…").press("Escape");
      await expect(actions).toBeFocused();
    }

    await button(screen, "Edit clone-project").click();
    await expect(screen.getByRole("combobox", { name: "Repo" })).toBeFocused();
    await screen.getByRole("textbox", { name: /Title/ }).fill("clone-project");
    await screen.getByRole("textbox", { name: /Purpose/ }).fill("Build firmware");
    await button(screen, "Save link").click();
    await expect(search).toHaveValue("clone");
    await button(screen, "Edit clone-project").click();
    await expect(screen.getByRole("textbox", { name: /Title/ })).toHaveValue("clone-project");
    await expect(screen.getByRole("textbox", { name: /Purpose/ })).toHaveValue("Build firmware");
    await button(screen, "Cancel").click();
    await expect(search).toHaveValue("clone");
    const edit = button(screen, "Edit clone-project");
    await edit.click();
    const dialog = screen.getByRole("dialog", { name: "Edit repo" });
    await expect(dialog).toBeVisible();
    await browser.back();
    await expect(dialog).toBeHidden();
    await expect(edit).toBeFocused();
    await expect(search).toHaveValue("clone");
    await screen.getByRole("link", { name: /^clone-project on E2E clone machine/ }).click();
    const copy = screen.getByRole("region", { name: "clone-project on E2E clone machine" });
    await expect(copy).toContainText(`${fleet.directory}/second-projects/clone-project`);
    await screen.getByRole("link", { name: /E2E machine/ }).click();
    await expect(copy).toBeHidden();
    await browser.back();
    await expect(copy).toBeVisible();
    await browser.back();
    await expect(
      screen.getByRole("link", { name: /^clone-project on E2E clone machine/ }),
    ).toBeFocused();

    const openTab = async (name: string) => {
      await screen
        .getByRole("navigation", { name: "Project", exact: true })
        .getByRole("link", { name, exact: true })
        .click();
    };

    await openTab("Overview");

    if (await browser.evaluate<boolean>("matchMedia('(width < 47rem)').matches")) {
      await repos.click();
      await screen.getByRole("link", { name: /^clone-project on E2E clone machine/ }).click();
    } else {
      await screen.getByRole("link", { name: /^E2E clone machine/ }).click();
    }

    await expect(screen.getByRole("heading", { name: "clone-project" })).toBeFocused();

    await browser.setViewport({ width: 390, height: 500 });
    await expect(screen.getByRole("navigation", { name: "Project", exact: true })).toBeVisible();
    await openTab("Overview");
    await openTab("Resources");
    await expect(screen.getByRole("region", { name: "Resources" })).toBeFocused();
    await expect(link(screen, "Resources")).toBeInViewport();
    await browser.setViewport({ width: 1440, height: 900 });
    await expect(link(screen, "Overview")).toBeInViewport();
    await browser.setViewport({ width: 375, height: 800 });
    await expect(link(screen, "Resources")).toBeInViewport();

    const projects = button(screen, "Project list");
    const picker = screen.getByRole("searchbox", { name: "Search projects" });
    await projects.press("Enter");
    await browser.keyboard.press("Tab");
    await expect(picker).toBeFocused();
    await picker.fill("orchard");
    await expect(link(screen, "Orchard")).toBeVisible();
    await picker.press("Escape");
    await expect(projects).toBeFocused();
    await expect(picker).toBeHidden();
  },
);

testOwner(
  "[deterministic] Projects shows the project in the URL after Back, Forward and a reload",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await openPage(screen, "Projects");
    await createProject(screen, "Garden");
    await browser.back();
    await expect(screen.getByRole("link", { name: /^Orchard/ })).toBeVisible();
    await browser.back();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await browser.forward();
    await browser.forward();
    await expect(screen.getByRole("heading", { name: "Garden" })).toBeVisible();
  },
);

testOwner(
  "[deterministic] Projects saves a rename, group and icon and deletes the project",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Sapling");
    await link(screen, "All projects").click();
    await expect(button(screen, "View options")).toBeVisible();
    await expect(button(screen, "New group")).toBeHidden();
    await button(screen, "View options").click();
    await screen.getByRole("tab", { name: "Groups" }).click();
    await button(screen, "New group").click();
    await screen.getByRole("textbox", { name: "Name", exact: true }).fill("Garden");
    await button(screen, "Apply").click();
    await expect(screen.getByRole("dialog", { name: "View options" })).toBeHidden();
    await expect(button(screen, "Manage groups")).toBeHidden();
    await screen.getByRole("link", { name: /^Sapling/ }).click();
    await button(screen, "Edit project details").click();
    await screen.getByRole("textbox", { name: "Project name" }).fill("Orchard");
    await screen.getByRole("combobox", { name: "Group" }).selectOption({ label: "Garden" });
    const icons = screen.getByRole("button", { name: /Project icon/ });
    const leaf = screen.getByRole("radio", { name: "leaf", exact: true });
    await icons.click();
    const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
    await tab("Logos").click();
    await screen.getByRole("searchbox", { name: "Search logos" }).fill("docker");
    const docker = screen.getByRole("radio", { name: "Docker", exact: true });
    await docker.press("Space");
    await expect(docker).toBeChecked();
    await docker.press("Escape");
    await expect(docker).toBeHidden();
    await expect(icons).toBeFocused();
    await icons.click();
    await expect(docker).toBeChecked();
    await tab("Devices").click();
    await screen.getByRole("radio", { name: "Mac mini", exact: true }).press("Space");
    await tab("Upload").click();
    await expect(screen.getByText("Choose an image", { exact: true })).toBeVisible();
    await tab("Symbols").click();
    await leaf.press("Space");
    await button(screen, "Back to project").click();
    await button(screen, "Save changes").click();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await expect(screen.getByText("Changes saved.", { exact: true })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await showProjectList(screen);
    await expect(link(screen, "Orchard")).toBeVisible();
    await screen.getByRole("button", { name: /^Garden/ }).click();
    await expect(link(screen, "Orchard")).toBeHidden();
    await browser.reload();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await showProjectList(screen);
    await expect(link(screen, "Orchard")).toBeVisible();
    await button(screen, "Edit project details").click();
    await icons.click();
    await expect(leaf).toBeChecked();
    await button(screen, "Back to project").click();
    await button(screen, "Delete project").click();
    await screen
      .getByRole("dialog", { name: "Delete project?" })
      .getByRole("button", { name: "Delete project", exact: true })
      .click();
    const empty = screen.getByRole("heading", { name: "No projects yet" });
    await expect(empty).toBeVisible();
    await browser.reload();
    await expect(empty).toBeVisible();
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    expect(await browser.evaluate("document.documentElement.scrollWidth")).toBe(320);
  },
);

testOwner(
  "[deterministic] Projects explains a refused stale rename and keeps the newer name",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    const project = await browser.url();
    await button(screen, "Edit project details").click();
    const name = screen.getByRole("textbox", { name: "Project name" });
    await name.fill("Stale draft");
    const tab = await browser.newTab();
    await browser.goto(project);
    await button(screen, "Edit project details").click();
    await name.fill("Market");
    await button(screen, "Save changes").click();
    const saved = screen.getByRole("heading", { name: "Market" });
    await expect(saved).toBeVisible();
    await tab.close();
    await button(screen, "Save changes").click();
    await expect(
      screen.getByRole("dialog", { name: "Edit project" }).getByRole("status"),
    ).toContainText(/changed.*Cancel.*reopen/);
    await expect(name).toHaveValue("Stale draft");
    await button(screen, "Cancel").click();
    await browser.reload();
    await expect(saved).toBeVisible();
  },
);

testOwner(
  "[deterministic] Projects follows creates, renames and deletions in another tab",
  async ({ fleet, browser, screen }) => {
    const projects = `${fleet.url}/projects`;
    const [observer] = browser.tabs();

    if (!observer) {
      throw new Error("The signed-in tab closed.");
    }

    await browser.goto(projects);
    const empty = screen.getByRole("heading", { name: "No projects yet" });
    await expect(empty).toBeVisible();
    const editor = await browser.newTab();
    await browser.goto(projects);
    await createProject(screen, "Orchard");
    await observer.activate();
    await expect(screen.getByRole("link", { name: /^Orchard/ })).toBeVisible();
    await editor.activate();
    await button(screen, "Edit project details").click();
    await screen.getByRole("textbox", { name: "Project name" }).fill("Garden");
    await button(screen, "Save changes").click();
    await expect(screen.getByRole("heading", { name: "Garden" })).toBeVisible();
    await observer.activate();
    await expect(screen.getByRole("link", { name: /^Garden/ })).toBeVisible();
    await editor.activate();
    await button(screen, "Edit project details").click();
    await button(screen, "Delete project").click();
    await screen
      .getByRole("dialog", { name: "Delete project?" })
      .getByRole("button", { name: "Delete project", exact: true })
      .click();
    await expect(empty).toBeVisible();
    await observer.activate();
    await expect(empty).toBeVisible();
  },
);

testOwner(
  "[deterministic] eight visible tabs all load over plain HTTP and follow a new project",
  async ({ fleet, browser, screen }) => {
    await browser.addInitScript(`
      const tabs = new BroadcastChannel("e2e.visible");
      tabs.onmessage = ({ data }) => {
        if (data === "count" && document.visibilityState === "visible") {
          tabs.postMessage("visible");
        }
      };
    `);

    const visibleTabs = () =>
      browser.evaluate<number>(`async () => {
        const tabs = new BroadcastChannel("e2e.visible");
        let visible = 0;
        await new Promise((resolve) => {
          tabs.onmessage = ({ data }) => {
            visible += data === "visible" ? 1 : 0;
            if (visible === 8) resolve();
          };
          tabs.postMessage("count");
          setTimeout(resolve, 10_000);
        });
        tabs.close();
        return visible;
      }`);

    const projects = `${fleet.url}/projects`;
    await browser.goto(projects);

    for (let opened = 1; opened < 8; opened++) {
      await browser.newTab();
      await browser.goto(projects);
      await expect(button(screen, "Create project")).toBeVisible();
    }

    expect(await visibleTabs()).toBe(8);
    await createProject(screen, "Orchard");
    expect(await visibleTabs()).toBe(8);

    for (const tab of browser.tabs()) {
      await tab.activate();
      await showProjectList(screen);
      await expect(screen.getByRole("link", { name: /^Orchard/ })).toBeVisible();
    }
  },
);

testOwner(
  "[deterministic] switching accounts in another tab hides private projects and reloads the same URL",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    const project = `${await browser.url()}#content`;
    await browser.goto(project);
    const other = await browser.newTab();
    await browser.goto(`${fleet.url}/settings/authentication/users`);
    await button(screen, "Add user").click();
    const dialog = screen.getByRole("dialog", { name: "Add a user" });
    const email = "second@e2e.example.test";
    const password = crypto.randomUUID();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Second owner");
    await dialog.getByRole("textbox", { name: "Email", exact: true }).fill(email);
    await dialog.getByLabel("Password", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "Add user", exact: true }).click();
    await expect(dialog).toBeHidden();
    await button(screen, "Account menu for E2E owner").click();
    await button(screen, "Sign out").click();
    await screen.getByRole("textbox", { name: "Email", exact: true }).fill(email);
    await screen.getByLabel("Password", { exact: true }).fill(password);
    await button(screen, "Sign in").click();
    await expect(button(screen, "Account menu for Second owner")).toBeVisible();
    await other.close();

    await expect(screen.getByRole("alert")).toContainText("Your session changed");
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeHidden();
    await button(screen, "Reload dashboard").press("Enter");
    await expect(
      screen.getByRole("heading", { name: "This project isn't in your list" }),
    ).toBeVisible();
    expect(await browser.url()).toBe(project);
    await link(screen, "All projects").click();
    await expect(screen.getByRole("heading", { name: "No projects yet" })).toBeVisible();
    await createProject(screen, "Garden");
    await browser.reload();
    await expect(screen.getByRole("heading", { name: "Garden" })).toBeVisible();
  },
);

testOwner(
  "[deterministic] dialogs from the list beside a project return to its rows, and Back leaves them",
  async ({ fleet, browser, screen }) => {
    for (const name of ["Garden", "Orchard"]) {
      await browser.goto(`${fleet.url}/projects`);
      await createProject(screen, name);
    }

    const orchard = await browser.url();
    const sidebar = screen.getByRole("navigation", { name: "Projects" });
    const row = (name: string) => sidebar.getByRole("link", { name, exact: true });
    const dialog = screen.getByRole("dialog", { name: "Edit project" });
    await showProjectList(screen);

    for (const [name, renamed] of [
      ["Garden", "Vegetable garden"],
      ["Orchard", "Upper orchard"],
    ] as const) {
      await row(name).press("Shift+F10");
      await screen.getByRole("menuitem", { name: "Edit project" }).click();
      await dialog.getByRole("textbox", { name: "Project name" }).fill(renamed);
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(row(renamed)).toBeFocused();
      expect(await browser.url()).toBe(orchard);
    }

    await row("Vegetable garden").click();
    await expect(screen.getByRole("heading", { name: "Vegetable garden" })).toBeVisible();
    await showProjectList(screen);
    await row("Vegetable garden").press("Shift+F10");
    await screen.getByRole("menuitem", { name: "Edit project" }).click();
    await expect(dialog).toBeVisible();
    await browser.back();
    await expect(dialog).toBeHidden();
    await expect(screen.getByRole("heading", { name: "Upper orchard" })).toBeFocused();
  },
);
