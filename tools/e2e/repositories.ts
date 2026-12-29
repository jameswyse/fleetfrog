import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

const ownerProjects = ["clean-project", "dirty-project", "clone-project"] as const;

const projectNames = [
  ...ownerProjects,
  "dirty-switch-project",
  "discard-switch-project",
  "archive-project",
  "shared-copy",
  "agent-switch-project",
  "agent-archive-project",
  "stash-project",
  "discard-project",
  "branches-project",
  "trash-project",
  "purge-project",
  "remove-worktree-project",
  "failure-project",
  "fetch-project",
  "bulk-project",
  "cancel-project",
  "delete-project",
  "empty-trash-a-project",
  "empty-trash-b-project",
  "archive-trash-project",
  "filter-project",
] as const;

export function git(directory: string, ...arguments_: string[]): string {
  return execFileSync("git", ["-C", directory, ...arguments_], {
    env: gitEnvironment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function workingTreeChanges(directory: string) {
  return git(directory, "--no-optional-locks", "status", "--porcelain");
}

export function fixturePaths(directory: string) {
  const projects = path.join(directory, "fixture-repos");
  const archive = path.join(directory, "archive");

  return {
    projects,
    archive,
    secondProjects: path.join(directory, "second-projects"),
    stash: path.join(projects, "stash-project"),
    discard: path.join(projects, "discard-project"),
    branches: path.join(projects, "branches-project"),
    trash: path.join(projects, "trash-project"),
    purge: path.join(projects, "purge-project"),
    removeWorktree: path.join(projects, "remove-worktree-project"),
    removableWorktree: path.join(projects, "removable-worktree"),
    failure: path.join(projects, "failure-project"),
    fetch: path.join(projects, "fetch-project"),
    clone: path.join(projects, "clone-project"),
    bulk: path.join(projects, "bulk-project"),
    cancel: path.join(projects, "cancel-project"),
    delete: path.join(projects, "delete-project"),
    emptyTrashA: path.join(projects, "empty-trash-a-project"),
    emptyTrashB: path.join(projects, "empty-trash-b-project"),
    archiveTrash: path.join(projects, "archive-trash-project"),
    clean: path.join(projects, "clean-project"),
    dirty: path.join(projects, "dirty-project"),
    dirtySwitch: path.join(projects, "dirty-switch-project"),
    discardSwitch: path.join(projects, "discard-switch-project"),
    pull: path.join(projects, "pull-project"),
    filter: path.join(projects, "filter-project"),
    archiveProject: path.join(projects, "archive-project"),
    worktree: path.join(projects, "archive-worktree"),
    agentSwitch: path.join(projects, "agent-switch-project"),
    agentArchive: path.join(projects, "agent-archive-project"),
  };
}

function addRemote(directory: string, checkout: string) {
  const localRemote = path.join(directory, `${path.basename(checkout)}.git`);

  git(directory, "clone", "--bare", checkout, localRemote);
  git(checkout, "remote", "add", "origin", localRemote);
  git(checkout, "fetch", "origin");
  git(checkout, "branch", "--set-upstream-to=origin/main", "main");
  git(checkout, "remote", "set-head", "origin", "main");
}

export function createRepositories(directory: string, access: "open" | "owner") {
  const fixtures = fixturePaths(directory);

  mkdirSync(fixtures.projects);
  mkdirSync(fixtures.archive);
  mkdirSync(fixtures.secondProjects);

  const checkouts = (access === "owner" ? ownerProjects : projectNames).map((name) =>
    path.join(fixtures.projects, name),
  );

  if (access === "open") {
    checkouts.push(path.join(fixtures.secondProjects, "features-project"));
  }

  for (const checkout of checkouts) {
    mkdirSync(checkout);
    git(checkout, "init", "--initial-branch=main");
    git(checkout, "config", "user.name", "FleetFrog E2E");
    git(checkout, "config", "user.email", "e2e@example.test");
    writeFileSync(path.join(checkout, "README.md"), `${path.basename(checkout)}\n`);
    writeFileSync(path.join(checkout, ".gitignore"), "ignored.txt\n");
    git(checkout, "add", ".");
    git(checkout, "commit", "-m", "Initial fixture");
    git(checkout, "branch", "feature/e2e");
  }

  writeFileSync(path.join(fixtures.dirty, "README.md"), "Uncommitted fixture changes\n");
  addRemote(directory, fixtures.clone);
  git(fixtures.clone, "remote", "set-url", "origin", "https://e2e.example.test/clone-project.git");

  if (access === "owner") {
    return checkouts.length;
  }

  writeFileSync(path.join(fixtures.projects, "shared-copy", "ignored.txt"), "Local notes");
  writeFileSync(path.join(fixtures.dirtySwitch, "README.md"), "Uncommitted fixture changes\n");
  writeFileSync(path.join(fixtures.discardSwitch, "README.md"), "Changes to discard\n");
  writeFileSync(path.join(fixtures.stash, "README.md"), "Tracked stash changes\n");
  writeFileSync(path.join(fixtures.stash, "notes.txt"), "Untracked stash changes\n");
  writeFileSync(path.join(fixtures.discard, "README.md"), "Tracked changes to discard\n");
  writeFileSync(path.join(fixtures.discard, "notes.txt"), "Untracked notes to discard\n");
  writeFileSync(path.join(fixtures.discard, "ignored.txt"), "Ignored content to keep\n");
  writeFileSync(path.join(fixtures.trash, "notes.txt"), "Restore these notes\n");
  writeFileSync(path.join(fixtures.trash, "ignored.txt"), "Restore ignored content\n");
  git(fixtures.removeWorktree, "worktree", "add", fixtures.removableWorktree, "feature/e2e");
  writeFileSync(
    path.join(fixtures.removableWorktree, "README.md"),
    "Keep removed worktree changes\n",
  );
  writeFileSync(
    path.join(fixtures.removableWorktree, "ignored.txt"),
    "Disposable ignored content\n",
  );
  git(fixtures.branches, "switch", "-c", "local-only");
  writeFileSync(path.join(fixtures.branches, "local.txt"), "Keep this branch commit\n");
  git(fixtures.branches, "add", ".");
  git(fixtures.branches, "commit", "-m", "Local branch work");
  git(fixtures.branches, "switch", "main");
  git(fixtures.branches, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(fixtures.branches, "update-ref", "refs/remotes/origin/main", "main");
  writeFileSync(path.join(fixtures.archiveProject, "notes.txt"), "Keep these untracked notes\n");
  writeFileSync(path.join(fixtures.archiveProject, "ignored.txt"), "Keep this ignored file\n");
  git(fixtures.archiveProject, "worktree", "add", fixtures.worktree, "feature/e2e");
  writeFileSync(path.join(fixtures.worktree, "worktree-notes.txt"), "Keep worktree notes\n");

  const remote = path.join(directory, "remote.git");

  git(directory, "init", "--bare", "--initial-branch=main", remote);
  git(directory, "clone", remote, fixtures.pull);
  git(fixtures.pull, "config", "user.name", "FleetFrog E2E");
  git(fixtures.pull, "config", "user.email", "e2e@example.test");
  writeFileSync(path.join(fixtures.pull, "README.md"), "Before pull\n");
  git(fixtures.pull, "add", ".");
  git(fixtures.pull, "commit", "-m", "Initial fixture");
  git(fixtures.pull, "push", "--set-upstream", "origin", "main");

  const author = path.join(directory, "remote-author");

  git(directory, "clone", remote, author);
  git(author, "config", "user.name", "FleetFrog E2E");
  git(author, "config", "user.email", "e2e@example.test");
  writeFileSync(path.join(author, "README.md"), "Pulled from the local remote\n");
  git(author, "add", ".");
  git(author, "commit", "-m", "Remote update");
  git(author, "push", "origin", "main");
  git(fixtures.pull, "fetch", "origin");

  for (const checkout of [fixtures.fetch, fixtures.bulk, fixtures.cancel, fixtures.filter]) {
    addRemote(directory, checkout);
  }

  const fetchAuthor = path.join(directory, "fetch-author");

  git(directory, "clone", path.join(directory, "fetch-project.git"), fetchAuthor);
  git(fetchAuthor, "config", "user.name", "FleetFrog E2E");
  git(fetchAuthor, "config", "user.email", "e2e@example.test");
  writeFileSync(path.join(fetchAuthor, "fetched.txt"), "Remote fetch update\n");
  git(fetchAuthor, "add", ".");
  git(fetchAuthor, "commit", "-m", "Fetch update");
  git(fetchAuthor, "push", "origin", "main");
  const filterAuthor = path.join(directory, "filter-author");
  git(directory, "clone", path.join(directory, "filter-project.git"), filterAuthor);
  git(filterAuthor, "config", "user.name", "FleetFrog E2E");
  git(filterAuthor, "config", "user.email", "e2e@example.test");
  writeFileSync(path.join(filterAuthor, "filter.txt"), "Filter stays behind its remote\n");
  git(filterAuthor, "add", ".");
  git(filterAuthor, "commit", "-m", "Filter remote update");
  git(filterAuthor, "push", "origin", "main");
  git(fixtures.filter, "fetch", "origin");

  return checkouts.length + 1;
}
