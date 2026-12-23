import { Effect, Option, Redacted, Schema, Stream, Struct } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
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
  Saved: { turnedOff: Schema.Boolean },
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
      message: "Start URLs with http:// or https:// and use up to 80 characters for the name.",
    });
  }

  return Message.Submitted({ settings: input.value });
}

export class SaveProvider extends Command.Service<SaveProvider>()("web/SaveProvider", {
  args: { settings: Settings, enable: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ settings, enable }) =>
          hub
            .write((client) =>
              client.SetOidcSettings({
                settings: {
                  ...settings,
                  clientSecret:
                    settings.clientSecret === null ? null : Redacted.value(settings.clientSecret),
                },
              }),
            )
            .pipe(
              Effect.match({
                onFailure: ({ message }) => Message.Failed({ message }),
                onSuccess: ({ turnedOff }) =>
                  enable && !turnedOff ? Message.RequestedSignIn() : Message.Saved({ turnedOff }),
              }),
            ),
    ),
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
              }),
            ),
      Failed: ($, { message }) =>
        $.evolve({ pending: false, errors: [], result: message, ok: false }),
      Saved: ($, { turnedOff }) =>
        $.evolve({
          pending: false,
          result: turnedOff
            ? "Saved. OpenID Connect is off. All other sessions ended. If the dashboard moved, sign in another way at the new URL. Then turn OpenID Connect back on under Authentication."
            : "Saved. Connected to the provider.",
          ok: true,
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

      const label = turningOn ? "Save and sign in with " + name : "Save";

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
                    ? "To turn on OpenID Connect, sign in through your provider with this admin account after saving."
                    : "After saving, sign in with your provider to turn on OpenID Connect. You'll stay an admin.",
                ),
            !settings.overridden &&
              settings.provider &&
              h.p
                .class("text-sm")
                .children(
                  "Check that you can sign in another way first. Changing the issuer URL, client ID, client secret, either group or the redirect URI generated from the dashboard URL turns off OpenID Connect and signs out all other sessions.",
                ),
            SettingsSection(h, {
              title: "Provider",
              children: [
                h.div.class("space-y-4 px-5 py-4").children(
                  h.p
                    .class("text-sm text-ink-muted")
                    .children(
                      "Register FleetFrog as a confidential OpenID Connect client with your provider.",
                    ),
                  h.div.class("grid gap-4 sm:grid-cols-2").children(
                    TextField(h, {
                      ...field("providerName"),
                      label: "Name",
                      element: input.ref(refs.providerName).attr("placeholder", "Authentik"),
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
                          : "Leave blank to keep the saved secret unless you change the issuer URL or client ID.",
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
                    hint: "Before changing the hostname, check that your provider will keep the same user IDs.",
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
                      h.p.class("text-ink-muted").children("Register this URI with your provider."),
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
                    hint: "At each sign-in, members become admins and everyone else becomes a user. Leave blank to set roles under Users.",
                  }),
                  TextField(h, {
                    ...field("requiredGroup"),
                    label: "Sign-in group (optional)",
                    element: input,
                    hint: "Only members can sign in. Leave blank to allow everyone your provider authenticates.",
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
