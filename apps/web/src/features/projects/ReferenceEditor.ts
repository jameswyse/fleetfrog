import { Equal, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { UiSchema, Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Select } from "#/ui/Select.ts";
import {
  referencePatterns,
  type ProjectReference,
  type ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

import { cancelButton } from "./cancelButton.ts";
import { serviceTarget } from "./destinations.ts";
import { mark, serviceMarks } from "./directoryIcons.ts";
import { editorProps, EditorEvents, Submission, input, primary } from "./directoryModel.ts";
import { linkMessages, remove } from "./linkControls.ts";
import { visibleSpaces, referenceContext } from "./projectLabels.ts";
import { Draft, saveReference, jiraTarget } from "./referenceDraft.ts";

const Message = UiSchema.TaggedEnum({
  ...linkMessages,
  Drafted: { value: Draft },
  RejectedJiraUrl: {},
});
type Message = typeof Message.Type;
const jiraField = Html.ref("Jira URL", "input");
const lineBreak = /[\r\n]/u;

const fieldGroup =
  "grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-5 max-xs:p-2 max-md:wrap-anywhere";

function savedReference(item: ProjectReference) {
  const { target } = item;

  const identifier =
    target._tag === "Folder"
      ? target.machineId + " · " + visibleSpaces(target.path)
      : serviceTarget(target).id;

  return [item.label, identifier, referenceContext(item)].filter(Boolean).join(" · ");
}

function machinePrompt(offered: number, paired: number) {
  if (offered > 0) {
    return "Choose a machine";
  }

  return paired === 0 ? "Add a machine first" : "No machine has repositories turned on";
}

function machineOptions(
  h: Html.H<Message>,
  paired: ProjectSnapshot["machines"],
  linkedMachineId: string | null,
  machineId: string,
) {
  const machines = paired.filter(
    (item) => item.features.repositories || item.machineId === linkedMachineId,
  );

  return [
    h.option.attr("value", "").children(machinePrompt(machines.length, paired.length)),
    machineId &&
      !machines.some((item) => item.machineId === machineId) &&
      h.option.attr("value", machineId).children(`Unknown machine · ${machineId}`),
    ...machines.map((item) =>
      h.option
        .key(item.machineId)
        .attr("value", item.machineId)
        .children(
          machines.some((m) => m !== item && m.label === item.label)
            ? `${item.label} · ${item.machineId}`
            : item.label,
        ),
    ),
  ];
}

const titleExamples = {
  Folder: "Design notes",
  Jira: "Delivery",
  SentryProject: "Frontend errors",
  AwsAccount: "Production",
};

export const ReferenceEditor = Html.component({
  name: "ReferenceEditor",
  props: Schema.Struct({ ...editorProps, projectId: Schema.String, initial: Draft }),
  model: Schema.Struct({ value: Draft, confirm: Schema.Boolean }),
  message: Message,
  events: EditorEvents,
}).make({
  init: ($) => ({ value: $.props.initial, confirm: false }),
  update: {
    ChangedConfirmation: ($, { confirm }) => $.evolve({ confirm }),
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    Submitted: ($, { command }) =>
      $.emit(EditorEvents.Submitted({ submission: Submission.Project({ command }) })),
    Drafted: ($, { value }) =>
      $.evolve({ value, confirm: false }).emit(
        EditorEvents.ChangedDraft({ dirty: !Equal.equals(value, $.props.initial) }),
      ),
    RejectedJiraUrl: ($) => $.run(HtmlCommand.focus(jiraField, () => Component.noop)),
  },
  view: (h, model) => {
    const { snapshot, blocked, projectId } = h.props;
    const project = snapshot?.projects.find((p) => p.projectId === projectId);

    if (!snapshot || !project) {
      return h.div();
    }

    const { value } = model;

    const update = (key: Exclude<keyof Draft, "kind" | "editing">, text: string) =>
      Message.Drafted({ value: { ...value, [key]: text } });

    const field = (
      key: Exclude<keyof Draft, "kind" | "editing">,
      label: string,
      options: Record<string, string> = {},
    ) => {
      const optional =
        key === "purpose" || key === "region" || key === "resource" || key === "environment";

      return h.label
        .key(key)
        .class("block min-w-0")
        .children(
          label,
          optional && " (optional)",
          (key === "jiraUrl" ? h.input.ref(jiraField) : h.input)
            .class(input)
            .attrs({
              name: key,
              maxlength: "100",
              ...(!optional && { required: "", pattern: ".*\\S.*" }),
              ...options,
            })
            .disabled(blocked)
            .value(value[key])
            .on("input", ({ value: text }) => update(key, text)),
          lineBreak.test(value[key]) &&
            h.span
              .class("mt-1 block text-ink-muted")
              .children("Saved value ", h.code.children(visibleSpaces(value[key]))),
        );
    };

    const numeric = {
      inputmode: "numeric",
      pattern: referencePatterns.numericId.source,
      title: "Enter a positive numeric ID without leading zeros.",
    };

    const { editing, kind, machineId } = value;
    const savedItem = project.references.find((item) => item.linkId === editing?.linkId);

    const linkedMachineId = savedItem?.target._tag === "Folder" ? savedItem.target.machineId : null;

    const invalidJira = kind === "Jira" && value.jiraUrl !== "" && !jiraTarget(value.jiraUrl);

    return h.form
      .class("space-y-5")
      .on("submit", () => {
        const command = saveReference(project.projectId, value);

        return command ? Message.Submitted({ command }) : Message.RejectedJiraUrl();
      })
      .children(
        kind !== "Folder" &&
          !editing &&
          h.fieldset.class("grid grid-cols-3 gap-2 max-xs:grid-cols-1").children(
            h.legend.class("sr-only").children("Service"),
            (["Jira", "SentryProject", "AwsAccount"] as const).map((key) => {
              const logo = serviceMarks[key];

              return h.label
                .class(
                  "flex min-h-14 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-line bg-surface p-2 text-center font-medium max-xs:flex-row focus-within:outline-2 has-checked:border-accent has-checked:bg-accent-soft sm:flex-row",
                )
                .children(
                  h.input
                    .class("sr-only")
                    .attrs({ type: "radio", name: "service" })
                    .checked(kind === key)
                    .disabled(blocked)
                    .on("change", () => Message.Drafted({ value: { ...value, kind: key } })),
                  mark(h, logo.path, logo.tone),
                  logo.name,
                );
            }),
          ),
        h.div.class(fieldGroup).children(
          field("label", "Title", {
            placeholder: titleExamples[kind],
          }),
          kind === "Folder" &&
            h.label.class("min-w-0").children(
              "Machine",
              Select(h, {
                className: "mt-1 max-md:[&_select]:min-h-11",
                element: h.select
                  .attrs({ name: "machineId", required: "" })
                  .disabled(blocked)
                  .value(machineId)
                  .on("change", ({ value: id }) => update("machineId", id)),
                children: machineOptions(h, snapshot.machines, linkedMachineId, machineId),
              }),
            ),
          kind === "Folder" &&
            field("path", "Absolute folder path", {
              maxlength: "4096",
              placeholder: "/work/orchard",
              pattern: referencePatterns.path.source,
              title: "Start with / and omit trailing slashes, . and .. folders.",
            }),
          kind === "Jira" &&
            h.div.class("space-y-1.5").children(
              field("jiraUrl", "Jira project or board URL", {
                placeholder: "https://example.atlassian.net/browse/APP",
                maxlength: "512",
                type: "url",
                "aria-invalid": invalidJira ? "true" : "false",
                "aria-describedby": "jira-help",
              }),
              h.p
                .attr("id", "jira-help")
                .class(invalidJira ? "text-danger" : "text-xs text-ink-muted")
                .children(
                  invalidJira
                    ? "Use an HTTPS Jira project or board link without credentials."
                    : "Paste the URL from a Jira project view or board.",
                ),
            ),
          kind === "SentryProject" &&
            field("organization", "Organisation slug", {
              pattern: referencePatterns.slug.source,
              title: "Use lowercase letters, numbers, hyphens and underscores.",
            }),
          kind === "SentryProject" && field("projectId", "Sentry project ID", numeric),
          kind === "AwsAccount" &&
            field("accountId", "AWS account ID", {
              inputmode: "numeric",
              pattern: referencePatterns.accountId.source,
              title: "Enter all 12 digits.",
            }),
          kind === "AwsAccount" &&
            field("region", "Region", {
              placeholder: "ap-southeast-2",
              pattern: referencePatterns.slug.source,
            }),
          h.p
            .class("text-xs leading-relaxed text-ink-muted")
            .children(
              kind === "Folder"
                ? "Files stay on the machine. Sessions started here join this project."
                : "This link doesn’t grant access. Leave out credentials.",
            ),
        ),
        h.details
          .class("rounded-xl border border-line bg-surface px-5 max-xs:px-2 max-md:wrap-anywhere")
          .children(
            h.summary.class("cursor-pointer py-4 font-medium").children("Additional details"),
            h.div
              .class("grid gap-4 pb-5")
              .children(
                field("purpose", "Purpose", { placeholder: "How should agents use this link?" }),
                field("resource", "Resource", { placeholder: "Member portal" }),
                field("environment", "Environment", { placeholder: "Staging" }),
              ),
          ),
        h.div.class("flex flex-wrap gap-2").children(
          h.button
            .class(primary)
            .attr("type", "submit")
            .disabled(blocked)
            .children(kind === "Folder" ? "Save folder" : "Save service"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
          editing &&
            savedItem &&
            remove(h, Message, {
              confirm: model.confirm,
              blocked,
              label: "Remove reference",
              identifier: savedReference(savedItem),
              command: () => ({
                _tag: "RemoveReference",
                ...editing,
                projectId: project.projectId,
                commandId: SecureRandom.uuidV4Unsafe(),
              }),
            }),
        ),
      );
  },
});
