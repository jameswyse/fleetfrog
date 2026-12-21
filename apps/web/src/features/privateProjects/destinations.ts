import type { ReferenceTarget } from "@fleetfrog/protocol/projects";

function azureSegment(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function webRepository(host: string, parts: readonly string[]) {
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("/"))) {
    return null;
  }

  try {
    const encoded = parts.map(encodeURIComponent).join("/");
    const url = new URL(`https://${host}/${encoded}`);

    return url.hostname === host ? { host, path: parts.join("/"), href: url.href } : null;
  } catch {
    return null;
  }
}

export function repositoryTarget(key: string) {
  const [host, ...parts] = key.slice("remote:".length).split("/");

  if (!key.startsWith("remote:") || !host || !parts.length) {
    return null;
  }

  if (host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") {
    const [version, org, project, repo] = parts;

    if (version !== "v3" || !org || !project || !repo || parts.length !== 4) {
      return null;
    }

    return webRepository("dev.azure.com", [org, project, "_git", repo].map(azureSegment));
  }

  return webRepository(host, parts);
}

export function serviceTarget(target: Exclude<ReferenceTarget, { _tag: "Folder" }>) {
  switch (target._tag) {
    case "JiraProject": {
      const id = target.site + "/browse/" + target.key;

      return { id, href: "https://" + id };
    }

    case "JiraBoard":
      return {
        id: target.site + " · Board " + target.boardId,
        href: "https://" + target.site + "/secure/RapidBoard.jspa?rapidView=" + target.boardId,
      };
    case "SentryProject":
      return {
        id: target.organization + " / " + target.projectId,
        href:
          "https://sentry.io/organizations/" +
          target.organization +
          "/issues/?project=" +
          target.projectId,
      };
    case "AwsAccount":
      return {
        id: [target.accountId, target.region].filter(Boolean).join(" · "),
        href:
          "https://" +
          target.accountId +
          ".signin.aws.amazon.com/console" +
          (target.region ? "?region=" + target.region : ""),
      };

    default: {
      const _exhaustive: never = target;

      return _exhaustive;
    }
  }
}
