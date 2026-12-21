import { expect } from "e2e";

import { button, createProject, linkRepository, testOwner } from "./testOwner.ts";

testOwner(
  "[deterministic] Projects links an inventory repository and shows both machines' copies",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "clone-project");
    const copies = button(screen, "2 copies of clone-project");
    await expect(copies).toBeVisible();
    await browser.reload();
    await copies.click();

    for (const [folder, machine] of [
      ["projects", "E2E machine"],
      ["second-projects", "E2E clone machine"],
    ] as const) {
      const copy = button(screen, `Copy path ${fleet.directory}/${folder}/clone-project`);
      await expect(copy).toBeVisible();
      await expect(screen.getByRole("listitem").filter({ has: copy }).last()).toContainText(
        machine,
      );
    }
  },
);

testOwner(
  "[deterministic] Projects saves a rename, group and icon and deletes the project",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/settings/groups`);
    await button(screen, "Create group").click();
    await screen.getByRole("textbox", { name: "Group name" }).fill("Garden");
    await button(screen, "Create group").click();
    await expect(screen.getByRole("button", { name: /Garden/ })).toBeVisible();
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Sapling");
    await button(screen, "Edit project").click();
    await screen.getByRole("textbox", { name: "Project name" }).fill("Orchard");
    await screen.getByRole("combobox", { name: "Group" }).selectOption({ label: "Garden" });
    const icons = screen.getByRole("button", { name: /Project icon/ });
    const leaf = screen.getByRole("radio", { name: "leaf", exact: true });
    await icons.click();
    await leaf.press("Space");
    await button(screen, "Save changes").click();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await expect(screen.getByText("Changes saved.", { exact: true })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("heading", { name: "Orchard" })).toBeVisible();
    await expect(button(screen, "Orchard")).toBeVisible();
    await button(screen, "Garden").click();
    await expect(button(screen, "Orchard")).toBeHidden();
    await button(screen, "Edit project").click();
    await icons.click();
    await expect(leaf).toBeChecked();
    await button(screen, "Delete project").click();
    await expect(screen.getByRole("heading", { name: "Delete project?" })).toBeVisible();
    await button(screen, "Delete project").click();
    const empty = screen.getByRole("heading", { name: "Create your first project" });
    await expect(empty).toBeVisible();
    await browser.reload();
    await expect(empty).toBeVisible();
  },
);

testOwner(
  "[deterministic] Projects explains a refused stale rename and keeps the newer name",
  async ({ fleet, browser, screen }) => {
    const projects = `${fleet.url}/projects`;
    await browser.goto(projects);
    await createProject(screen, "Orchard");
    await button(screen, "Edit project").click();
    const name = screen.getByRole("textbox", { name: "Project name" });
    await name.fill("Stale draft");
    const tab = await browser.newTab();
    await browser.goto(projects);
    await button(screen, "Edit project").click();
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
  "[deterministic] Projects follows creates, renames and deletions in another tab on one connection",
  async ({ fleet, browser, screen }) => {
    const projects = `${fleet.url}/projects`;
    const [observer] = browser.tabs();

    if (!observer) {
      throw new Error("The signed-in tab closed.");
    }

    let watches = 0;
    await browser.route(/\/client\/?$/, async (route) => {
      if (route.request.postData?.includes('"tag":"WatchProjects"')) {
        watches++;
      }

      await route.continue();
    });
    await browser.goto(projects);
    const empty = screen.getByRole("heading", { name: "Create your first project" });
    await expect(empty).toBeVisible();
    const editor = await browser.newTab();
    await browser.goto(projects);
    await createProject(screen, "Orchard");
    await observer.activate();
    await expect(button(screen, "Orchard")).toBeVisible();
    await editor.activate();
    await button(screen, "Edit project").click();
    await screen.getByRole("textbox", { name: "Project name" }).fill("Garden");
    await button(screen, "Save changes").click();
    await expect(screen.getByRole("heading", { name: "Garden" })).toBeVisible();
    await observer.activate();
    await expect(button(screen, "Garden")).toBeVisible();
    await editor.activate();
    await button(screen, "Edit project").click();
    await button(screen, "Delete project").click();
    await expect(screen.getByRole("heading", { name: "Delete project?" })).toBeVisible();
    await button(screen, "Delete project").click();
    await expect(empty).toBeVisible();
    await observer.activate();
    await expect(empty).toBeVisible();
    expect(watches).toBe(2);
  },
);
