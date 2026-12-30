import type { Usage } from "@fleetfrog/protocol/domain/history";

export interface ClaudeRecording {
  readonly session: string;
  readonly parent: readonly Usage[] | undefined;
}

function prompt({ claude, model, speed }: Usage) {
  return JSON.stringify([
    model,
    speed ?? "standard",
    claude?.uncached,
    claude?.cached,
    claude?.cacheWrite,
    claude?.cacheWriteHour ?? 0,
  ]);
}

function slot({ claude }: Usage, request: string | null, session?: string) {
  const key = [claude?.message, request, claude?.advisor ?? null];

  return JSON.stringify(
    request === null && claude?.startedAt ? [...key, session, claude.startedAt] : key,
  );
}

export function claudeKeys(reports: readonly Usage[], recording?: ClaudeRecording) {
  const parents = new Map<string, Usage[]>();
  const keys = new Map<Usage, string>();
  const parentReports = recording?.parent ?? reports;

  for (const row of reports) {
    if (!recording?.parent && !row.background && !row.claude?.sidechain) {
      keys.set(row, slot(row, row.request, recording?.session));
    }
  }

  if (keys.size === reports.length) {
    return keys;
  }

  for (const row of parentReports) {
    const { claude, background } = row;

    if (
      !claude?.message ||
      (background && !recording?.parent) ||
      claude.sidechain ||
      claude.uncached === null ||
      claude.output === null ||
      !(claude.uncached || claude.cached || claude.cacheWrite || claude.output)
    ) {
      continue;
    }

    const group = parents.get(claude.message) ?? [];
    group.push(row);
    parents.set(claude.message, group);
  }

  for (const row of reports) {
    const { claude, request, at } = row;

    if (!claude || keys.has(row)) {
      continue;
    }

    const candidates = claude.message && parents.get(claude.message);
    const key = slot(row, request, recording?.session);

    if (!candidates) {
      keys.set(row, key);
      continue;
    }

    const updates = candidates.filter(
      (other) =>
        other.background && other.request === request && other.claude?.advisor === claude.advisor,
    );

    const progress =
      request !== null
        ? updates[0]
        : (updates.find(
            (other) =>
              other.claude?.startedAt === claude.startedAt && prompt(other) === prompt(row),
          ) ??
          updates.find(
            (other) =>
              prompt(other) === prompt(row) && (other.claude?.output ?? 0) < (claude.output ?? 0),
          ));

    if (progress) {
      keys.set(row, slot(progress, request, recording?.session));
      continue;
    }

    const originals = candidates.filter((other) => !other.background);

    if (!originals.length) {
      keys.set(row, key);
      continue;
    }

    const direct = originals.filter((other) => other.claude?.advisor === claude.advisor);

    const matching = direct.filter((other) => other.request === request);

    if (matching.length) {
      if (request === null) {
        const copy = matching.find(
          (other) =>
            prompt(other) === prompt(row) &&
            (other.claude?.startedAt ?? other.at) === (claude.startedAt ?? at),
        );

        keys.set(row, copy ? slot(copy, null, recording?.session) : key);
      } else if (
        matching.every((other) => (other.at ?? "") <= (at ?? "")) &&
        matching.some((other) => prompt(other) === prompt(row))
      ) {
        keys.set(row, key);
      }

      continue;
    }

    const same = direct.find((other) => other.at === at && prompt(other) === prompt(row));

    if (same && (request === null || same.request === null)) {
      if (!recording?.parent) {
        const shared = slot(row, request ?? same.request, recording?.session);
        keys.set(row, shared);
        keys.set(same, shared);
      }

      continue;
    }

    const inputs = originals.filter((other) => other.claude?.advisor === undefined);

    if (
      (new Set(inputs.map((other) => other.request)).size > 1 ||
        (inputs.some((other) => other.request === null) && new Set(inputs.map(prompt)).size > 1)) &&
      !inputs.some((other) => prompt(other) === prompt(row))
    ) {
      keys.set(row, key);
    }
  }

  return keys;
}
