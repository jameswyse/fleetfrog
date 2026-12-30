import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";

import {
  discardDrafts,
  draftEditors,
  DraftEntry,
  draftsOf,
  unkeptEdits,
} from "../library/editing/drafts.ts";

export const DraftAnswer = Schema.Literals(["Keep", "Discard", "DiscardEdit"]);

const Drafts = Schema.Array(DraftEntry);

export const DraftQuestion = Schema.Struct({
  drafts: Drafts,
  answer: Schema.NullOr(DraftAnswer),
  kind: Schema.Literals(["Stored", "Failed", "Unkept"]),
});

export const SignOutOutcome = UiSchema.TaggedEnum({
  SignedOut: {},
  Ask: { question: DraftQuestion },
  Unconfirmed: {},
});

const ask = (kind: typeof DraftQuestion.Type.kind, drafts: typeof Drafts.Type) =>
  SignOutOutcome.Ask({ question: { kind, drafts, answer: null } });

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
            const shown = new Map(known.map(({ key, value }) => [key, value]));
            const unseen = ({ key, value }: typeof DraftEntry.Type) => shown.get(key) !== value;

            if (answer === "Discard") {
              const drafts = draftsOf(owner);

              if (drafts.some(unseen)) {
                return ask("Stored", drafts);
              }

              if (!discardDrafts(owner, drafts)) {
                return ask("Failed", draftsOf(owner));
              }
            }

            const edits = unkeptEdits(owner);

            if (answer === "DiscardEdit" && edits.length > 0) {
              if (edits.some(unseen)) {
                return ask("Unkept", edits);
              }

              for (const edit of edits) {
                draftEditors.get(edit.key)?.finished();
              }
            } else {
              if (answer !== "Keep") {
                const drafts = draftsOf(owner);

                if (drafts.length > 0) {
                  return ask("Stored", drafts);
                }
              }

              if (edits.length > 0) {
                return ask("Unkept", edits);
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
  { drafts, answer, kind }: typeof DraftQuestion.Type,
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

  const stay = Button(h, {
    tone: kind === "Unkept" ? "primary" : "quiet",
    className: "w-full pointer-coarse:min-h-11",
    disabled: pending,
    focusableWhenDisabled: true,
    onPress: options.onStay,
  }).children(kind === "Unkept" ? "Keep editing" : "Stay signed in");

  const question = (news: string, rest: string, ...choices: ReturnType<typeof choice>[]) =>
    h.div
      .key(kind)
      .attrs({ role: "group", "aria-labelledby": textId })
      .class("flex flex-col gap-2 text-sm", options.className)
      .children(
        h.p
          .ref(questionText)
          .attrs({ id: textId, tabindex: "-1" })
          .class("mb-1")
          .children(h.span.class("block font-medium").children(news), " ", rest),
        ...choices,
      );

  if (kind === "Unkept") {
    return question(
      one ? "Your latest Library edit isn’t saved." : "Your latest Library edits aren’t saved.",
      one ? "If you sign out, you’ll lose it." : "If you sign out, you’ll lose them.",
      stay,
      choice(
        "DiscardEdit",
        "danger",
        one ? "Discard edit and sign out" : "Discard edits and sign out",
      ),
    );
  }

  if (kind === "Failed") {
    return question(
      one ? "Couldn't discard your draft." : "Couldn't discard your drafts.",
      one ? "It's still in this browser." : "They're still in this browser.",
      choice("Discard", "primary", "Try again"),
      choice("Keep", "secondary", "Sign out anyway"),
      stay,
    );
  }

  return question(
    one
      ? "You have an unsaved Library draft."
      : `You have ${count.toLocaleString()} unsaved Library drafts.`,
    one ? "Keep it in this browser?" : "Keep them in this browser?",
    choice("Keep", "primary", "Keep and sign out"),
    choice("Discard", "danger", "Discard and sign out"),
    stay,
  );
}
