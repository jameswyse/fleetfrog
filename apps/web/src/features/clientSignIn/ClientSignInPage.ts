import { Effect, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { holdsPage } from "#/ui/isEditing.ts";
import { FrogMark } from "#/ui/Logo.ts";
import {
  ClientSignIn,
  ClientSignInApproval,
  ClientSignInReview,
  type SignInDestination,
} from "@fleetfrog/protocol/dashboard/clientSignIn";
import { User } from "@fleetfrog/protocol/domain/user";

import { choice, control } from "../settings/clients/accessStyles.ts";
import { fleetChoice, settingsChoice } from "../settings/clients/settingsChoice.ts";

export const terminalCallback = "http://127.0.0.1/fleetfrog/enter-code";

const href = Schema.Redacted(Schema.String);

export const ClientSignInMessage = UiSchema.TaggedEnum({
  Retried: {},
  CheckedSettings: { checked: Schema.Boolean },
  CheckedFleetActions: { checked: Schema.Boolean },
  CheckedHistory: { checked: Schema.Boolean },
  CheckedEditing: { checked: Schema.Boolean },
  Allowed: { reviewedName: Schema.optionalKey(Schema.String) },
  Approved: { redirect: href },
  Failed: { reason: ClientFailure },
  Cancelled: { refusal: Schema.String },
});

export class ReviewSignIn extends Query.Service<ReviewSignIn>()("ClientSignIn/review", {
  args: { owner: Schema.String, request: ClientSignIn, attempt: Schema.Int },
  success: ClientSignInReview,
  error: ClientError,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ owner, request }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("ReviewSignIn", request))),
  );
}

export class ApproveSignIn extends Command.Service<ApproveSignIn>()("ClientSignIn/approve", {
  args: { owner: Schema.String, approval: ClientSignInApproval },
  success: ClientSignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, approval }) =>
          api
            .write(owner, ({ request }) => request((client) => client("ApproveSignIn", approval)))
            .pipe(
              Effect.match({
                onSuccess: ({ redirect }) => ClientSignInMessage.Approved({ redirect }),
                onFailure: (error) => ClientSignInMessage.Failed({ reason: clientFailure(error) }),
              }),
            ),
    ),
  );
}

export const ReturnToClient = Command.make(
  "ClientSignIn/return",
  { args: { href } },
  ({ href: target }) => Effect.sync(() => window.location.replace(Redacted.value(target))),
);

const heading = Html.ref("Connect a client", "h1");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

type H = Html.H<typeof ClientSignInMessage.Type>;

const linkClass =
  "inline-flex min-h-10 items-center font-medium text-accent-text underline-offset-4 hover:underline";

const notice = "space-y-3";

const statuses = {
  Choosing: "",
  Approving: "Allowing access…",
  Cancelled: "",
  Leaving: "Returning to the client. If nothing happens, reopen it.",
};

const title = (h: H, text: string) =>
  h.h2.class("text-base font-semibold text-balance").children(text);

const requester = (h: H, name: string, { _tag, host }: SignInDestination) =>
  h.dl
    .class("space-y-2")
    .children(
      h.div.children(
        h.dt
          .class("text-ink-muted")
          .children(
            _tag === "ThisDevice" ? "Access goes to an app on this device, at" : "Access goes to",
          ),
        h.dd.attr("dir", "ltr").class("font-semibold").children(host),
      ),
      h.div.children(
        h.dt.class("text-ink-muted").children("Client name"),
        h.dd.attr("dir", "auto").children(name),
      ),
    );

export const ClientSignInPage = Html.component({
  name: "ClientSignInPage",
  props: Schema.Struct({
    route: AppRoute.subset(["ClientSignIn"]),
    user: Schema.NullOr(User),
  }),
  model: Schema.Struct({
    attempt: Schema.Int,
    historyRead: Schema.Boolean,
    settingsWrite: Schema.Boolean,
    fleetActions: Schema.Boolean,
    editing: Schema.Boolean,
    stage: Schema.Literals(["Choosing", "Approving", "Leaving", "Cancelled"]),
    code: Schema.NullOr(href),
    failure: Schema.NullOr(ClientFailure),
  }),
  message: ClientSignInMessage,
  queries: {
    review: {
      query: ReviewSignIn,
      args: ({ model, props }) =>
        props.user
          ? { owner: props.user.id, request: props.route.search, attempt: model.attempt }
          : undefined,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        attempt: 0,
        code: null,
        historyRead: false,
        editing: false,
        settingsWrite: false,
        fleetActions: false,
        stage: "Choosing",
        failure: null,
      }).run(focusHeading),
    update: {
      Retried: ($) => $.evolve({ attempt: $.model.attempt + 1 }),
      CheckedSettings: ($, { checked }) => $.evolve({ settingsWrite: checked }),
      CheckedFleetActions: ($, { checked }) => $.evolve({ fleetActions: checked }),
      CheckedHistory: ($, { checked }) => $.evolve({ historyRead: checked }),
      CheckedEditing: ($, { checked }) => $.evolve({ editing: checked }),
      Allowed: ($, { reviewedName }) => {
        const { user, route } = $.props;
        const { stage, editing, historyRead } = $.model;

        return user === null || stage !== "Choosing"
          ? $.model
          : $.evolve({ stage: "Approving", failure: null }).run(
              ApproveSignIn.make({
                owner: user.id,
                approval: {
                  request: route.search,
                  ...(reviewedName !== undefined && { reviewedName }),
                  access: editing ? "edit" : "read",
                  historyRead,
                  ...($.model.settingsWrite && { settingsWrite: true }),
                  ...($.model.fleetActions && { fleetActions: true }),
                },
              }),
            );
      },
      Approved: ($, { redirect }) => {
        if ($.props.route.search.redirect_uri === terminalCallback) {
          const code = new URL(Redacted.value(redirect)).searchParams.get("code");

          return $.evolve({ stage: "Leaving", code: Redacted.make(code ?? "") }).run(focusHeading);
        }

        return $.evolve({ stage: "Leaving" }).run(
          ReturnToClient.make({ href: redirect }).pipe(Command.asNoop),
        );
      },
      Failed: ($, { reason }) => $.evolve({ stage: "Choosing", failure: reason }),
      Cancelled: ($, { refusal }) => {
        if ($.model.stage !== "Choosing") {
          return $.model;
        }

        if ($.props.route.search.redirect_uri === terminalCallback) {
          return $.evolve({ stage: "Cancelled" }).run(focusHeading);
        }

        return $.evolve({ stage: "Leaving" }).run(
          ReturnToClient.make({ href: Redacted.make(refusal) }).pipe(Command.asNoop),
        );
      },
    },
    view: (h, model) => {
      const { user } = h.props;
      const { client_id, redirect_uri } = h.props.route.search;
      const manual = redirect_uri === terminalCallback;
      const publisher = client_id && URL.canParse(client_id) ? new URL(client_id).host : null;
      const { review } = h.queries;
      const checking = user !== null && AsyncResult.isInitial(review);

      const approval = (
        { name, destination, refusal }: typeof ClientSignInReview.cases.Ready.Type,
        account: User,
      ) =>
        h.div.class("flex flex-col gap-5").children(
          h.div
            .class(notice)
            .children(
              title(h, "A client wants to connect to FleetFrog"),
              manual
                ? h.p.children("Client name: ", h.strong.attr("dir", "auto").children(name))
                : requester(h, name, destination),
              publisher !== null &&
                h.p.children(
                  "Client details from ",
                  h.strong.attr("dir", "ltr").class("wrap-anywhere").children(publisher),
                ),
              manual
                ? h.p.children(
                    "Clients choose their own names. Continue only if you ran fleetfrog login --no-browser. You’ll get a code to paste into that terminal.",
                  )
                : h.p
                    .class("text-ink-muted")
                    .children(
                      destination._tag === "ThisDevice"
                        ? "Clients choose their own names. Check that you're using this app on this device now."
                        : "Clients choose their own names. Check that you recognise the address.",
                    ),
            ),
          h.p
            .class("rounded-lg bg-changes-soft p-3 text-changes")
            .children(
              "Only allow access if you just started this connection yourself. If someone sent you this link, close the page so you don't give them access.",
            ),
          h.fieldset
            .attr(holdsPage, "")
            .class("min-w-0")
            .disabled(model.stage !== "Choosing")
            .children(
              h.legend.class("font-semibold").children("What it can do"),
              h.p
                .class("mt-1 text-ink-muted")
                .children(
                  "Read all current and future projects, everything in the Library, active repository keys and labels across the fleet, and the hostname, operating system, hardware, online status and latest reading of every machine.",
                ),
              h.label.class(`${choice} mt-2 font-medium`).children(
                h.input
                  .class(control)
                  .attrs({
                    type: "checkbox",
                    name: "history",
                    "aria-describedby": "history-help",
                  })
                  .checked(model.historyRead)
                  .on("change", ({ checked }) => ClientSignInMessage.CheckedHistory({ checked })),
                "Allow reading sessions",
              ),
              h.p
                .attr("id", "history-help")
                .class("-mt-1.5 ps-8 text-ink-muted")
                .children(
                  "Includes prompts, tool results, usage, and your plan limits, credits and spending. The client can also refresh your plan limits.",
                ),
              h.label.class(`${choice} mt-2 font-medium`).children(
                h.input
                  .class(control)
                  .attrs({
                    type: "checkbox",
                    name: "editing",
                    "aria-describedby": "editing-help",
                  })
                  .checked(model.editing)
                  .on("change", ({ checked }) => ClientSignInMessage.CheckedEditing({ checked })),
                "Allow editing projects and saving to the Library",
              ),
              h.p
                .attr("id", "editing-help")
                .class("-mt-1.5 ps-8 text-ink-muted")
                .children(
                  "The client can create projects, save versions, archive items and move items or versions to the Trash. FleetFrog deletes them after 30 days. Earlier deletion needs your approval.",
                ),
              settingsChoice(h, model, ClientSignInMessage.CheckedSettings),
              fleetChoice(h, model, ClientSignInMessage.CheckedFleetActions),
            ),
          h.p
            .class("text-ink-muted")
            .children(
              "You’re signed in as ",
              h.span
                .attr("data-personal", "")
                .class("font-medium text-ink")
                .children(account.email),
              ". Sign in again after 90 days without use. Change or revoke access in Settings › Clients.",
            ),
          h.div.class("flex flex-col gap-2 sm:flex-row").children(
            Button(h, {
              tone: "primary",
              className: "min-h-11 flex-1",
              disabled: model.stage !== "Choosing",
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Allowed(
                publisher === null ? {} : { reviewedName: name },
              ),
            }).children(h.span.class("whitespace-normal").children("Allow access")),
            Button(h, {
              className: "min-h-11 flex-1 sm:flex-initial",
              disabled: model.stage !== "Choosing",
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Cancelled({ refusal }),
            }).children(
              h.span
                .class("whitespace-normal")
                .children(manual ? "Cancel" : "Cancel and return to client"),
            ),
          ),
          h.p
            .attr("role", "alert")
            .class("text-danger empty:hidden")
            .children(
              model.failure === null
                ? ""
                : model.failure === "Denied"
                  ? "The hub refused this connection. Reload the page, then try again."
                  : "Unable to confirm the connection. Check that the hub is running, then try again.",
            ),
          h.p
            .attr("role", "status")
            .class("text-ink-muted empty:sr-only")
            .children(statuses[model.stage]),
        );

      const content = () => {
        if (user === null) {
          return h.div
            .class(notice)
            .children(
              title(h, "Turn on sign-in to connect a client"),
              h.p.children(
                "Sign-in is off, so anyone who can open this dashboard could approve a client. Remove FLEETFROG_AUTH_MODE from the hub's environment and deploy it again, then connect again from the client.",
              ),
            );
        }

        if (model.stage === "Cancelled") {
          return h.div
            .class(notice)
            .children(
              title(h, "Connection cancelled"),
              h.p.children(
                "No access was granted. Close this page and press Ctrl+C in the terminal.",
              ),
            );
        }

        if (model.code !== null) {
          return h.div.class(notice).children(
            title(h, "Finish signing in"),
            h.p.children(
              "Paste this one-use code into the terminal where you started FleetFrog, then press Enter.",
            ),
            h.textarea
              .attrs({
                "aria-label": "One-use code",
                autocomplete: "off",
                dir: "ltr",
                readonly: "",
                rows: "2",
                spellcheck: "false",
                translate: "no",
              })
              .class("block w-full resize-none rounded-lg bg-changes-soft p-3 font-mono select-all")
              .value(Redacted.value(model.code)),
            h.p.children("Keep the code private. Close this page when you finish."),
          );
        }

        if (AsyncResult.isFailure(review)) {
          return h.div.class(notice).children(
            title(h, "Unable to check this request"),
            h.p.children("Check that the hub is running, then try again."),
            Button(h, {
              disabled: review.waiting,
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Retried(),
            }).children("Try again"),
          );
        }

        if (!AsyncResult.isSuccess(review)) {
          return null;
        }

        return ClientSignInReview.match(review.value, {
          Ready: (request) => approval(request, user),
          Invalid: () =>
            publisher !== null
              ? h.div.class(notice).children(
                  title(h, "The hub couldn’t verify this client"),
                  h.p.children(
                    "The hub needs a direct HTTPS connection to ",
                    h.strong.attr("dir", "ltr").class("wrap-anywhere").children(publisher),
                    ". Try again or create a token in Settings › Clients.",
                  ),
                  Button(h, {
                    disabled: review.waiting,
                    focusableWhenDisabled: true,
                    onPress: ClientSignInMessage.Retried(),
                  }).children("Try again"),
                  h.a
                    .attr("href", AppRoute.ClientSettings.href())
                    .class(linkClass)
                    .children("Open client settings"),
                )
              : h.div
                  .class(notice)
                  .children(
                    title(h, "This sign-in link doesn’t work"),
                    h.p.children("Nothing was shared. Start a new connection from the client."),
                    h.a
                      .attr("href", AppRoute.ClientSettings.href())
                      .class(linkClass)
                      .children("Open client settings"),
                  ),
          OtherAddress: ({ address }) =>
            h.div
              .class(notice)
              .children(
                title(h, "This request is for another address"),
                h.p.children(
                  "In the client, change FleetFrog’s address to ",
                  h.code
                    .attrs({ dir: "ltr", translate: "no" })
                    .class("font-mono text-xs select-all")
                    .children(address),
                  ", then connect again.",
                ),
              ),
        });
      };

      return h.main.class("flex min-h-dvh flex-col items-center px-4 py-10 sm:pt-[12dvh]").children(
        h.div.class("w-full max-w-md").children(
          FrogMark(h, "mx-auto h-auto w-20"),
          h.h1
            .ref(heading)
            .attr("tabindex", "-1")
            .class("mt-4 text-center text-2xl font-semibold tracking-tight outline-none")
            .children("Connect a client"),
          h.div
            .class(
              "mt-6 rounded-2xl border border-line bg-surface p-5 text-sm wrap-anywhere sm:p-6",
            )
            .children(
              h.p
                .attr("role", "status")
                .class(checking ? "text-ink-muted" : "sr-only")
                .children(
                  AsyncResult.match(review, {
                    onInitial: () =>
                      checking && h.span.class("appears-late").children("Checking this request…"),
                    onFailure: () => "The request check failed.",
                    onSuccess: () => "Request checked.",
                  }),
                ),
              content(),
            ),
        ),
      );
    },
  })
  .pipe(Component.provide([ReviewSignIn.layer, ApproveSignIn.layer]));
