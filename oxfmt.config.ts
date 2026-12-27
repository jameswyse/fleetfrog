import { createFormatConfig } from "@jameswyse/oxc-config/oxfmt";

export default createFormatConfig({
  ignorePatterns: [".github/workflows/pullfrog.yml", "apps/agent/src/client/commands.json"],
  sortImports: { internalPattern: ["~/", "#", "@fleetfrog/"] },
});
