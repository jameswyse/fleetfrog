import { initial } from "./0001_initial.ts";
import { projects } from "./0002_projects.ts";
import { history } from "./0003_history.ts";

export const migrations = {
  "0001_initial": initial,
  "0002_projects": projects,
  "0003_history": history,
};
