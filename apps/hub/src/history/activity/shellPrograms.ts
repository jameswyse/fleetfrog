import { Array, Option, Predicate, Schema } from "effect";

import { scriptTool, stringOrComment } from "../apps/sessionApps.ts";

const knownPrograms = new Set(
  `ansible apt apt-get aws awk az bash biome brew bun bunx cargo cat cd chmod chown claude clippy cmake
  codex cp cmp corepack curl cut date deno diff dig docker dotnet du echo eslint export fd ffmpeg find
  flutter gcc gcloud gem gh git go gradle grep gunzip gzip head helm java jest jq just kill kotlinc
  kubectl less ln ls lsof make mise mkdir mktemp mvn mysql ncu next nl node npm npx ollama openssl oxfmt
  oxlint perl pgrep php ping pip pip3 pkill playwright pnpm pnpx podman poetry prettier printf ps psql
  pulumi pwd pytest python python3 rake readlink realpath redis-cli rg rm rmdir rsync ruby ruff rustc
  rustup scp sed seq sh shasum sha256sum sleep sort source sqlite3 ss ssh stat swift systemctl tail tar
  tee terraform touch tr trash tree tsc tsx turbo ubq uname uniq unzip uv uvx vite vitest wc wget which
  wrangler xargs xcodebuild xcrun yarn yq zip zsh`.split(/\s+/),
);

const packageCommands =
  "add audit build check ci create dev dlx exec fix format init install lint list outdated publish remove run start test typecheck update why";

const wordsIn = (list: string) => new Set(list.split(/\s+/));

const withSubcommands = new Map(
  Object.entries({
    bun: { subcommands: packageCommands, optionsWithValue: "-F --cwd --filter" },
    cargo: {
      subcommands:
        "add bench build check clean clippy doc fetch fmt install publish run test tree update",
      optionsWithValue: "-C -Z --color --config --manifest-path",
    },
    docker: {
      subcommands:
        "build buildx compose cp create exec images inspect logs network ps pull push rm rmi run start stop system volume",
      optionsWithValue: "-H -c -l --config --context --host --log-level",
    },
    gh: {
      subcommands: "api auth issue pr release repo run search secret workflow",
      optionsWithValue: "-R --repo",
    },
    git: {
      subcommands: `add apply bisect blame branch cat-file checkout cherry-pick clean clone commit
        config diff fetch grep init log ls-files ls-remote ls-tree merge merge-base merge-tree mv pull
        push rebase reflog remote reset restore rev-list rev-parse revert rm show stash status switch
        tag worktree`,
      optionsWithValue: "-C -c --config-env --git-dir --namespace --work-tree",
    },
    npm: { subcommands: packageCommands, optionsWithValue: "-w --loglevel --prefix --workspace" },
    pnpm: {
      subcommands: packageCommands,
      optionsWithValue: "-C -F --dir --filter --filter-prod --loglevel --reporter",
    },
    yarn: { subcommands: packageCommands, optionsWithValue: "--cwd" },
  }).map(([program, { subcommands, optionsWithValue }]) => [
    program,
    { subcommands: wordsIn(subcommands), optionsWithValue: wordsIn(optionsWithValue) },
  ]),
);

const shells = new Set(["bash", "sh", "zsh"]);
const helpers = new Set(["cd", "echo", "export", "printf", "pwd", "sleep", "source"]);
const outputTrimmers = new Set("cat cut head nl sort tail tee tr uniq wc".split(" "));
const wrappers = new Set(["command", "env", "exec", "nice", "nohup", "sudo", "time", "timeout"]);
const openings = new Set(["!", "do", "elif", "else", "if", "then", "until", "while", "{"]);

const withoutProgram = new Set(
  ". : [ [[ break case continue done esac exit false fi for function local popd pushd read return set shift test trap true unset wait }".split(
    " ",
  ),
);

const maxScriptLength = 16 * 1024;
const maxShellsInside = 3;
const unreadable: readonly string[] = ["other"];

function wordEnd(script: string, start: number) {
  const open: string[] = [];

  for (let at = start; at < script.length; at++) {
    const character = script.charAt(at);
    const closing = open.at(-1);

    if (character === closing) {
      open.pop();
    } else if (closing === "'") {
      continue;
    } else if (character === "\\") {
      at++;
    } else if (character === '"' || character === "`") {
      open.push(character);
    } else if (character === "'" && closing !== '"') {
      open.push(character);
    } else if (script.startsWith("$(", at)) {
      open.push(")");
      at++;
    } else if (character === "(" && closing === ")") {
      open.push(")");
    } else if (closing === undefined && /[\s;&|<>()]/.test(character)) {
      return at;
    }
  }

  return script.length;
}

const heredocOpening = /\d*<<-?[ \t]*(["']?)([\w-]+)\1/y;
const redirection = /(?:\d+|&)?[<>]+[&|]?[ \t]*/y;

function matchAt(pattern: RegExp, script: string, at: number) {
  pattern.lastIndex = at;

  return pattern.exec(script);
}

function heredocEnd(script: string, start: number, delimiter: string) {
  for (let lineStart = start; lineStart < script.length;) {
    const newline = script.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? script.length : newline;

    if (script.slice(lineStart, lineEnd).trim() === delimiter) {
      return lineEnd;
    }

    lineStart = lineEnd + 1;
  }

  return script.length;
}

function unquoted(word: string) {
  return word.replace(/^(["'])([^]*)\1$/, "$2");
}

function programName(word = "") {
  return unquoted(word).replace(/^.*\//s, "");
}

function commandsIn(text: string): ReadonlyArray<readonly string[]> {
  if (text.length > maxScriptLength) {
    return [unreadable];
  }

  const script = text.replaceAll("\\\n", " ");
  const commands: string[][] = [];
  let words: string[] = [];
  let takesPipe = false;
  let heredoc: string | null = null;
  let at = 0;

  const endCommand = (pipes = false) => {
    if (words.length > 0 && !(takesPipe && outputTrimmers.has(programName(words[0])))) {
      commands.push(words);
    }

    words = [];
    takesPipe = pipes;
  };

  while (at < script.length) {
    const character = script.charAt(at);

    if (character === "\n") {
      if (words.length > 0) {
        endCommand();
      }

      at = heredoc === null ? at + 1 : heredocEnd(script, at + 1, heredoc);
      heredoc = null;
    } else if (/\s/.test(character)) {
      at++;
    } else if (character === "#") {
      const newline = script.indexOf("\n", at);
      at = newline === -1 ? script.length : newline;
    } else if (script.startsWith("&&", at) || script.startsWith("||", at)) {
      endCommand();
      at += 2;
    } else if (character === "|") {
      endCommand(true);
      at += script.startsWith("|&", at) ? 2 : 1;
    } else {
      const opening = matchAt(heredocOpening, script, at);
      const redirected = matchAt(redirection, script, at);

      if (opening) {
        heredoc = opening[2] ?? null;
        at += opening[0].length;
      } else if (redirected) {
        at = wordEnd(script, at + redirected[0].length);
      } else if (/[;&()]/.test(character)) {
        endCommand();
        at++;
      } else {
        const end = wordEnd(script, at);
        words.push(script.slice(at, end));
        at = end;
      }
    }
  }

  endCommand();

  return commands;
}

function subcommandOf(program: string, words: readonly string[]) {
  const known = withSubcommands.get(program);

  if (known === undefined) {
    return null;
  }

  for (let at = 0; at < words.length; at++) {
    const word = unquoted(words[at] ?? "");

    if (known.optionsWithValue.has(word)) {
      at++;
    } else if (!/^[-+]/.test(word)) {
      return known.subcommands.has(word)
        ? { name: word, args: words.slice(at + 1).map(unquoted) }
        : null;
    }
  }

  return null;
}

interface ProgramRun {
  readonly kind: "program";
  readonly program: string;
  readonly args: readonly string[];
}

type Run =
  | ProgramRun
  | { readonly kind: "unreadable" }
  | { readonly kind: "script"; readonly script: string };

function runOf(words: readonly string[]): Run | null {
  if (words === unreadable) {
    return { kind: "unreadable" };
  }

  let at = 0;
  let wrapped = false;

  for (; at < words.length; at++) {
    const word = unquoted(words[at] ?? "");

    if (wrappers.has(word)) {
      wrapped = true;
    } else if (
      !openings.has(word) &&
      !/^\w+\+?=/.test(word) &&
      !(wrapped && /^(?:-|\d+(?:\.\d+)?[smhd]?$)/.test(word))
    ) {
      break;
    }
  }

  const program = programName(words[at]);

  if (program === "" || withoutProgram.has(program)) {
    return null;
  }

  if (shells.has(program)) {
    const flag = words.findIndex((word, index) => index > at && /^-[a-z]*c$/.test(word));
    const script = flag === -1 ? undefined : words[flag + 1];

    if (script !== undefined) {
      return { kind: "script", script: unquoted(script) };
    }
  }

  if (!knownPrograms.has(program)) {
    return { kind: "program", program: "other", args: [] };
  }

  const args = words.slice(at + 1);
  const subcommand = subcommandOf(program, args);

  return subcommand
    ? { kind: "program", program: `${program} ${subcommand.name}`, args: subcommand.args }
    : { kind: "program", program, args: args.map(unquoted) };
}

function runsOf(
  commands: readonly (readonly string[])[],
  scriptsIn: (word: string) => readonly string[] = () => [],
) {
  const runs: Exclude<Run, { readonly kind: "script" }>[] = [];
  let inside = commands;

  for (let shellsInside = 0; inside.length > 0; shellsInside++) {
    const scripts = inside.flat().flatMap(scriptsIn);

    for (const run of inside.map(runOf)) {
      if (run?.kind === "script") {
        scripts.push(run.script);
      } else if (run) {
        runs.push(run);
      }
    }

    if (scripts.length > 0 && shellsInside === maxShellsInside) {
      return [...runs, { kind: "unreadable" as const }];
    }

    inside = scripts.flatMap(commandsIn);
  }

  return runs;
}

function distinctPrograms(commands: readonly (readonly string[])[]) {
  const programs = runsOf(commands).map((run) => (run.kind === "program" ? run.program : "other"));
  const main = programs.filter((program) => !helpers.has(program));
  const distinct = [...new Set(main.length > 0 ? main : programs)];

  return distinct.length > 0 ? distinct : ["other"];
}

const Command = Schema.Union([Schema.String, Schema.Array(Schema.String)]);

const decodeCommand = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ command: Command }),
      Schema.Struct({ cmd: Command }),
      Schema.Struct({ CommandLine: Command }),
    ]),
  ),
);

const scriptedShell = /\b(?:exec_command|shell_command|shell)\s*\(\s*(?:\{[^{}]*)?/g;

const scriptedCommand =
  /\b(?:cmd|command)["']?\s*:\s*("(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|`(?:[^`\\]|\\[^])*`)/;

function literalText(text: string) {
  return text
    .slice(1, -1)
    .replace(/\\([^])/g, (_, escaped: string) => (escaped === "n" ? "\n" : escaped));
}

function scriptedCommands(body: string) {
  const code = body.replace(stringOrComment, (text) => " ".repeat(text.length));

  return Array.fromIterable(code.matchAll(scriptedShell)).flatMap(({ index, 0: { length } }) => {
    const [, text] = scriptedCommand.exec(body.slice(index, index + length)) ?? [];

    return text === undefined ? [unreadable] : commandsIn(literalText(text));
  });
}

export const shellTools = [
  "Bash",
  "bash",
  "Shell",
  "shell",
  "shell_command",
  "exec_command",
  "run_command",
  scriptTool,
];

function commandsRun(tool: string, body: string) {
  if (!shellTools.includes(tool)) {
    return null;
  }

  const input = decodeCommand(body);

  if (Option.isSome(input)) {
    return Object.values(input.value).flatMap((command) =>
      Predicate.isString(command) ? commandsIn(command) : [command],
    );
  }

  if (tool !== scriptTool) {
    return [unreadable];
  }

  const commands = scriptedCommands(body);

  return commands.length > 0 ? commands : null;
}

export function shellPrograms(tool: string, body: string): readonly string[] {
  const commands = commandsRun(tool, body);

  return commands === null ? [] : distinctPrograms(commands);
}

const literalProperty =
  /\s*("\w+"|'\w+'|\w+)\s*:\s*("(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|`(?:[^`\\]|\\[^])*`|true|false|null|\d+)\s*(?:,|$)/y;

function directScript(body: string) {
  const [, args] =
    /^\s*(?:text\(\s*)?await\s+tools\.(?:exec_command|shell_command|shell)\(\s*\{([^{}]*)\}\s*\)\s*\)?\s*;?\s*$/.exec(
      body,
    ) ?? [];

  if (!args) {
    return null;
  }

  const fields = new Map<string, string>();
  const end = args.trimEnd().length;

  for (let at = 0; at < end;) {
    const [, key, value] = matchAt(literalProperty, args, at) ?? [];

    if (!key || !value) {
      return null;
    }

    at = literalProperty.lastIndex;
    const name = unquoted(key) === "cmd" ? "command" : unquoted(key);

    if (name !== "command" && name !== "workdir") {
      continue;
    }

    if (fields.has(name) || !/^["'`]/.test(value) || /\\[ux]/.test(value)) {
      return null;
    }

    fields.set(name, literalText(value));
  }

  return { command: fields.get("command"), workdir: fields.get("workdir") };
}

export function literalShellRuns(tool: string, body: string) {
  const input = decodeCommand(body);
  const script = tool === scriptTool ? directScript(body) : null;

  const command =
    script?.command ?? (Option.isSome(input) ? Object.values(input.value)[0] : undefined);

  if (!command) {
    return null;
  }

  const outer = Predicate.isString(command) ? null : runOf(command);
  const literal = outer?.kind === "script" ? outer.script : command;
  const source = (Predicate.isString(literal) ? literal : literal.join(" ")).trim();

  if (/[|<>;\n\r&()!#]/.test(source.replaceAll("&&", ""))) {
    return null;
  }

  const commands = Predicate.isString(literal) ? commandsIn(source) : [literal];

  if (
    source.includes("&&") &&
    commands.some(
      ([name]) =>
        !["cat", "head", "tail", "sed", "pwd", "cd", "echo", "printf", "ls"].includes(
          programName(name),
        ),
    )
  ) {
    return null;
  }

  const runs = runsOf(commands);

  return { runs, workdir: script?.workdir, single: !source.includes("&&") && runs.length === 1 };
}

function restoresFiles(args: readonly string[]) {
  const paths = args.indexOf("--");
  const has = (...options: string[]) => args.some((arg) => options.includes(arg));

  return (
    (paths !== -1 && paths < args.length - 1) ||
    has("--ours", "--theirs", "--patch", "-p", ".") ||
    (!has("-b", "-B", "--orphan") && args.filter((arg) => !arg.startsWith("-")).length > 1)
  );
}

function movesToPullRequest(args: readonly string[]) {
  const action = args.find(
    (arg, at) => !arg.startsWith("-") && !["-R", "--repo"].includes(args[at - 1] ?? ""),
  );

  return (
    action === "checkout" ||
    action === "co" ||
    (action === "merge" && args.some((arg) => arg === "--delete-branch" || /^-\w*d/.test(arg)))
  );
}

function movesBranch({ program, args }: ProgramRun) {
  if (args.includes("--help") || args.includes("-h")) {
    return false;
  }

  switch (program) {
    case "git switch":
      return true;
    case "git checkout":
      return !restoresFiles(args);
    case "git worktree":
      return args[0] === "add" || args[0] === "move";
    case "git branch":
      return args.some((arg) => ["-m", "-M", "--move"].includes(arg));
    case "gh pr":
      return movesToPullRequest(args);
    default:
      return false;
  }
}

function substitutedScript(word: string) {
  const start = word.startsWith("'") ? -1 : word.indexOf("$(");

  return start === -1 ? [] : [word.slice(start + 2)];
}

export function mayMoveBranch(tool: string, body: string) {
  return runsOf(commandsRun(tool, body) ?? [], substitutedScript).some(
    (run) => run.kind === "unreadable" || movesBranch(run),
  );
}
