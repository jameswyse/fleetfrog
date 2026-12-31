import type { PackageTool } from "@fleetfrog/protocol/domain/packageCaches";

export const cacheAction = (tool: PackageTool) =>
  tool === "pnpm" ? "Remove unused packages" : "Clear build results";

export const cacheEffect = (tool: PackageTool) =>
  tool === "pnpm"
    ? "Remove unused packages and tools, cached downloads and registry data. Future installs may need to download them again."
    : "Clear build results and keep downloaded modules. The next Go build takes longer.";
