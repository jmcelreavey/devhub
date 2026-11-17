"use client";

import { useEffect, useRef } from "react";
import { mutate } from "swr";
import { TaskComposer } from "@/components/tasks/TaskComposer";
import styles from "./StoryboardCapture.module.css";

/**
 * Board quick-add: the same composer as the old Tasks tab. Paste a link or
 * Jira key, `@` to link. Enter adds a ready task; Shift+Enter captures a draft.
 */
export function StoryboardCapture({ empty = false, inline = false, id = "storyboard-capture", onCaptured }: { empty?: boolean; inline?: boolean; id?: string; onCaptured?: () => void }) {
  const focusedEmpty = useRef(false);

  useEffect(() => {
    if (!empty || focusedEmpty.current) return;
    focusedEmpty.current = true;
    document.getElementById(id)?.focus();
  }, [empty, id]);

  const onAdded = () => {
    onCaptured?.();
    void mutate((key) => typeof key === "string" && (key.startsWith("/api/storyboard") || key.startsWith("/api/tasks") || key.startsWith("/api/sidebar/counts")));
  };

  return (
    <div className={`${styles.capture}${inline ? ` ${styles.inline}` : ""}`}>
      <TaskComposer
        inputId={id}
        placeholder="Add a task… (paste a link or Jira key, @ to link)"
        onAdded={onAdded}
      />
    </div>
  );
}
