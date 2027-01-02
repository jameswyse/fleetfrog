import type { InstalledSkills, SkillList } from "@fleetfrog/protocol/skills/installedSkills";
import type { ItemName, SkillSource } from "@fleetfrog/protocol/skills/skillSet";

import type { DemoMachineKey } from "./demoFleetData.ts";

export interface DemoSkillFile {
  readonly path: string;
  readonly text: string;
  readonly executable?: boolean;
}

export interface DemoSkill {
  readonly name: ItemName;
  readonly source?: SkillSource;
  readonly files: readonly DemoSkillFile[];
}

export interface DemoSkillVersion {
  readonly daysAgo: number;
  readonly items: readonly DemoSkill[];
}

const skill = (name: ItemName, description: string, body: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

const agentsFile = (extra = ""): DemoSkill => ({
  name: "AGENTS.md",
  files: [
    {
      path: "AGENTS.md",
      text: `# Working with me

- Run the project's checks before you say a change is done.
- Ask before deleting anything you didn't create.
- Keep commits small, and say why in the message.
${extra}`,
    },
  ],
});

const claudeFile: DemoSkill = {
  name: "CLAUDE.md",
  files: [
    {
      path: "CLAUDE.md",
      text: "@~/.agents/AGENTS.md\n\nUse the Skill tool to load a skill when one fits.\n",
    },
  ],
};

const checkoutForms = (steps: string): DemoSkill => ({
  name: "checkout-forms",
  files: [
    {
      path: "SKILL.md",
      text: skill(
        "checkout-forms",
        "Use when building or changing a Lilypad checkout form, including validation and error messages.",
        `# Checkout forms

${steps}

Read \`references/fields.md\` for the fields each step collects.`,
      ),
    },
    {
      path: "references/fields.md",
      text: "# Fields\n\n| Step | Fields |\n| --- | --- |\n| Address | name, street, suburb, postcode |\n| Delivery | method, instructions |\n| Payment | card, billing postcode |\n",
    },
  ],
});

const firstSteps = `1. Validate each field when the person leaves it, not while they type.
2. Keep what they typed when a step fails.`;

const laterSteps = `${firstSteps}
3. Say what's wrong and how to fix it beside the field.`;

const demoData = (reference: boolean): DemoSkill => ({
  name: "demo-data",
  files: [
    {
      path: "SKILL.md",
      text: skill(
        "demo-data",
        "Use when adding machines, projects or sessions to the sample data.",
        "# Demo data\n\nRun `scripts/seed.sh` to load the sample data into a local database, then check the dashboard.",
      ),
    },
    {
      path: "scripts/seed.sh",
      text: "#!/bin/sh\nset -eu\n\npnpm dev:demo\n",
      executable: true,
    },
    ...(reference
      ? [
          {
            path: "references/machines.md",
            text: "# Sample machines\n\nEach machine needs a key, a platform and at least one repo.\n",
          },
        ]
      : []),
  ],
});

const frontendPolish: DemoSkill & { readonly source: SkillSource } = {
  name: "frontend-polish",
  source: {
    repository: "lilypad-labs/agent-skills",
    path: "skills/frontend-polish",
    ref: "main",
    commit: "4c1d9e27a0b35f6e8d2c7a91b3e5f04d6a8c2e10",
  },
  files: [
    {
      path: "SKILL.md",
      text: skill(
        "frontend-polish",
        "Use when finishing an interface, from spacing and alignment to focus states and empty states.",
        "# Frontend polish\n\nCheck spacing and alignment at each breakpoint, then keyboard focus, then every empty and error state.",
      ),
    },
  ],
};

export const frontendPolishUpdate: DemoSkill & { readonly source: SkillSource } = {
  name: "frontend-polish",
  source: { ...frontendPolish.source, commit: "9b7e02c4d1a6f38e5c0b2d47a9e1f63c8d05b7a2" },
  files: [
    {
      path: "SKILL.md",
      text: skill(
        "frontend-polish",
        "Use when finishing an interface, from spacing and alignment to focus states and empty states.",
        "# Frontend polish\n\nCheck spacing and alignment at each breakpoint, then keyboard focus, then every empty and error state.\n\nRun `scripts/contrast.sh` on each new colour pair before you finish.",
      ),
    },
    {
      path: "scripts/contrast.sh",
      executable: true,
      text: '#!/bin/sh\nset -eu\n\nnpx --yes contrast-check "$1" "$2"\n',
    },
  ],
};

const pullRequestNotes: DemoSkill = {
  name: "pull-request-notes",
  files: [
    {
      path: "SKILL.md",
      text: skill(
        "pull-request-notes",
        "Use when writing a pull request description.",
        "# Pull request notes\n\nStart with the problem, then the change, then how you checked it.",
      ),
    },
  ],
};

export const demoSkillVersions: readonly DemoSkillVersion[] = [
  { daysAgo: 12, items: [agentsFile(), claudeFile, checkoutForms(firstSteps), demoData(false)] },
  {
    daysAgo: 5,
    items: [agentsFile(), claudeFile, checkoutForms(laterSteps), demoData(false), frontendPolish],
  },
  {
    daysAgo: 1,
    items: [
      agentsFile("- Use Australian spelling in anything people read.\n"),
      claudeFile,
      checkoutForms(laterSteps),
      demoData(true),
      frontendPolish,
    ],
  },
];

export const demoSkillDraft: readonly DemoSkill[] = [
  pullRequestNotes,
  checkoutForms(`${laterSteps}
4. Move focus to the first field with a problem.`),
];

const skillMachines: readonly DemoMachineKey[] = ["macbook", "studio", "workstation", "devbox"];

export const allowsDemoSkills = (machine: DemoMachineKey) => skillMachines.includes(machine);

export const demoSkillsReport = (
  machine: DemoMachineKey,
  { version, checksum, items }: SkillList,
): InstalledSkills => ({
  version,
  checksum,
  overrides: [],
  items: items.map(({ name, checksum: installed }) => {
    const item = { name, installed, extras: [], unlinked: [] };

    if (machine === "studio" && name === "checkout-forms") {
      return { ...item, state: { _tag: "Edited" as const, files: ["SKILL.md"] } };
    }

    if (machine === "workstation" && name === "demo-data") {
      return {
        ...item,
        installed: null,
        state: { _tag: "InTheWay" as const, paths: ["~/.agents/skills/demo-data"] },
      };
    }

    return { ...item, state: { _tag: "Installed" as const } };
  }),
});
