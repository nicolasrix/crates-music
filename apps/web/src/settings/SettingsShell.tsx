// The chrome every settings/diagnostics panel renders inside: the app
// Layout (header + drawer) wrapping a two-column body — the secondary
// rail + the active panel. Panels are content-only (no <Layout> of their
// own); App.tsx wraps each one as <SettingsShell active="…"><Panel/>.

import { ReactNode } from "react";

import { Layout } from "../components/Layout";
import { SettingsRail, SettingsRailSelect } from "./SettingsRail";

export function SettingsShell({ active, children }: { active: string; children: ReactNode }) {
  return (
    <Layout palette={null}>
      <div className="settings-shell">
        <SettingsRail active={active} />
        <SettingsRailSelect active={active} />
        <div className="settings-panel">{children}</div>
      </div>
    </Layout>
  );
}
