import type { ReactNode } from "react";

export interface SetupStatus {
  core: boolean;
  github: boolean;
  datadog: boolean;
  datadogAvailable?: boolean;
  datadogStatusError?: boolean;
  slackAvailable?: boolean;
  calendar: boolean;
  jira: boolean;
  infra: boolean;
  /** Jev (TypeSafe) key for QA runs. */
  typesafe?: boolean;
  typesafeVars?: { source: "setup" | "env" | "repo-env" | null };
  /** Whether the Agents (Paseo) daemon password is configured (value never echoed). */
  hasAgentsPassword?: boolean;
  coreVars: { repoRoot: string; notesDir: string; reposDir: string };
  coreDefaults: { repoRoot: string; notesDir: string; reposDir: string };
  /** Running inside the packaged desktop app rather than a browser. */
  desktop?: boolean;
  /** A real DevHub git checkout exists — sync/ship/plugin actions can work. */
  hasCheckout?: boolean;
  reposDirInfo?: { resolved: string; exists: boolean; repoCount: number };
  githubVars: { authenticated: boolean; ghCommand?: string | null };
  datadogVars: {
    hasApiKey: boolean;
    hasApplicationKey: boolean;
    hasEmail: boolean;
    hasScheduleId: boolean;
    email: string;
    scheduleId: string;
    /** Datadog web origin for this org's site, for direct links to the key pages. */
    appOrigin: string;
  };
  calendarVars: { hasClientId: boolean; hasClientSecret: boolean; hasRefreshToken: boolean };
  calendarClientIdPreview: string | null;
  calendarClientSecretPreview: string | null;
  jiraVars: {
    hasDomain: boolean;
    hasEmail: boolean;
    hasApiToken: boolean;
    domain: string;
    email: string;
  };
  infraVars: { awsProfile: string | null; account: string | null; scriptsRepoPath: string | null };
  agentVars: {
    cli: "opencode" | "cursor" | "chatgpt" | "antigravity";
    provider?: "paseo" | "cursor-cli" | "chatgpt-cli" | "antigravity-cli" | "opencode" | "api" | null;
    paseoReady?: boolean;
    opencodeModel: string;
    cursorModel: string;
    cursorAgentInstalled: boolean;
    chatgptCliInstalled?: boolean;
    antigravityCliInstalled?: boolean;
    opencodeInstalled?: boolean;
    apiConfigured?: boolean;
  };

}

export interface PathCheck {
  ok: boolean;
  resolved: string;
  message: string;
  isGitRepo?: boolean;
  hasNotesIndex?: boolean;
  /** Git repositories found directly inside a chosen code folder. */
  repoCount?: number;
}

export interface SetupStepMeta {
  id: string;
  title: string;
  icon: ReactNode;
  description: string;
  configured: boolean;
  optional: boolean;
}

export const SECRET_FIELD_MASK = "••••••••";

export function TipCard({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        padding: "8px 12px",
        borderRadius: "6px",
        border: "1px solid var(--border)",
        background: "var(--bg-elevated)",
        fontSize: "12px",
        color: "var(--text-subtle)",
      }}
    >
      {children}
    </div>
  );
}

export function FeatureCard({
  title,
  description,
  badge,
}: {
  title: string;
  description: string;
  badge: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "12px",
        padding: "12px 16px",
        borderRadius: "8px",
        border: "1px solid var(--border)",
        background: "var(--bg-elevated)",
      }}
    >
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--text)" }}>{title}</div>
        <div style={{ fontSize: "12px", color: "var(--text-subtle)" }}>{description}</div>
      </div>
      <span
        style={{
          fontSize: "10px",
          padding: "2px 8px",
          borderRadius: "4px",
          background: "var(--accent-dim)",
          color: "var(--accent-text, var(--accent))",
          fontWeight: 600,
        }}
      >
        {badge.toUpperCase()}
      </span>
    </div>
  );
}
