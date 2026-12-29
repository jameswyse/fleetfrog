import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";

import { discardDrafts, DraftEntry, draftsOf } from "../library/editing/drafts.ts";

export const DraftAnswer = Schema.Literals(["Keep", "Discard"]);

const Drafts = Schema.Array(DraftEntry);

export const DraftQuestion = Schema.Struct({
  drafts: Drafts,
  answer: Schema.NullOr(DraftAnswer),
  failed: Schema.Boolean,
});

export const SignOutOutcome = UiSchema.TaggedEnum({
  SignedOut: {},
  FoundDrafts: { drafts: Drafts },
  KeptDrafts: { drafts: Drafts },
  Unconfirmed: {},
});

export class SignOut extends Command.Service<SignOut>()("web/SignOut", {
  args: { owner: Schema.String, answer: Schema.NullOr(DraftAnswer), known: Drafts },
  success: SignOutOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) =>
        ({ owner, answer, known }) =>
          Effect.gen(function* () {
            const drafts = draftsOf(owner);
            const shown = new Map(known.map(({ key, value }) => [key, value]));

            if (answer !== "Keep" && drafts.some(({ key, value }) => shown.get(key) !== value)) {
              return SignOutOutcome.FoundDrafts({ drafts });
            }

            if (answer === "Discard") {
              const discarded = discardDrafts(owner, drafts);
              const remaining = draftsOf(owner);

              if (!discarded) {
                return SignOutOutcome.KeptDrafts({ drafts: remaining });
              }

              if (remaining.length > 0) {
                return SignOutOutcome.FoundDrafts({ drafts: remaining });
              }
            }

            return yield* session.signOut.pipe(
              Effect.match({
                onFailure: () => SignOutOutcome.Unconfirmed(),
                onSuccess: () => SignOutOutcome.SignedOut(),
              }),
            );
          }),
    ),
  );
}

const questionText = Html.ref("Draft question", "p");
export const focusQuestion = HtmlCommand.focus(questionText, () => Component.noop);
const textId = "draft-question";

type Tone = "primary" | "secondary" | "danger";

export function draftQuestion<M>(
  h: Html.H<M>,
  { drafts, answer, failed }: typeof DraftQuestion.Type,
  options: {
    readonly className: string;
    readonly onAnswer: (answer: typeof DraftAnswer.Type) => M;
    readonly onStay: M;
  },
) {
  const pending = answer !== null;

  const choice = (value: typeof DraftAnswer.Type, tone: Tone, label: string) =>
    Button(h, {
      tone,
      className: "w-full pointer-coarse:min-h-11",
      disabled: pending,
      focusableWhenDisabled: true,
      onPress: options.onAnswer(value),
    }).children(answer === value ? "Signing out…" : label);

  const count = drafts.length;
  const one = count === 1;

  const [news, rest, ...choices] = failed
    ? [
        one ? "Couldn't discard your draft." : "Couldn't discard your drafts.",
        one ? "It's still in this browser." : "They're still in this browser.",
        choice("Discard", "primary", "Try again"),
        choice("Keep", "secondary", "Sign out anyway"),
      ]
    : [
        one
          ? "You have an unsaved Library draft."
          : `You have ${count.toLocaleString()} unsaved Library drafts.`,
        one ? "Keep it in this browser?" : "Keep them in this browser?",
        choice("Keep", "primary", "Keep and sign out"),
        choice("Discard", "danger", "Discard and sign out"),
      ];

  return h.div
    .key(failed ? "drafts-kept" : "drafts-found")
    .attrs({ role: "group", "aria-labelledby": textId })
    .class("flex flex-col gap-2 text-sm", options.className)
    .children(
      h.p
        .ref(questionText)
        .attrs({ id: textId, tabindex: "-1" })
        .class("mb-1")
        .children(h.span.class("block font-medium").children(news), " ", rest),
      ...choices,
      Button(h, {
        tone: "quiet",
        className: "w-full pointer-coarse:min-h-11",
        disabled: pending,
        focusableWhenDisabled: true,
        onPress: options.onStay,
      }).children("Stay signed in"),
    );
}
