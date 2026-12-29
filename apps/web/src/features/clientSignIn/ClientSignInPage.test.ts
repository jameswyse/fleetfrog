import { Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { admin } from "#/rpc/testDashboard.ts";

import {
  ApproveSignIn,
  ClientSignInMessage,
  ClientSignInPage,
  focusHeading,
  ReturnToClient,
  terminalCallback,
} from "./ClientSignInPage.ts";

const search = {
  response_type: "code",
  client_id: "a-client",
  redirect_uri: "https://client.example.test/callback",
  code_challenge: "a-challenge",
  code_challenge_method: "S256",
  state: "a-state",
  resource: "https://hub.example.test/mcp",
};

const refusal = "https://client.example.test/callback?error=access_denied";
const route = AppRoute.ClientSignIn({ search });

const button = (name: string) => HtmlLocator.role("button", { name });
const fleet = HtmlLocator.role("checkbox", { name: "Allow repo and machine actions" });
const settings = HtmlLocator.role("checkbox", { name: "Allow changing settings" });
const history = HtmlLocator.role("checkbox", { name: "Allow reading sessions" });

const editing = HtmlLocator.role("checkbox", {
  name: "Allow editing projects and saving to the Library",
});

const review = (destination: { _tag: "Site" | "ThisDevice"; host: string }) =>
  HtmlScene.start(ClientSignInPage, { route, user: admin })
    .resolve(focusHeading, { found: true })
    .given((model) => model, { review: { _tag: "Ready", name: "Notebook", destination, refusal } });

test("a client metadata URL shows the publishing site separately from the return address", () => {
  const request = { ...search, client_id: "https://publisher.example.test/client.json" };

  const scene = HtmlScene.start(ClientSignInPage, {
    route: AppRoute.ClientSignIn({ search: request }),
    user: admin,
  })
    .resolve(focusHeading, { found: true })
    .given((model) => model, {
      review: {
        _tag: "Ready",
        name: "Notebook",
        destination: { _tag: "Site", host: "client.example.test" },
        refusal,
      },
    });

  assert(scene.query(Locator.text("publisher.example.test")));
  assert(scene.query(Locator.text("client.example.test")));
  scene.click(button("Allow access")).expectExact(
    ApproveSignIn.make({
      owner: admin.id,
      approval: { request, reviewedName: "Notebook", access: "read", historyRead: false },
    }),
  );
});

test("a publisher the hub cannot verify offers another try or a token", () => {
  const request = { ...search, client_id: "https://publisher.example.test/client.json" };

  const scene = HtmlScene.start(ClientSignInPage, {
    route: AppRoute.ClientSignIn({ search: request }),
    user: admin,
  })
    .resolve(focusHeading, { found: true })
    .given((model) => model, { review: { _tag: "Invalid" } });

  assert(scene.query(Locator.text("direct HTTPS connection")));
  assert(scene.query(Locator.text("create a token")));
  assert(!scene.query(button("Allow access")));
  scene.click(button("Try again"));
});

const site = { _tag: "Site", host: "client.example.test" } as const;

const approval = (access: "read" | "edit", historyRead: boolean) =>
  ApproveSignIn.make({ owner: admin.id, approval: { request: search, access, historyRead } });

test("a client gets only project reading unless the person ticks more", () => {
  const scene = review(site);
  assert(scene.query(Locator.text("Notebook")));
  assert(scene.query(Locator.text("client.example.test")));
  assert(scene.query(Locator.text(admin.email)));
  assert.equal(HtmlLocator.checked(scene.get(history)), false);
  assert(scene.query(Locator.text("The client can also refresh your plan limits.")));
  assert(
    scene.query(
      Locator.text("FleetFrog deletes them after 30 days. Earlier deletion needs your approval."),
    ),
  );
  assert.equal(HtmlLocator.checked(scene.get(settings)), false);
  assert.equal(HtmlLocator.checked(scene.get(editing)), false);
  scene.click(button("Allow access")).expectExact(approval("read", false));

  review(site)
    .change(history, { checked: true })
    .change(editing, { checked: true })
    .click(button("Allow access"))
    .expectExact(approval("edit", true));
});

test("a client can change settings without reading sessions or editing projects", () => {
  const scene = review(site).change(settings, { checked: true });
  assert.equal(HtmlLocator.checked(scene.get(settings)), true);
  scene.click(button("Allow access")).expectExact(
    ApproveSignIn.make({
      owner: admin.id,
      approval: { request: search, access: "read", historyRead: false, settingsWrite: true },
    }),
  );
});
test("a client can act on repos and machines without reading sessions or editing projects", () => {
  const scene = review(site).change(fleet, { checked: true });
  assert.equal(HtmlLocator.checked(scene.get(fleet)), true);
  scene.click(button("Allow access")).expectExact(
    ApproveSignIn.make({
      owner: admin.id,
      approval: { request: search, access: "read", historyRead: false, fleetActions: true },
    }),
  );
});

test("approving sends the person back to the client once", () => {
  const redirect = Redacted.make("https://client.example.test/callback?code=a-code");
  const scene = review(site).click(button("Allow access")).keepPending(ApproveSignIn);
  assert(scene.query(Locator.text("Allowing access…")));

  scene
    .click(button("Allow access"))
    .expectIgnored()
    .click(button("Cancel and return to client"))
    .expectIgnored()
    .expectExact(approval("read", false))
    .resolve(ApproveSignIn, ClientSignInMessage.Approved({ redirect }))
    .expectExact(ReturnToClient.make({ href: redirect }));
  assert(scene.query(Locator.text("Returning to the client")));
});

test("a failed approval stays on the page so the person can try again", () => {
  const scene = review(site)
    .click(button("Allow access"))
    .resolve(ApproveSignIn, ClientSignInMessage.Failed({ reason: "Unavailable" }));

  assert(scene.query(Locator.text("Unable to confirm the connection")));
  scene.click(button("Allow access")).expectExact(approval("read", false));
});

test("cancelling tells the client it was refused and approves nothing", () => {
  const scene = review(site)
    .click(button("Cancel and return to client"))
    .expectExact(ReturnToClient.make({ href: Redacted.make(refusal) }));

  assert(scene.query(Locator.text("Returning to the client")));
});

test("the page says when the client is an app on this device", () => {
  const scene = review({ _tag: "ThisDevice", host: "localhost:4000" });
  assert(scene.query(Locator.text("an app on this device")));
  assert(scene.query(Locator.text("localhost:4000")));
});

test("a request that can't be approved offers no way to allow it", () => {
  const address = "https://hub.example.test/mcp";

  for (const [answer, shown] of [
    [{ _tag: "Invalid" }, "This sign-in link doesn’t work"],
    [{ _tag: "OtherAddress", address }, address],
  ] as const) {
    const scene = HtmlScene.start(ClientSignInPage, { route, user: admin })
      .resolve(focusHeading, { found: true })
      .given((model) => model, { review: answer });

    assert(scene.query(Locator.text(shown)));
    assert.equal(scene.query(button("Allow access")), undefined);
  }

  const open = HtmlScene.start(ClientSignInPage, { route, user: null }).resolve(focusHeading, {
    found: true,
  });

  assert(open.query(Locator.text("Turn on sign-in to connect a client")));
  assert.equal(open.query(button("Allow access")), undefined);
});

test("a terminal sign-in shows the one-use code here and never redirects to this machine", () => {
  const terminal = AppRoute.ClientSignIn({ search: { ...search, redirect_uri: terminalCallback } });

  const start = () =>
    HtmlScene.start(ClientSignInPage, { route: terminal, user: admin })
      .resolve(focusHeading, { found: true })
      .given((model) => model, {
        review: {
          _tag: "Ready",
          name: "Terminal",
          destination: { _tag: "ThisDevice", host: "127.0.0.1" },
          refusal,
        },
      });

  const scene = start();
  assert(scene.query(Locator.text("fleetfrog login --no-browser")));
  assert(!scene.query(Locator.text("an app on this device")));
  const redirect = Redacted.make(terminalCallback + "?code=example-answer");

  const approved = scene
    .click(button("Allow access"))
    .resolve(ApproveSignIn, ClientSignInMessage.Approved({ redirect }))
    .expectExact(focusHeading);

  const code = approved.get(HtmlLocator.role("textbox", { name: "One-use code" }));
  assert.equal(HtmlLocator.value(code), "example-answer");
  const cancelled = start().click(button("Cancel")).expectExact(focusHeading);
  assert(cancelled.query(Locator.text("No access was granted")));
});
