import type { ProjectRecord } from "@fleetfrog/protocol/projects";

export function recordVersions(records: ReadonlyArray<ProjectRecord>) {
  const byId = new Map(records.map((record) => [record.recordId, record]));
  const replacements = new Map(records.map((record) => [record.replacedBy, record]));

  const earlierThan = ({ recordId }: ProjectRecord): ReadonlyArray<ProjectRecord> => {
    const before = replacements.get(recordId);

    return before === undefined ? [] : [before, ...earlierThan(before)];
  };

  const latestOf = (recordId: string): ProjectRecord | null => {
    const record = byId.get(recordId);

    return record === undefined || record.replacedBy === null
      ? (record ?? null)
      : latestOf(record.replacedBy);
  };

  return {
    current: records.filter(({ replacedBy }) => replacedBy === null),
    earlierThan,
    latestOf,
  };
}
