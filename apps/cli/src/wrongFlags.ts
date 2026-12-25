import { String } from "effect";

import { invalid } from "@fleetfrog/client-tools/clientFailure";
import { SaveDetails } from "@fleetfrog/client-tools/libraryOperations";
import { earlierNames } from "@fleetfrog/client-tools/operation";
import { operations } from "@fleetfrog/client-tools/operations";

import type { CliError } from "effect/cli";

import type { Problem } from "@fleetfrog/client-tools/clientFailure";

const flagOf = (name: string) => `--${String.kebabCase(name)}`;

const flags = new Set(
  [...operations.map(({ schema }) => schema), SaveDetails].flatMap(({ fields }) =>
    Object.keys(fields).map(flagOf),
  ),
);

const earlierFlags = new Map(
  Object.entries(earlierNames).map(([name, earlier]) => [flagOf(earlier), flagOf(name)]),
);

export function withCurrentFlags(args: readonly string[]) {
  const separator = args.indexOf("--");
  const flagsEnd = separator === -1 ? args.length : separator;

  return args.map((arg, index) => {
    const [flag = "", ...value] = arg.split("=");

    return index < flagsEnd ? [earlierFlags.get(flag) ?? flag, ...value].join("=") : arg;
  });
}

const general = (message: string): Problem => ({ argument: null, message });

function expectation(expected: string) {
  const plain = expected.replace(/^Schema validation failed: /u, "");

  return plain.startsWith("Expected") ? plain : `Expected ${plain}`;
}

function problemsIn(error: CliError.CliError): readonly Problem[] {
  switch (error._tag) {
    case "ShowHelp":
      return error.errors.flatMap(problemsIn);
    case "InvalidValue":
      return [
        {
          argument: error.option,
          message: error.value === "" ? "Needs a value" : expectation(error.expected),
        },
      ];
    case "MissingOption":
      return [{ argument: error.option, message: "Required" }];
    case "MissingArgument":
      return [{ argument: error.argument, message: "Required" }];

    case "UnrecognizedOption": {
      const known = flags.has(error.option);

      return [
        general(
          [
            known
              ? `This command doesn't have ${error.option}.`
              : "This command doesn't have one of those flags.",
            ...error.suggestions.slice(0, 1).map((flag) => `Did you mean ${flag}?`),
            `Run it with --help to list them${known ? "" : "."}`,
            ...(known
              ? []
              : [
                  "Join a value that starts with a hyphen to its flag with =, such as --text=--draft",
                ]),
          ].join(" "),
        ),
      ];
    }

    case "UnexpectedArgument":
      return [general("Give each value with a flag")];
    case "UnknownSubcommand":
      return [general("That command doesn't exist. Run fleetfrog-cli --help to list them")];
    case "DuplicateOption":
    case "UserError":
    case "ValidationError":
      return [];

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

export function wrongFlags(error: CliError.CliError) {
  const problems = problemsIn(error);

  return invalid(
    problems.some(({ argument }) => argument === null)
      ? problems
      : [...problems, general("Run the command with --help to see its flags")],
  );
}
