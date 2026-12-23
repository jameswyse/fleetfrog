import { writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "e2e";

import { button, link, testOwner } from "./testOwner.ts";

const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 18 Tf 20 100 Td (Pump manual) Tj ET

endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

const stl = `solid lid
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 30 0 0
vertex 0 20 0
endloop
endfacet
endsolid lid`;

testOwner(
  "[deterministic] Library adds a PDF and a 3D model by hand, shows both, and restores a deleted item",
  async ({ fleet, browser, screen }) => {
    const files = [
      { name: "manual.pdf", content: pdf },
      { name: "lid.stl", content: stl },
    ].map(({ name, content }) => {
      const file = path.join(fleet.directory, name);
      writeFileSync(file, content);

      return file;
    });

    await browser.goto(`${fleet.url}/library`);
    await button(screen, "Add item").first().click();
    const dialog = screen.getByRole("dialog", { name: "Add item" });
    await dialog.getByLabel("Choose files").setInputFiles(files);
    await dialog.getByRole("textbox", { name: "Title" }).fill("Pump lid");
    await dialog.getByRole("button", { name: "Add item", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "Pump lid" })).toBeVisible();

    await screen.getByRole("button", { name: /^lid\.stl/ }).click();
    await expect(screen.getByRole("img", { name: "Pump lid, 30 × 20 × 0" })).toBeVisible();
    await screen.getByRole("button", { name: /^manual\.pdf/ }).click();
    await expect(screen.getByRole("region", { name: "Page 1 of 1" })).toContainText("Pump manual");

    await button(screen, "Delete item").click();
    await link(screen, "trash").click();
    await button(screen, "Restore Pump lid").click();
    await expect(screen.getByText("Nothing from your Library is in the trash.")).toBeVisible();
    await link(screen, "Library").click();
    await expect(screen.getByRole("link", { name: /^Pump lid/ })).toBeVisible();
  },
);
