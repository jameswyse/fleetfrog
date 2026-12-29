import { Context, Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { SettingsSidebar } from "./SettingsSidebar.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

const search = HtmlLocator.role("searchbox", { name: "Find a setting" });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const sidebar = (access: Role | "Open", route: AppRoute = AppRoute.ClientSettings()) =>
  HtmlScene.start(SettingsSidebar, { route, access, backupFailed: false });

test("an admin searching for S3 finds the backup bucket and where it is", () => {
  const scene = sidebar("admin").type(search, "s3");
  assert.equal(scene.all(link(/./)).length, 1);
  assert.equal(scene.get(link(/^Bucket/)).attrs?.href, AppRoute.BackupSettings.href());
  assert(scene.query(Locator.text("Operations › Backups")));
});

test("people who aren't admins don't find admin settings", () => {
  const scene = sidebar("user").type(search, "s3");
  assert.equal(scene.all(link(/./)).length, 0);
  assert(scene.query(Locator.text('No settings match "s3".')));
  scene.type(search, "theme");
  assert.equal(scene.get(link(/^Theme/)).attrs?.href, AppRoute.Account.href());
});

for (const access of ["admin", "user", "Open"] as const) {
  test(`settings start with About, and searching for the version finds it (${access})`, () => {
    const scene = sidebar(access);
    assert.equal(scene.all(link(/./))[0]?.attrs?.href, AppRoute.About.href());
    scene.type(search, "version");
    assert.equal(scene.get(link(/^About/)).attrs?.href, AppRoute.About.href());
  });
}

test("the first result for GitHub is its settings page", () => {
  const scene = sidebar("admin").type(search, "github");
  assert.equal(scene.all(link(/./))[0]?.attrs?.href, AppRoute.GithubSettings.href());
});

test("searching for running finds the view inside the audit log", () => {
  const scene = sidebar("user").type(search, "running");
  assert.equal(scene.get(link(/^Running/)).attrs?.href, AppRoute.Running.href());
  assert.equal(
    sidebar("user", AppRoute.Running()).get(link("Audit log")).attrs?.["aria-current"],
    "page",
  );
});

for (const [query, result, page] of [
  ["OpenID Connect", /^OpenID Connect\s*Access › Sign-in$/, AppRoute.Authentication()],
  ["Branch to ignore", /^Ignored branches\s*Features › Cleanup$/, AppRoute.CleanupSettings()],
  ["Every day at", /^Schedule\s*Operations › Backups$/, AppRoute.BackupSettings()],
  ["Server offline", /^Server offline\s*Operations › Alerts$/, AppRoute.AlertSettings()],
  ["Provider name", /^Name\s*Access › OpenID Connect$/, AppRoute.Oidc()],
  ["OIDC client secret", /^Client secret\s*Access › OpenID Connect$/, AppRoute.Oidc()],
  ["Repository owners", /^Repository owners\s*Integrations › GitHub$/, AppRoute.GithubSettings()],
] as const) {
  test(`an admin finds "${query}" by the words on its page`, () => {
    const scene = sidebar("admin").type(search, query);
    assert.equal(scene.get(link(result)).attrs?.href, AppRoute.print(page));
  });
}

test("a page's other name finds the page without listing every setting on it", () => {
  const scene = sidebar("admin").type(search, "OIDC");
  assert.equal(scene.get(link(/^OpenID Connect\s*Access$/)).attrs?.href, AppRoute.Oidc.href());
  assert(!scene.query(link(/^Client secret/)));
});

test("a hub without sign-in offers its appearance instead of a profile", () => {
  const scene = sidebar("Open");
  assert(scene.query(link("Appearance")));
  assert(!scene.query(link("Profile")));
  scene.type(search, "picture");
  assert(!scene.query(link(/^Picture/)));
});

test("a failed backup still shows when its group is closed and in the search", () => {
  const scene = HtmlScene.start(SettingsSidebar, {
    route: AppRoute.Scanning(),
    access: "admin",
    backupFailed: true,
  });

  assert(scene.query(link(/^Backups.*Backup failed$/)));
  scene.click(button("Operations"));
  assert(!scene.query(link(/^Backups/)));
  assert(scene.query(button(/^Operations.*Backup failed$/)));
  scene.type(search, "backups");
  assert(scene.query(link(/^Backups.*Backup failed$/)));
  assert.equal(scene.all(link(/Backup failed$/)).length, 1);
  scene.type(search, "s3");
  assert(scene.query(link(/^Bucket.*Backup failed$/)));
});

test("opening a page in a closed group opens the group", () => {
  const scene = sidebar("admin").click(button("Operations"));
  assert(!scene.query(link("Audit log")));
  scene.props({ route: AppRoute.AuditLog(), access: "admin", backupFailed: false });
  assert.equal(scene.get(link("Audit log")).attrs?.["aria-current"], "page");
});

test("Escape in the search box clears the search, then closes the list on a phone", () => {
  const toggle = button("All settings");

  const scene = sidebar("admin")
    .click(toggle)
    .type(search, "s3")
    .keydown(search, "Escape")
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(HtmlLocator.value(scene.get(search)), "");
  assert.equal(scene.get(toggle).attrs?.["aria-expanded"], "true");
  scene.keydown(search, "Escape").resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.get(toggle).attrs?.["aria-expanded"], "false");
});

test(
  "Enter opens the first result and closes the list on a phone",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        Router.memory({ ...routing, url: AppRoute.Scanning.href() }).pipe(
          Layer.provideMerge(TestHost.layer()),
        ),
      );

      const play = yield* HtmlPlay.make(SettingsSidebar, {
        route: AppRoute.Scanning(),
        access: "admin",
        backupFailed: false,
      }).pipe(Effect.provide(context));

      const toggle = button("All settings");
      yield* play.click(toggle);
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "true");
      yield* play.type(search, "bucket");
      yield* play.keydown(search, "Enter");
      yield* TestHost.settle.pipe(Effect.provide(context));
      assert.equal(
        Context.get(context, Router.Router).location().url,
        AppRoute.BackupSettings.href(),
      );
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "false");
      assert.equal(HtmlLocator.value(play.root.get(search)), "");
    }),
  ),
);
