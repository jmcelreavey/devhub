/** Anything inside a row that handles its own click. */
const ROW_CONTROLS = "a, button, input, select, textarea, label, summary, [role='button'], [role='menu'], [role='menuitem'], [role='checkbox'], [role='dialog'], [contenteditable='true']";

interface RowClick {
  button: number;
  defaultPrevented: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}

/**
 * True when a click landed on a row's own surface, so the row should open its detail: not on a control
 * inside it, not at the end of a text selection, and not in a portal (React bubbles a menu or dialog's
 * clicks to the row that rendered it, though it sits elsewhere in the DOM).
 */
export function isRowOpenClick(event: RowClick): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const { target, currentTarget } = event;
  if (!(target instanceof Element) || !(currentTarget instanceof Element) || !currentTarget.contains(target)) return false;
  const control = target.closest(ROW_CONTROLS);
  // Only controls inside the row count: the row itself may sit in a dialog or side panel.
  if (control && currentTarget.contains(control)) return false;
  const selection = target.ownerDocument.defaultView?.getSelection();
  return !selection || selection.isCollapsed || !currentTarget.contains(selection.anchorNode);
}
