import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";

import { countDrafts, discardDrafts } from "../library/editing/drafts.ts";

export const DraftAnswer = Schema.Literals(["Keep", "Discard"]);

export const DraftQuestion = Schema.Struct({
  count: Schema.Int,
  answer: Schema.NullOr(DraftAnswer),
  failed: Schema.Boolean,
});

export const SignOutOutcome = UiSchema.TaggedEnum({
  SignedOut: {},
  FoundDrafts: { count: Schema.Int },
  KeptDrafts: { count: Schema.Int },
  Unconfirmed: {},
});

export class SignOut extends Command.Service<SignOut>()("web/SignOut", {
  args: { owner: Schema.String, drafts: Schema.Literals(["Ask", ...DraftAnswer.literals]) },
  success: SignOutOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) =>
        ({ owner, drafts }) =>
          Effect.gen(function* () {
            const count = drafts === "Ask" ? countDrafts(owner) : 0;

            if (count > 0) {
              return SignOutOutcome.FoundDrafts({ count });
            }

            if (drafts === "Discard" && !discardDrafts(owner)) {
              return SignOutOutcome.KeptDrafts({ count: countDrafts(owner) });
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

export const draftQuestionText = Html.ref("Draft question", "p");
const textId = "draft-question";

export function draftQuestion<M>(
  h: Html.H<M>,
  { count, answer, failed }: typeof DraftQuestion.Type,
  options: {
    readonly className?: string;
    readonly onAnswer: (answer: typeof DraftAnswer.Type) => M;
    readonly onStay: M;
  },
) {
  const pending = answer !== null;

  const choice = (value: typeof DraftAnswer.Type, tone: "primary" | "danger", label: string) =>
    Button(h, {
      tone,
      className: "w-full pointer-coarse:min-h-11",
      disabled: pending,
      focusableWhenDisabled: true,
      onPress: options.onAnswer(value),
    }).children(answer === value ? "Signing out…" : label);

  return h.div
    .key("draft-question")
    .attrs({ role: "group", "aria-labelledby": textId })
    .class("flex flex-col gap-2 text-sm", options.className)
    .children(
      h.p
        .ref(draftQuestionText)
        .attrs({ id: textId, tabindex: "-1" })
        .class("mb-1 font-medium text-balance")
        .children(
          count === 1
            ? "Keep your unsaved Library draft in this browser?"
            : `Keep your ${count.toLocaleString()} unsaved Library drafts in this browser?`,
        ),
      choice("Keep", "primary", "Keep and sign out"),
      choice("Discard", "danger", "Discard and sign out"),
      Button(h, {
        tone: "quiet",
        className: "w-full pointer-coarse:min-h-11",
        disabled: pending,
        focusableWhenDisabled: true,
        onPress: options.onStay,
      }).children("Stay signed in"),
      h.p
        .attr("role", "alert")
        .class("text-danger empty:hidden")
        .children(failed ? "Couldn't discard your drafts, so you're still signed in." : ""),
    );
}
