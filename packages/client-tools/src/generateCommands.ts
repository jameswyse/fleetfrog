import { readFileSync, writeFileSync } from "node:fs";

import { Predicate, Schema, SchemaAST, String } from "effect";

import {
  activityFields,
  fleetAreas,
  deletionAreas,
  fleetCommands,
  requestsArea,
  syncToT3CodeArea,
} from "@fleetfrog/protocol/dashboard/clientActions";

import { oldLibrary } from "./legacyLibrary.ts";
import { fileOperations } from "./libraryTools.ts";
import { operations, repoPulls } from "./operations.ts";
import { repositoryOperations } from "./repositoryOperations.ts";
import { showOperations } from "./showLibraryItem.ts";

const current = [
  ...operations,
  ...repositoryOperations,
  ...fileOperations,
  showOperations[0],
  repoPulls,
];

const commands = [
  ...current,
  ...oldLibrary.filter((old) => !current.some((tool) => tool.name === old.name)),
];
type Tool = (typeof commands)[number]["name"];

const usage = {
  "projects-list": ["List projects", []],
  "projects-find": ["Find projects by folder, Git remote or Jira issue", []],
  "projects-show": ["Read problems, repos and references", ["project"]],
  "projects-create": ["Create a project", ["name"]],
  "projects-rename": ["Rename a project", ["project", "name"]],
  "projects-link": ["Link a repo", ["project", "key"]],
  "projects-edit-link": ["Change a repo link", ["project", "linkId"]],
  "projects-unlink": ["Remove a repo link", ["project", "linkId"]],
  "projects-add-reference": ["Add a folder or an external reference", ["project"]],
  "projects-edit-reference": ["Change a reference", ["project", "linkId"]],
  "projects-order-services": [
    "Put services first in the order given by comma-separated link IDs",
    ["project", "linkIds"],
  ],
  "projects-remove-reference": ["Remove a reference", ["project", "linkId"]],
  "problems-list": ["List problems by project, status, search text or report count", ["project"]],
  "problems-update": ["Post a short update the next agent can act on", ["problem", "text"]],
  "problems-edit-update": ["Correct your own problem update", ["updateId", "text"]],
  "problems-delete-update": ["Delete your own problem update", ["updateId"]],
  "problems-report": ["Report a problem and how you worked around it", ["title"]],
  "problems-merge": ["Merge an open problem into another by ID", ["problem", "into"]],
  "problems-fix": ["Mark a problem as fixed", ["problem"]],
  "repos-list": ["List repos across your machines", []],
  "repos-pulls": ["List open pull requests", []],
  "repos-local": ["Find uncommitted or unpushed work", []],
  "containers-logs": ["Read recent container logs", []],
  "containers-update": ["Ask to update or restore one Compose service", []],
  "caches-list": ["Measure package caches on one machine", []],
  "caches-cleanup": ["Ask to prune a pnpm store or clear the Go build cache", []],
  "containers-cleanup": ["Ask to delete stopped containers or unused Docker resources", []],
  "containers-control": ["Start, stop or restart a container or Compose project", ["action"]],
  "containers-check-updates": ["Check Docker images for updates", ["machine"]],
  "containers-list": ["List Docker containers, images, volumes or networks", []],
  "files-list": ["List files or receiving folders on a machine", ["machine"]],
  "files-review": ["Review files and replacements without sending", ["files"]],
  "files-send": ["Send files or folders to another machine", ["files"]],
  "files-confirm": ["Send a reviewed selection", ["id"]],
  "files-status": ["Check transfer progress", ["id"]],
  "files-cancel": ["Cancel a file transfer", ["id"]],
  "machines-list": ["Compare machines and their latest readings", []],
  "alerts-list": ["List what needs attention, such as full disks and failed backups", []],
  "sessions-list": ["Find sessions by date, text or edited file", []],
  "sessions-search": ["Find matching messages and tool calls", ["text"]],
  "sessions-show": ["Read a session", ["session"]],
  "sessions-outline": ["Show prompts, saves, copies, edits or totals", ["session"]],
  "sessions-timeline": ["Show prompts, steps and costs", ["session"]],
  "usage-show": ["Show tokens and cost by day, model or agent", []],
  "usage-actions": ["Show GitHub Actions runner minutes and cost by repo and UTC day", []],
  "limits-show": ["Show the latest plan limits and usage", []],
  "limits-refresh": ["Ask online machines to read plan limits again", []],
  "insights-show": ["Compare periods, inspect skills or count failed calls and repeated work", []],
  "insights-failures": ["List failed calls and their errors", []],
  "library-search": ["Find files and folders or list a folder", ["query"]],
  "library-show": ["Read a file, folder, history or comments", ["id"]],
  "library-display": ["Get a link to show a file or folder", ["id"]],
  "library-comment": ["Add, edit, resolve, reopen or delete a comment", ["id", "action"]],
  "library-organize": ["Preview, apply or undo a batch of changes", []],
  "library-save": ["Save files or a folder", ["files"]],
  "library-download": ["Download files to a folder", ["id"]],
  "library-edit": ["Rename a folder or edit an item", ["item"]],
  "library-archive": ["Archive an item", ["item"]],
  "library-trashed": ["List items and versions in the Trash", []],
  "library-trash": ["Move an item or version to the Trash for 30 days", ["item"]],
  "library-restore": ["Restore an archived or trashed item or version", ["item"]],
  "library-cancel": ["Cancel your unfinished upload", ["save"]],
  "library-storage": ["Show storage use and known missing files", []],
  "actions-list": ["List available settings and read their current values", ["area"]],
  "actions-run": ["Review and apply a settings change", ["area"]],
  "skills-show": ["List skills and instruction files, or read one", ["name"]],
  "skills-write": ["Write a file of a skill or instruction file into the draft", ["name"]],
  "skills-remove": ["Remove a skill, an instruction file or one file in the draft", ["name"]],
  "skills-discard": ["Discard the draft's change to a skill or instruction file", ["name"]],
  "skills-publish": ["Ask for approval to publish the draft", []],
  guide: ["Read the guide for coding agents", []],
} satisfies Record<Tool, readonly [string, readonly string[]]>;

function flag(key: string, field: Schema.Constraint, newIds: readonly string[], hidden = false) {
  const type = SchemaAST.toEncoded(field.ast);
  const alternatives = SchemaAST.isUnion(type) ? type.types : [type];

  const options = alternatives.every(SchemaAST.isLiteral)
    ? alternatives.map(({ literal }) => literal)
    : undefined;

  const { minimum, maximum } = Schema.toJsonSchemaDocument(field).schema;

  const kind = () => {
    if (key === "steps") {
      return "steps";
    }

    if (
      [
        "remove",
        "names",
        "ids",
        "linkIds",
        "projects",
        "machines",
        "agents",
        "conditions",
        "kinds",
        "machineIds",
        "repositoryKeys",
        "outcomes",
        "userIds",
      ].includes(key)
    ) {
      return "ids";
    }

    if (SchemaAST.isBoolean(type)) {
      return "boolean";
    }

    if (SchemaAST.isNumber(type)) {
      return "integer";
    }

    return alternatives.some(SchemaAST.isObjects) ? "json" : "string";
  };

  return {
    key,
    flag: key === "sha256" ? "file" : String.kebabCase(key),
    kind: kind(),
    options,
    nullable: alternatives.some(SchemaAST.isNull) || undefined,
    hidden: hidden || undefined,
    required:
      (!hidden && !SchemaAST.isOptional(type) && !newIds.includes(key) && key !== "revision") ||
      undefined,
    generate: newIds.includes(key) || undefined,
    minimum: Predicate.isNumber(minimum) ? minimum : undefined,
    maximum: Predicate.isNumber(maximum) && maximum < 2147483647 ? maximum : undefined,
  };
}

const actionAreas = [...fleetAreas, ...deletionAreas, syncToT3CodeArea, requestsArea];

const names = { "actions-list": "settings-list", "actions-run": "settings-set" };

const output = commands.flatMap(({ name, schema, newIds }) => {
  const visible =
    name === "actions-run"
      ? { ...operations.find((op) => op.name === "actions-list")?.schema.fields, ...schema.fields }
      : schema.fields;

  const fields = Object.entries(visible)
    .filter(
      ([key]) =>
        !(name === "actions-run" && key in activityFields) &&
        key !== "complete" &&
        key !== "cleanOnly" &&
        (name !== "actions-run" || key !== "action"),
    )
    .map(([key, field]) => flag(key, field, newIds));

  if (name === "library-save") {
    fields.push(flag("path", Schema.optionalKey(Schema.String), []));
  }

  const old = oldLibrary.find((tool) => tool.name === name);

  if (old) {
    for (const [key, field] of Object.entries(old.schema.fields)) {
      if (!(key in visible)) {
        fields.push(flag(key, field, [], true));
      }
    }
  }

  const command = {
    name: name === "actions-list" || name === "actions-run" ? names[name] : name,
    tool: name,
    hidden: !current.some((tool) => tool.name === name) || undefined,
    summary: usage[name][0],
    positions: usage[name][1] as readonly string[],
    fields,
  };

  if (name === "actions-list" || name === "actions-run") {
    return [
      {
        ...command,
        fleetAreas: actionAreas,
        fields: fields.filter(({ key }) => !(key in activityFields)),
      },
      {
        ...command,
        name,
        fleetAreas: actionAreas,
        fields: fields.map((field) =>
          field.key === "area"
            ? {
                ...field,
                options:
                  name === "actions-run"
                    ? [...fleetCommands, ...deletionAreas, syncToT3CodeArea, "cancel"]
                    : actionAreas,
              }
            : field,
        ),
        summary:
          name === "actions-list"
            ? "Review repo and machine actions, readings and activity"
            : "Review and run a repo or machine action",
      },
    ];
  }

  const result = [command];

  if (name === "machines-list" || name === "repos-list") {
    const key = name === "machines-list" ? "machine" : "repo";
    result.push({
      ...command,
      name: name.replace("list", "show"),
      positions: [key],
      summary:
        key === "machine"
          ? "Show hardware, disks, features and installed agents"
          : "Show a repo and its working copies",
    });
  }

  if (name === "library-search") {
    result.push({
      ...command,
      name: "library-list",
      hidden: true,
      positions: [],
      summary: "List saved items",
    });
  }

  return result;
});

const path = new URL("../../../apps/agent/src/client/commands.json", import.meta.url);
const generated = JSON.stringify(output) + "\n";

if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== generated) {
    throw new Error(
      "Regenerate FleetFrog commands with pnpm --filter @fleetfrog/client-tools generate.",
    );
  }
} else {
  writeFileSync(path, generated);
}
