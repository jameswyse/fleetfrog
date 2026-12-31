import packageJson from "../package.json" with { type: "json" };

export const hubVersion = packageJson.version;
export const hubCommit = process.env.FLEETFROG_COMMIT || null;
export const releaseBuild = process.env.FLEETFROG_RELEASE === "1";
