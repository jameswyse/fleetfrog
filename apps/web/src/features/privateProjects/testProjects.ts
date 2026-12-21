export const projectId = "f036d74d-b741-4c46-a7ea-cf941322049a";
export const other = "f036d74d-9bad-4101-9980-137910dc4934";

export const snapshot = {
  directory: { revision: 0, groups: [], appearances: [] },
  projects: [other, projectId].map((id) => ({
    projectId: id,
    name: "Orchard",
    revision: 1,
    links: [],
    references: [],
  })),
  machines: [],
  repositories: [],
};
