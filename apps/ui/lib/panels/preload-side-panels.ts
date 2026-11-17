/** Prefetch the lazily split side-panel chunks so the first open isn't a blank wait. */

export function preloadNotesPanel() {
  void import("@/components/notes/NotesOverlay");
}

export function preloadTasksPanel() {
  void import("@/components/tasks/TasksOverlay");
}

export function preloadDiagramsPanel() {
  void import("@/components/diagrams/DiagramsOverlay");
}

export function preloadWorkDetailPanel() {
  void import("@/components/storyboard/TaskDetailPanel");
  void import("@/components/storyboard/PeerPrDetailPanel");
}

export function preloadSidePanelForEvent(event?: string) {
  if (event === "devhub:notes-toggle" || event === "devhub:notes-open-today") preloadNotesPanel();
  else if (event === "devhub:tasks-toggle") preloadTasksPanel();
  else if (event === "devhub:diagrams-toggle") preloadDiagramsPanel();
}

export function preloadSidePanelsOnIdle() {
  const run = () => {
    preloadTasksPanel();
    preloadDiagramsPanel();
    preloadNotesPanel();
  };
  const ric = globalThis.requestIdleCallback;
  if (typeof ric === "function") ric(run, { timeout: 6000 });
  else globalThis.setTimeout(run, 4000);
}
