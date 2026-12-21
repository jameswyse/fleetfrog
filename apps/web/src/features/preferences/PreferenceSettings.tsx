import { useId } from "react";

import { Link } from "@tanstack/react-router";

import { useSession } from "#/rpc/session.ts";
import { Switch } from "#/ui/Switch.tsx";

import { projectOwner } from "../privateProjects/projectOwner.ts";
import { SettingsRow, SettingsSection } from "../settings/SettingsSection.tsx";
import { SaveStatus, useAutoSave } from "../settings/useAutoSave.tsx";
import { changePreferences, usePreferences } from "./preferences.ts";
import { ThemePicker } from "./ThemePicker.tsx";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

export function PreferenceSettings({ title }: { readonly title: string }) {
  const themeId = useId();
  const blurId = useId();
  const projectsId = useId();
  const owner = projectOwner(useSession());
  const { blurPersonal, slowProjectUpdates } = usePreferences();
  const { state, save } = useAutoSave();
  const change = (next: Partial<Preferences>) => void save(() => changePreferences(next));

  return (
    <>
      <SettingsSection title={title} status={<SaveStatus state={state} />}>
        <SettingsRow
          title={<span id={themeId}>Theme</span>}
          control={
            <ThemePicker
              labelledBy={themeId}
              onPick={(colorScheme) => change({ colorScheme })}
              className="w-64"
            />
          }
        />
        <SettingsRow
          title="Blur emails and usernames"
          description="For sharing your screen. Email addresses, and usernames from services such as GitHub, stay blurred until you point at them."
          htmlFor={blurId}
          control={
            <Switch
              id={blurId}
              checked={blurPersonal}
              onChange={(on) => change({ blurPersonal: on })}
              aria-describedby={`${blurId}-description`}
            />
          }
        />
      </SettingsSection>
      {owner && (
        <SettingsSection title="Projects">
          <SettingsRow
            title="Project groups"
            description="Organise your projects across devices."
            control={
              <Link
                className="font-medium text-accent-text hover:underline"
                to="/projects"
                search={{ groups: 1 }}
              >
                Manage groups
              </Link>
            }
          />
          <SettingsRow
            title="Refresh projects every minute"
            description="Next time you open Projects, check the hub every minute instead of every two seconds. This doesn’t scan your machines."
            htmlFor={projectsId}
            control={
              <Switch
                id={projectsId}
                checked={slowProjectUpdates === true}
                onChange={(checked) => change({ slowProjectUpdates: checked })}
                aria-describedby={`${projectsId}-description`}
              />
            }
          />
        </SettingsSection>
      )}
    </>
  );
}
