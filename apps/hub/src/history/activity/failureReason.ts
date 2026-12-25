import type { FailureReason } from "@fleetfrog/protocol/domain/activityReport";
import type { ToolFailure } from "@fleetfrog/protocol/domain/history";

interface FailedCall {
  readonly outcome: ToolFailure["outcome"];
  readonly exitCode: number | null;
  readonly error: string | null;
  readonly output: string;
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
  ["timed-out", /command timed out|(?:^|operation |error: )timed out after \d/im],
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
    /could not resolve host|connection (?:refused|reset|timed out)|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|getaddrinfo|network is unreachable|failed to connect to|fetch failed/i,
  ],
  [
    "no-access",
    /permission denied|EACCES|EPERM|operation not permitted|(?:HTTP|status|error)[^\n]{0,20}\b40[13]\b|\b40[13] (?:unauthorized|forbidden)|authentication (?:failed|required)|could not read username|bad credentials|not logged in/i,
  ],
  [
    "wrong-path",
    /no such file or directory|ENOENT|ENOTDIR|EISDIR|not a directory|(?:file|directory|folder|path) (?:does not|doesn't) exist|(?:file|path) not found|cannot find (?:path|the (?:file|path))|did not match any file/i,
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

const scriptOutput = /^Script completed\n[^]*?"output":"([^"]*)"/;

const outputHeader =
  /^(?:(?:Chunk ID|Exit code|Wall time|Process exited|Original token count)[^\n]*\n)+Output:\n/;

const emptyNotices =
  /^(?:exit code:? \d+|command exited with code \d+|\[exit code: \d+\]|\(?no (?:output|matches found|content)\)?)$/gim;

function printedBy(output: string) {
  return (
    scriptOutput.exec(output)?.[1] ?? output.replace(outputHeader, "").replace(emptyNotices, "")
  );
}

function isSearchWithoutMatches({ exitCode, output, tool, programs }: FailedCall) {
  const [program] = programs;

  return (
    exitCode === 1 &&
    printedBy(output).trim() === "" &&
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
  const { outcome, exitCode, error, output, programs } = call;

  if (outcome !== "failed") {
    return endings[outcome];
  }

  if (exitCode === commandNotFoundCode) {
    return "missing-command";
  }

  if (exitCode === timeoutCode) {
    return "timed-out";
  }

  if (isSearchWithoutMatches(call)) {
    return "nothing-found";
  }

  const text = [error, output].filter(Boolean).join("\n");
  const sign = signs.find(([, pattern]) => pattern.test(text));

  return sign?.[0] ?? byProgram(programs);
}
