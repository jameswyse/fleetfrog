export const buildName = (version: string, commit: string | null | undefined) =>
  commit ? `${version} (${commit})` : version;
