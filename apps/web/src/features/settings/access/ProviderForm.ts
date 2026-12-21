import { Effect, Option, Redacted, Schema, Stream, Struct } from "effect";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { sessionFailure } from "#/features/account/signInFailures.ts";
import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { SessionService, viewer } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { TextField } from "#/ui/TextField.ts";
import { AuthSettingsView, isSignInOn, OidcSummary } from "@fleetfrog/protocol/domain/user";

import { SettingsSection } from "../SettingsSection.ts";
import { ButtonSection } from "./ButtonSection.ts";

const requiredFields = [
  ["providerName", "Enter a name for the sign-in button."],
  ["issuerUrl", "Enter the issuer URL, starting with https://."],
  ["clientId", "Enter the client ID."],
  ["dashboardUrl", "Enter the dashboard's URL, starting with https://."],
] as const;

const refs = {
  providerName: Html.ref("ProviderName", "input"),
  issuerUrl: Html.ref("IssuerUrl", "input"),
  clientId: Html.ref("ClientId", "input"),
  dashboardUrl: Html.ref("DashboardUrl", "input"),
};

const activate = Html.ref("Activate", "form");

const ErrorField = Schema.Struct({
  field: Schema.Literals(["providerName", "issuerUrl", "clientId", "dashboardUrl"]),
  message: Schema.String,
});

const Settings = Schema.Struct({
  ...OidcSummary.fields,
  clientSecret: Schema.NullOr(Schema.Redacted(Schema.String)),
});

const Field = Schema.Literals(Struct.keys(OidcSummary.fields));

const Message = UiSchema.TaggedEnum({
  EditedField: { field: Field, value: Schema.String },
  InvalidFields: { errors: Schema.NonEmptyArray(ErrorField) },
  Submitted: { settings: Settings },
  Failed: { message: Schema.String },
  Saved: {},
  Enabled: {},
  ActivationFailed: { message: Schema.String },
  RequestedSignIn: {},
});

const decode = Schema.decodeUnknownOption(Settings);

function submit({ fields }: Html.SubmitPayload) {
  const errors = requiredFields.flatMap(([field, message]) => {
    const value = fields[field]?.trim() ?? "";

    return value === "" ||
      ((field === "issuerUrl" || field === "dashboardUrl") && !URL.canParse(value))
      ? [{ field, message }]
      : [];
  });

  const [first, ...rest] = errors;

  if (first !== undefined) {
    return Message.InvalidFields({ errors: [first, ...rest] });
  }

  const input = decode({
    ...fields,
    clientSecret: fields.clientSecret ? Redacted.make(fields.clientSecret) : null,
    adminGroup: fields.adminGroup?.trim() || null,
    requiredGroup: fields.requiredGroup?.trim() || null,
  });

  if (Option.isNone(input)) {
    return Message.Failed({
      message:
        "Check the details: URLs start with http:// or https://, and the name is at most 80 characters.",
    });
  }

  return Message.Submitted({ settings: input.value });
}

export class SaveProvider extends Command.Service<SaveProvider>()("web/SaveProvider", {
  args: { settings: Settings, enable: Schema.Boolean, signInOn: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const session = yield* SessionService;

      return ({ settings, enable, signInOn }) =>
        hub
          .write((client) =>
            Effect.gen(function* () {
              const owner = enable && signInOn ? yield* session.current : null;
              yield* client.SetOidcSettings({
                settings: {
                  ...settings,
                  clientSecret:
                    settings.clientSecret === null ? null : Redacted.value(settings.clientSecret),
                },
              });

              if (!enable) {
                return Message.Saved();
              }

              if (!signInOn) {
                return Message.RequestedSignIn();
              }

              if (owner?._tag !== "SignedIn" || viewer(yield* session.current) !== owner.user.id) {
                return yield* new WriteRejected("ViewerChanged");
              }

              yield* session
                .changeMethods({ _tag: "EnableProvider" })
                .pipe(Effect.mapError((error) => new WriteRejected(error)));

              return Message.Enabled();
            }),
          )
          .pipe(
            Effect.catchTag("WriteRejected", ({ reason }) =>
              Effect.succeed(
                Message.ActivationFailed({
                  message:
                    reason === "ViewerChanged"
                      ? "Settings saved. You switched accounts before sign-in was enabled."
                      : sessionFailure(reason, "changeMethods"),
                }),
              ),
            ),
            Effect.catch(({ message }) => Effect.succeed(Message.Failed({ message }))),
          );
    }),
  );
}

export const ClearSecret = Mount.make(
  "web/ClearSecret",
  { args: { issuerUrl: Schema.String, clientId: Schema.String, revision: Schema.Int } },
  (input: HTMLInputElement, _, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        input.value = "";
      }),
    ).pipe(Effect.as(Component.noop)),
);

const savedFields = (revision: number) => ({
  draft: {},
  revision: revision + 1,
});

const Model = Schema.Struct({
  draft: Schema.Record(Field, Schema.optionalKey(Schema.String)),
  errors: Schema.Array(ErrorField),
  pending: Schema.Boolean,
  result: Schema.String,
  ok: Schema.Boolean,
  revision: Schema.Int,
});

export const ProviderForm = Html.component({
  name: "ProviderForm",
  props: Schema.Struct({
    settings: AuthSettingsView,
    turningOn: Schema.Boolean,
    origin: Schema.String,
  }),
  model: Model,
  message: Message,
  restore: false,
})
  .make({
    init: () => ({
      draft: {},
      errors: [],
      pending: false,
      result: "",
      ok: false,
      revision: 0,
    }),
    update: {
      EditedField: ($, { field, value }) =>
        $.evolve({ draft: { ...$.model.draft, [field]: value } }),
      InvalidFields: ($, { errors }) =>
        $.evolve({ errors, result: "" }).run(
          HtmlCommand.focus(refs[errors[0].field], () => Component.noop),
        ),
      Submitted: ($, { settings }) =>
        $.model.pending
          ? $.model
          : $.evolve({ errors: [], result: "", pending: true }).run(
              SaveProvider.make({
                settings,
                enable: $.props.turningOn,
                signInOn: isSignInOn($.props.settings),
              }),
            ),
      Failed: ($, { message }) =>
        $.evolve({ pending: false, errors: [], result: message, ok: false }),
      Saved: ($) =>
        $.evolve({
          pending: false,
          result: "Saved. The provider answered.",
          ok: true,
          ...savedFields($.model.revision),
        }),
      ActivationFailed: ($, { message }) =>
        $.evolve({
          pending: false,
          result: message,
          ok: false,
          ...savedFields($.model.revision),
        }),
      RequestedSignIn: ($) =>
        $.evolve(savedFields($.model.revision)).run(
          HtmlCommand.requestSubmit(activate, ({ submitted }) =>
            submitted
              ? Component.noop
              : Message.Failed({ message: "Couldn't start sign-in. Try again." }),
          ),
        ),
      Enabled: ($) =>
        $.evolve({ pending: false, ...savedFields($.model.revision) }).run(
          Command.asNoop(Router.push(AppRoute, AppRoute.Authentication())),
        ),
    },
    view: (h, model) => {
      const { settings, turningOn } = h.props;
      const saved = settings.oidc;
      const signInOn = isSignInOn(settings);

      const field = (key: typeof Field.Type) => ({
        name: key,
        value: model.draft[key] ?? saved?.[key] ?? (key === "dashboardUrl" ? h.props.origin : ""),
        onUpdate: (value: string) => Message.EditedField({ field: key, value }),
      });

      const name = field("providerName").value.trim() || "your provider";

      const label = turningOn
        ? signInOn
          ? "Save and turn on"
          : "Save and sign in with " + name
        : "Save";

      const callback = URL.parse("/auth/oidc/callback", field("dashboardUrl").value);
      const error = (key: keyof typeof refs) => model.errors.find((e) => e.field === key)?.message;

      const input = h.input.attrs({
        autocomplete: "off",
        readonly: model.pending ? "" : undefined,
      });

      return h.div.class("space-y-8").children(
        h.form
          .attrs({ novalidate: "", method: "post" })
          .class("space-y-8")
          .on("submit", submit)
          .children(
            turningOn &&
              h.p
                .class("rounded-xl border border-line bg-surface px-5 py-4 text-sm")
                .children(
                  signInOn
                    ? "Save your provider's details to turn on OpenID Connect."
                    : "Save your provider's details, then sign in through it to check it works. That turns on OpenID Connect, and you stay an admin.",
                ),
            SettingsSection(h, {
              title: "Provider",
              children: [
                h.div.class("space-y-4 px-5 py-4").children(
                  h.p
                    .class("text-sm text-ink-muted")
                    .children(
                      "Create an OAuth2/OpenID application for FleetFrog at your provider, such as Authentik, as a confidential client, then copy its details here.",
                    ),
                  h.div.class("grid gap-4 sm:grid-cols-2").children(
                    TextField(h, {
                      ...field("providerName"),
                      label: "Name",
                      element: input.ref(refs.providerName).attr("placeholder", "Authentik"),
                      hint: "Shown on the sign-in button.",
                      error: error("providerName"),
                    }),
                    TextField(h, {
                      ...field("issuerUrl"),
                      label: "Issuer URL",
                      element: input.ref(refs.issuerUrl).attrs({
                        type: "url",
                        placeholder: "https://auth.example.com/application/o/fleetfrog/",
                      }),
                      error: error("issuerUrl"),
                    }),
                    TextField(h, {
                      ...field("clientId"),
                      label: "Client ID",
                      element: input.ref(refs.clientId),
                      error: error("clientId"),
                    }),
                    TextField(h, {
                      name: "clientSecret",
                      label: "Client secret",
                      element: input
                        .onMount(
                          ClearSecret({
                            issuerUrl: saved?.issuerUrl ?? "",
                            clientId: saved?.clientId ?? "",
                            revision: model.revision,
                          }),
                        )
                        .attrs({
                          type: "password",
                          placeholder: saved === null ? "" : "Saved",
                        }),
                      hint:
                        saved === null
                          ? undefined
                          : "Leave it empty to keep the saved one, unless the issuer URL or client ID changes.",
                    }),
                  ),
                ),
              ],
            }),
            ButtonSection(h, { key: "button", props: { name, icon: settings.icon } }),
            SettingsSection(h, {
              title: "Redirect",
              children: [
                h.div.class("grid gap-4 px-5 py-4 sm:grid-cols-2").children(
                  TextField(h, {
                    label: "Dashboard URL",
                    ...field("dashboardUrl"),
                    element: input.ref(refs.dashboardUrl).attr("type", "url"),
                    hint: "Where people open FleetFrog.",
                    error: error("dashboardUrl"),
                  }),
                  h.div
                    .class("space-y-1.5 text-sm")
                    .children(
                      h.p.class("font-medium").children("Redirect URI"),
                      h.p
                        .class(
                          "min-h-9 rounded-md border border-line bg-surface-raised px-2.5 py-2 font-mono text-[13px] break-all select-all",
                        )
                        .children(callback?.href ?? "Enter the dashboard URL first."),
                      h.p.class("text-ink-muted").children("Register this at the provider."),
                    ),
                ),
              ],
            }),
            SettingsSection(h, {
              title: "Groups",
              children: [
                h.div.class("grid gap-4 px-5 py-4 sm:grid-cols-2").children(
                  TextField(h, {
                    ...field("adminGroup"),
                    label: "Admin group (optional)",
                    element: input,
                    hint: "Members are admins and everyone else is a user, checked at each sign-in. Leave it empty to set roles under Users.",
                  }),
                  TextField(h, {
                    ...field("requiredGroup"),
                    label: "Required group (optional)",
                    element: input,
                    hint: "Only members can sign in. Leave it empty to let in anyone the provider signs in.",
                  }),
                ),
              ],
            }),
            h.div.class("flex flex-wrap items-center justify-between gap-3").children(
              h.p
                .attr("role", "status")
                .class("text-sm empty:hidden")
                .children(
                  model.result !== "" &&
                    h.span.class(model.ok ? "text-clean" : "text-danger").children(model.result),
                ),
              Button(h, {
                tone: "primary",
                type: "submit",
                disabled: model.pending,
                className: "ms-auto",
              }).children(model.pending ? "Checking…" : label),
            ),
          ),
        h.form
          .ref(activate)
          .attrs({ method: "post", action: "/auth/oidc/activate", hidden: "", rel: "external" }),
      );
    },
  })
  .pipe(Component.provide(SaveProvider.layer));
