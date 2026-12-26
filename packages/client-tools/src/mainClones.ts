import type { ProjectCopy, ProjectLink } from "@fleetfrog/protocol/projects";

const isLinkedToListedClone = (copy: ProjectCopy, copies: readonly ProjectCopy[]) =>
  copies.some(({ machineId, path }) => machineId === copy.machineId && path === copy.worktree);

export const withMainClones = <Found extends { readonly links: readonly ProjectLink[] }>(
  project: Found,
) => ({
  ...project,
  links: project.links.map((link) => {
    const copies = link.copies.filter(
      (copy) => copy.unavailable || !isLinkedToListedClone(copy, link.copies),
    );

    const worktrees = link.copies.length - copies.length;

    return { ...link, copies, ...(worktrees > 0 && { worktrees }) };
  }),
});
