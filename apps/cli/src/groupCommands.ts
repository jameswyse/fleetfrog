import { Array } from "effect";
import { Command } from "effect/cli";

import { cliNames, type operations } from "@fleetfrog/client-tools/operations";

export const cliName = (name: (typeof operations)[number]["name"]) => cliNames[name];

const commandReferences = new Map<string, string>([
  ...Object.entries(cliNames),
  ["library-display", "library-display over MCP"],
]);

export const cliDescription = (text: string) =>
  text.replace(/[a-z]+(?:-[a-z]+)+/gu, (name) => commandReferences.get(name) ?? name);

type CommandName = ReturnType<typeof cliName> | "library-save" | "library-download" | "mcp";

type Group = "Projects" | "Machines" | "Sessions and usage" | "Library" | "Agents";

const summaries: Record<CommandName, readonly [Group, string]> = {
  list: ["Projects", "List projects, machines and repository keys"],
  locate: ["Projects", "Find the project for a folder, Git remote or Jira issue"],
  read: ["Projects", "Show a project's records, problems, repositories and references"],
  record: ["Projects", "Record a decision or result"],
  problems: ["Projects", "List problems reported in a project"],
  "report-problem": ["Projects", "Report a problem you had to work around"],
  "fix-problem": ["Projects", "Mark a problem as fixed"],
  create: ["Projects", "Create a project"],
  rename: ["Projects", "Rename a project"],
  link: ["Projects", "Link a repository to a project"],
  correct: ["Projects", "Change a repository link"],
  unlink: ["Projects", "Remove a repository link"],
  "add-reference": ["Projects", "Add a folder, Jira board, Sentry project or AWS account"],
  "edit-reference": ["Projects", "Replace a reference"],
  "remove-reference": ["Projects", "Remove a reference"],
  machines: ["Machines", "Show each machine's hardware, features and latest readings"],
  repos: ["Machines", "Show the repositories with uncommitted or unpushed work"],
  "history-sessions": ["Sessions and usage", "Find earlier sessions"],
  "history-search": ["Sessions and usage", "Find each message or tool call with a phrase in it"],
  "history-session": ["Sessions and usage", "Read a session"],
  "history-timeline": ["Sessions and usage", "Show what each prompt in a session cost"],
  "history-usage": ["Sessions and usage", "Show tokens and cost between two days"],
  "history-activity": ["Sessions and usage", "Count failed calls, repeated work and compactions"],
  "history-failures": ["Sessions and usage", "List failed calls with their errors"],
  "plan-limits": ["Sessions and usage", "Show how much of each agent's plan is used"],
  "library-search": ["Library", "Find saved files"],
  "library-read": ["Library", "Read a saved item"],
  "library-save": ["Library", "Save files or a folder"],
  "library-edit": ["Library", "Rename, move or pin a saved item"],
  "library-archive": ["Library", "Archive an item that's out of date"],
  "library-restore": ["Library", "Bring an archived item back"],
  "library-download": ["Library", "Download a saved item's files"],
  actions: ["Agents", "Read dashboard settings and available actions"],
  act: ["Agents", "Apply one dashboard action"],
  guide: ["Agents", "Read how agents should use FleetFrog"],
  mcp: ["Agents", "Start the MCP server on standard input and output"],
};

export const summarize = <Name extends CommandName, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
) => command.pipe(Command.withShortDescription(summaries[command.name][1]));

export const groupCommands = <C extends Command.Command.Any & { readonly name: CommandName }>(
  commands: readonly C[],
) =>
  Object.entries(Array.groupBy(commands, ({ name }) => summaries[name][0])).map(
    ([group, members]) => ({ group, commands: members }),
  );
