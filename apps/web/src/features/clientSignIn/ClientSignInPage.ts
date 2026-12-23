import { Effect, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { FrogMark } from "#/ui/Logo.ts";
import {
  ClientSignIn,
  ClientSignInApproval,
  ClientSignInReview,
  type SignInDestination,
} from "@fleetfrog/protocol/dashboard/clientSignIn";
import { User } from "@fleetfrog/protocol/domain/user";

import { choice, control } from "../settings/clients/accessStyles.ts";

const href = Schema.Redacted(Schema.String);

export const ClientSignInMessage = UiSchema.TaggedEnum({
  Retried: {},
  CheckedHistory: { checked: Schema.Boolean },
  CheckedEditing: { checked: Schema.Boolean },
  Allowed: {},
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

const title = (h: H, text: string) =>
  h.h2.class("text-base font-semibold text-balance").children(text);

const place = (h: H, { _tag, host }: SignInDestination) =>
  h.p.children(
    _tag === "ThisDevice" ? "Access goes to an app on this device, at " : "Access goes to ",
    h.strong.attr("dir", "ltr").class("font-semibold").children(host),
    ".",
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
    editing: Schema.Boolean,
    stage: Schema.Literals(["Choosing", "Approving", "Leaving"]),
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
        historyRead: false,
        editing: false,
        stage: "Choosing",
        failure: null,
      }).run(focusHeading),
    update: {
      Retried: ($) => $.evolve({ attempt: $.model.attempt + 1 }),
      CheckedHistory: ($, { checked }) => $.evolve({ historyRead: checked }),
      CheckedEditing: ($, { checked }) => $.evolve({ editing: checked }),
      Allowed: ($) => {
        const { user, route } = $.props;
        const { stage, editing, historyRead } = $.model;

        return user === null || stage !== "Choosing"
          ? $.model
          : $.evolve({ stage: "Approving", failure: null }).run(
              ApproveSignIn.make({
                owner: user.id,
                approval: {
                  request: route.search,
                  access: editing ? "edit" : "read",
                  historyRead,
                },
              }),
            );
      },
      Approved: ($, { redirect }) =>
        $.evolve({ stage: "Leaving" }).run(
          ReturnToClient.make({ href: redirect }).pipe(Command.asNoop),
        ),
      Failed: ($, { reason }) => $.evolve({ stage: "Choosing", failure: reason }),
      Cancelled: ($, { refusal }) =>
        $.model.stage === "Choosing"
          ? $.evolve({ stage: "Leaving" }).run(
              ReturnToClient.make({ href: Redacted.make(refusal) }).pipe(Command.asNoop),
            )
          : $.model,
    },
    view: (h, model) => {
      const { user } = h.props;
      const { review } = h.queries;

      const approval = (
        { name, destination, refusal }: typeof ClientSignInReview.cases.Ready.Type,
        account: User,
      ) =>
        h.div.class("flex flex-col gap-5").children(
          h.div
            .class(notice)
            .children(
              title(h, `“${name}” wants to connect to FleetFrog`),
              place(h, destination),
              h.p
                .class("text-ink-muted")
                .children(
                  destination._tag === "ThisDevice"
                    ? "Clients choose their own names, so check that you’re using this client on this device now."
                    : "Clients choose their own names, so check that you recognise this address.",
                ),
            ),
          h.p
            .class("rounded-lg bg-changes-soft p-3 text-changes")
            .children(
              "Allow access only if you just started connecting this client yourself. If someone sent you this link, cancel. Allowing it would give them access.",
            ),
          h.fieldset
            .class("min-w-0")
            .disabled(model.stage !== "Choosing")
            .children(
              h.legend.class("font-semibold").children("What it can do"),
              h.p
                .class("mt-1 text-ink-muted")
                .children(
                  "Read all current and future projects, and the hostname, operating system, hardware, online status and latest reading of every machine.",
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
                .children("Includes prompts, tool results, usage and your plan limits."),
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
                "Allow editing projects",
              ),
              h.p
                .attr("id", "editing-help")
                .class("-mt-1.5 ps-8 text-ink-muted")
                .children("Create, change and delete projects."),
            ),
          h.p
            .class("text-ink-muted")
            .children(
              "You’re signed in as ",
              h.span
                .attr("data-personal", "")
                .class("font-medium text-ink")
                .children(account.email),
              ". You can change or revoke this access in Settings, under Clients.",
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
          h.div.class("flex flex-col gap-2 sm:flex-row").children(
            Button(h, {
              tone: "primary",
              className: "min-h-11 flex-1",
              disabled: model.stage !== "Choosing",
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Allowed(),
            }).children(model.stage === "Approving" && Spinner(h), "Allow access"),
            Button(h, {
              className: "min-h-11 flex-1",
              disabled: model.stage !== "Choosing",
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Cancelled({ refusal }),
            }).children("Cancel"),
          ),
          h.p
            .attr("role", "status")
            .class("text-ink-muted empty:sr-only")
            .children(
              model.stage === "Leaving"
                ? `Returning to ${name}. If nothing happens, go back to it yourself.`
                : "",
            ),
        );

      const content = () => {
        if (user === null) {
          return h.div
            .class(notice)
            .children(
              title(h, "Turn on sign-in to connect a client"),
              h.p.children(
                "Sign-in is off, so anyone who can open this dashboard could approve a client. Turn it on, then connect again from the client.",
              ),
              h.a
                .attr("href", AppRoute.Authentication.href())
                .class(linkClass)
                .children("Open authentication settings"),
            );
        }

        if (AsyncResult.isFailure(review)) {
          return h.div.class(notice).children(
            title(h, "Unable to check this request"),
            h.p.attr("role", "alert").children("Check that the hub is running, then try again."),
            Button(h, {
              disabled: review.waiting,
              focusableWhenDisabled: true,
              onPress: ClientSignInMessage.Retried(),
            }).children("Try again"),
          );
        }

        if (!AsyncResult.isSuccess(review)) {
          return h.p
            .attr("role", "status")
            .class("text-ink-muted")
            .children("Checking this request…");
        }

        return ClientSignInReview.match(review.value, {
          Ready: (request) => approval(request, user),
          Invalid: () =>
            h.div
              .class(notice)
              .children(
                title(h, "This sign-in link doesn’t work"),
                h.p.children(
                  "The client sent a request FleetFrog can’t accept, so nothing was shared. Go back to the client and connect again.",
                ),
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

      return h.main
        .class("flex min-h-dvh flex-col items-center justify-center px-4 py-10")
        .children(
          h.div
            .class("w-full max-w-md")
            .children(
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
                .children(content()),
            ),
        );
    },
  })
  .pipe(Component.provide([ReviewSignIn.layer, ApproveSignIn.layer]));
