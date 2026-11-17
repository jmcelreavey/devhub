"use client";
import { useSyncExternalStore } from "react";

/** The ticket that just moved to review and is waiting on "who reviews it?". One at a time: a newer move replaces it. */
export interface AssignPrompt { key: string; status: string; profile?: string }

let current: AssignPrompt | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function requestAssignPrompt(prompt: AssignPrompt) {
  current = prompt;
  emit();
}
export function clearAssignPrompt() {
  if (!current) return;
  current = null;
  emit();
}
export function useAssignPrompt(): AssignPrompt | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => current,
    () => null,
  );
}
