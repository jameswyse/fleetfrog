export const validSkill = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,127}$/u;

export function fileName(path: string | undefined, directory?: string) {
  const parts = path?.split(/[/\\]/);
  const name = path === "SKILL.md" || path === "./SKILL.md" ? directory : parts?.at(-2);

  return parts?.at(-1) === "SKILL.md" && name && validSkill.test(name) ? name : undefined;
}
