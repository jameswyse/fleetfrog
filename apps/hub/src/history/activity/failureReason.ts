import type { FailureReason } from "@fleetfrog/protocol/domain/activityReport";
import type { ToolFailure } from "@fleetfrog/protocol/domain/history";

interface FailedCall {
  readonly outcome: ToolFailure["outcome"];
  readonly exitCode: number | null;
  readonly error: string | null;
  readonly output: string | null;
  readonly tool: string;
  readonly programs: readonly string[];
}

const commandNotFoundCode = 127;
const timeoutCode = 124;

const endings = {
  denied: "refused",
  "timed-out": "timed-out",
  cancelled: "cancelled",
} as const satisfies Record<Exclude<ToolFailure["outcome"], "failed">, FailureReason>;

const signs: readonly (readonly [FailureReason, RegExp])[] = [
  [
    "missing-command",
    /command not found|executable file not found|is not recognized as (?:an internal|the name)|^(?:\S+: )?(?:\d+: )?\S+: not found$|\bspawn \S+ ENOENT/im,
  ],
  [
    "edit-mismatch",
    /string to replace|has been modified since|has not been read yet|apply_patch verification failed|failed to find (?:expected lines|context)|oldstring not found|could not find (?:the )?(?:exact text|oldstring)|patch does not apply|patch failed:/i,
  ],
  ["nothing-found", /^(?:=* ?)?no tests? (?:ran|found|files found)/im],
  [
    "failed-tests",
    /\b[1-9]\d* (?:tests? |specs? |suites? )?(?:failed|failing|failures?)\b|\btest result: FAILED|^(?:not ok \d|FAIL\b|--- FAIL)|\bAssertionError\b/im,
  ],
  ["timed-out", /command timed out|(?:^|operation |error: )timed out after \d|^curl: \(28\)/im],
  [
    "failed-check",
    /\berror TS\d+|\berror\[E\d+\]|could not compile|✖ \d+ problems?|\bfound [1-9]\d* (?:errors?|warnings?)|code style issues|format issues found/i,
  ],
  [
    "wrong-arguments",
    /(?:unknown|unrecognized|unrecognised|invalid|illegal|unexpected|missing required) (?:option|flag|argument|parameter|shorthand|subcommand|command)|inputvalidationerror|required parameter|not a (?:git|gh|npm|pnpm|docker) command|missing script: |^usage: /im,
  ],
  [
    "network",
    /could not resolve host|connection (?:refused|reset|timed out)|\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|getaddrinfo|network is unreachable|failed to connect to|fetch failed/i,
  ],
  [
    "no-access",
    /permission denied|\b(?:EACCES|EPERM)\b|operation not permitted|(?:HTTP|status|error)[^\n]{0,20}\b40[13]\b|\b40[13] (?:unauthorized|forbidden)|authentication (?:failed|required)|could not read username|bad credentials|not logged in/i,
  ],
  [
    "wrong-path",
    /no such file or directory|\b(?:ENOENT|ENOTDIR|EISDIR)\b|not a directory|(?:file|directory|folder|path) (?:does not|doesn't) exist|(?:file|path) not found|cannot find (?:path|the (?:file|path))|did not match any file/i,
  ],
  [
    "script-error",
    /^Traceback \(most recent call last\)|^(?:Uncaught )?\w+(?:Error|Exception): |\b[Ss]yntax error\b|parse error near|[Uu]nexpected EOF|^\s+at .+:\d+:\d+\)?$/m,
  ],
];

const testPrograms = /^(?:jest|vitest|pytest|playwright|ubq|\S+ test)$/;

const checkPrograms =
  /^(?:tsc|eslint|oxlint|oxfmt|prettier|biome|clippy|ruff|xcodebuild|\S+ (?:build|check|clippy|fmt|format|lint|typecheck))$/;

const searchPrograms = /^(?:rg|grep|pgrep|which|find|git grep)$/;
const searchTools = /^(?:grep|glob|search|find|ripgrep)$/i;

export const codexScriptOpening = "Script completed\n";

const codexCommand =
  /"exit_code":(-?\d+)[^{}]*?"output":"((?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)/gu;

export const codexOutputHeader =
  /^(?:(?:Chunk ID|Exit code|Wall time|Process exited|Original token count)[^\n]*\n)+Output:\n/;

const emptyNotices =
  /^(?:exit code:? \d+|command exited with code \d+|\[exit code: \d+\]|\(?no (?:output|matches found|content)\)?)$/gim;

function failedCommand({ output, programs }: FailedCall) {
  if (output === null) {
    return { printed: null, programs };
  }

  const commands = output.startsWith(codexScriptOpening) ? [...output.matchAll(codexCommand)] : [];

  const [, , printed] = commands.find(([, exitCode]) => Number(exitCode) !== 0) ?? [];

  if (printed !== undefined) {
    return {
      printed: String(JSON.parse(`"${printed}"`)),
      programs: commands.length === 1 || new Set(programs).size === 1 ? programs : [],
    };
  }

  return commands.length === 0
    ? { printed: output.replace(codexOutputHeader, "").replace(emptyNotices, ""), programs }
    : { printed: null, programs: [] };
}

type FailedCommand = ReturnType<typeof failedCommand>;

function isSearchWithoutMatches(
  { exitCode, tool }: FailedCall,
  { printed, programs }: FailedCommand,
) {
  const [program] = programs;

  return (
    exitCode === 1 &&
    printed?.trim() === "" &&
    (searchTools.test(tool) || (program !== undefined && searchPrograms.test(program)))
  );
}

function byProgram(programs: readonly string[]): FailureReason | null {
  if (programs.some((program) => testPrograms.test(program))) {
    return "failed-tests";
  }

  return programs.some((program) => checkPrograms.test(program)) ? "failed-check" : null;
}

export function failureReason(call: FailedCall): FailureReason | null {
  const { outcome, exitCode, error } = call;

  if (outcome !== "failed") {
    return endings[outcome];
  }

  if (exitCode === commandNotFoundCode) {
    return "missing-command";
  }

  if (exitCode === timeoutCode) {
    return "timed-out";
  }

  const command = failedCommand(call);

  if (isSearchWithoutMatches(call, command)) {
    return "nothing-found";
  }

  const text = [error, command.printed].filter(Boolean).join("\n");
  const sign = signs.find(([, pattern]) => pattern.test(text));

  return sign?.[0] ?? byProgram(command.programs);
}
