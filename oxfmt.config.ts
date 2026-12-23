import { createFormatConfig } from "@jameswyse/oxc-config/oxfmt";

export default createFormatConfig({
  ignorePatterns: [".github/workflows/pullfrog.yml"],
  sortImports: { internalPattern: ["~/", "#", "@fleetfrog/"] },
});
