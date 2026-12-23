import { Invalid } from "@fleetfrog/client-tools/clientFailure";

import type { CliError } from "effect/cli";

function describe(error: CliError.CliError): readonly string[] {
  switch (error._tag) {
    case "ShowHelp":
      return error.errors.flatMap(describe);
    case "InvalidValue":
      return [`--${error.option}: ${error.expected.replace(/^Schema validation failed: /u, "")}`];
    case "MissingOption":
      return [`--${error.option}: Required`];
    case "UnrecognizedOption":
      return [`${error.option}: Not a flag here`];
    case "MissingArgument":
      return [`${error.argument}: Required`];
    case "UnexpectedArgument":
      return ["Give each value with a flag"];
    case "UnknownSubcommand":
      return ["That command doesn't exist. Run fleetfrog-cli --help to list them"];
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
  const problems = describe(error);

  return new Invalid(problems.length > 0 ? { problem: `${problems.join(". ")}.` } : {});
}
