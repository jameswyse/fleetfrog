import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import { User } from "@fleetfrog/protocol/domain/user";

const Account = Schema.Literals(["Provider", "Tailscale"]);

const Message = UiSchema.TaggedEnum({ Opened: { account: Account }, Closed: {} });

const Props = Schema.Struct({
  user: User,
  passwords: Schema.Boolean,
  provider: Schema.NullOr(Schema.String),
  tailscale: Schema.NullOr(
    Schema.Struct({ login: Schema.NullOr(Schema.String), isOwn: Schema.Boolean }),
  ),
});

function linkButton<M>(
  h: Html.H<M>,
  { name, label, onPress }: { name: string; label: string; onPress: M },
) {
  return Button(h, { onPress }).children(label, h.span.class("sr-only").children(` ${name}`));
}

const asksPassword = ({ user, passwords }: typeof Props.Type) => passwords && user.hasPassword;

function providerRow(h: Html.H<typeof Message.Type>, props: typeof Props.Type) {
  const { user, provider: name, tailscale } = props;

  if (name === null) {
    return null;
  }

  const linked = user.linkedToProvider;
  const canConfirm = asksPassword(props) || tailscale?.isOwn === true;

  return SettingsRow(h, {
    title: name,
    description: linked ? "Linked" : "Not linked",
    ...((!linked || canConfirm) && {
      control: linkButton(h, {
        name,
        label: linked ? "Link again…" : "Link…",
        onPress: Message.Opened({ account: "Provider" }),
      }),
    }),
  });
}

function tailscaleRow(h: Html.H<typeof Message.Type>, { user, tailscale }: typeof Props.Type) {
  if (tailscale === null) {
    return null;
  }

  const title = "Tailscale";

  if (user.linkedToTailscale) {
    return SettingsRow(h, { title, description: "Linked" });
  }

  return tailscale.login === null
    ? SettingsRow(h, {
        title,
        description: "Not linked. To link it, open the dashboard at its Tailscale address.",
      })
    : SettingsRow(h, {
        title,
        description: "Not linked",
        control: linkButton(h, {
          name: title,
          label: "Link…",
          onPress: Message.Opened({ account: "Tailscale" }),
        }),
      });
}

function describeLink(account: typeof Account.Type, props: typeof Props.Type) {
  const { user, provider, tailscale } = props;
  const providerName = provider ?? "your provider";

  if (account === "Provider") {
    return {
      title: `Link ${providerName}`,
      action: "/auth/oidc/link",
      explanation: user.linkedToProvider
        ? `Next, sign in to ${providerName}. The account you use there replaces the one you're linked to now, including your name, email address and picture, and it may set your role.`
        : `Next, sign in to ${providerName}. Your name, email address and picture will then come from there, and it may set your role.`,
      submit: `Continue to ${providerName}`,
    };
  }

  const effect = `You'll be able to sign in with the Tailscale login ${tailscale?.login ?? ""}.`;

  return {
    title: "Link Tailscale",
    action: "/auth/tailscale/link",
    ...(asksPassword(props)
      ? { explanation: effect, submit: "Link Tailscale" }
      : {
          explanation: `${effect} To confirm it's you, sign in to ${providerName} again.`,
          submit: `Continue to ${providerName}`,
        }),
  };
}

export const LinkedAccounts = Html.component({
  name: "LinkedAccounts",
  props: Props,
  model: Schema.Struct({ linking: Schema.NullOr(Account) }),
  message: Message,
}).make({
  init: () => ({ linking: null }),
  update: {
    Opened: (_, { account }) => ({ linking: account }),
    Closed: () => ({ linking: null }),
  },
  view: (h, { linking }) => {
    const { user } = h.props;
    const link = linking && describeLink(linking, h.props);

    return SettingsSection(h, {
      title: "Linked accounts",
      children: [
        providerRow(h, h.props),
        tailscaleRow(h, h.props),
        link &&
          Dialog(h, {
            key: "link",
            title: link.title,
            open: true,
            onClose: Message.Closed(),
            content: [
              h.form
                .attrs({ method: "post", action: link.action, rel: "external" })
                .class("space-y-4 text-sm")
                .children(
                  h.p(link.explanation),
                  asksPassword(h.props) && [
                    h.input.attrs({
                      hidden: "",
                      readonly: "",
                      name: "username",
                      autocomplete: "username",
                      value: user.email,
                    }),
                    TextField(h, {
                      label: "Your FleetFrog password",
                      name: "password",
                      element: h.input.attrs({
                        type: "password",
                        autocomplete: "current-password",
                        required: "",
                      }),
                    }),
                  ],
                  h.div
                    .class("flex flex-wrap justify-end gap-3")
                    .children(
                      Button(h, { onPress: Message.Closed() }).children("Cancel"),
                      Button(h, { tone: "primary", type: "submit" }).children(link.submit),
                    ),
                ),
            ],
          }),
      ],
    });
  },
});
