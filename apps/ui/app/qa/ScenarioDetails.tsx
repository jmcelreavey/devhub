"use client";

import type { FormEvent } from "react";
import type { SavedScenario } from "../../../core/src/lib/qa/schema";
import styles from "./qa.module.css";

interface ScenarioDetailsProps {
  scenario: SavedScenario;
  disabled: boolean;
  onSave: (scenario: SavedScenario) => void;
  onArchive: () => void;
}

export function ScenarioDetails({ scenario, disabled, onSave, onArchive }: ScenarioDetailsProps) {
  const desktop = scenario.surface === "desktop";
  const target = desktop ? scenario.bundleId : scenario.url;
  const saveTarget = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("target") ?? "").trim();
    onSave({ ...scenario, ...(desktop ? { bundleId: value } : { url: value }) });
  };

  return <div className={styles.scenario}>
    <p className={styles.target}><strong>{desktop ? "Application" : "Target"}</strong>{" "}
      {desktop ? <code>{target}</code> : <a href={target} target="_blank" rel="noreferrer">{target}</a>}
    </p>
    <details>
      <summary>{scenario.goals.length} {scenario.goals.length === 1 ? "check" : "checks"}</summary>
      <ul className={styles.goals}>{scenario.goals.map(goal => <li key={goal.id}>
        {goal.description}
        <p><code>{goal.assertion}</code>{goal.selector ? <> · <code>{goal.selector}</code></> : null}{goal.expected ? <> · <code>{goal.expected}</code></> : null}</p>
      </li>)}</ul>
    </details>
    <details>
      <summary>Edit target</summary>
      <form className={styles.form} onSubmit={saveTarget}>
        <label>{desktop ? "Application bundle ID" : "App URL"}<input className="input" name="target" type={desktop ? "text" : "url"} defaultValue={target} required disabled={disabled} /></label>
        <button type="submit" className="btn btn-ghost" disabled={disabled}>Save target</button>
      </form>
    </details>
    <button type="button" className="btn btn-ghost" disabled={disabled} onClick={onArchive}>Archive scenario</button>
  </div>;
}
