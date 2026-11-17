/**
 * A compact, accessibility-tree-style digest of what is visible in DevHub.
 * Headings, the main panel's visible text, and focused or selected elements —
 * not HTML, and never a screenshot.
 */
import { capText } from "@shared/ui-lib/ui-context/caps.ts";

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "PATH", "LINK", "META"]);

function isSkippable(element: Element): boolean {
  if (SKIP_TAGS.has(element.tagName)) return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  if (element instanceof HTMLElement && element.hidden) return true;
  return false;
}

export function isElementInViewport(element: Element, viewport: { width: number; height: number }): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (isSkippable(element)) return false;
  const style = typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
  if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return false;
  return rect.bottom > 0 && rect.right > 0 && rect.top < viewport.height && rect.left < viewport.width;
}

function accessibleName(element: Element): string {
  if (!(element instanceof HTMLElement)) return "";
  const labelled = element.getAttribute("aria-label")?.trim();
  if (labelled) return labelled;
  const text = (element.innerText ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
  return text.slice(0, 160);
}

function collectVisibleText(root: Element, viewport: { width: number; height: number }, maxChars: number): string {
  if (typeof document === "undefined" || typeof document.createTreeWalker !== "function") {
    return (root.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, maxChars);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || isSkippable(parent)) return NodeFilter.FILTER_REJECT;
      if (!isElementInViewport(parent, viewport)) return NodeFilter.FILTER_REJECT;
      if (!node.textContent?.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const parts: string[] = [];
  let used = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    parts.push(text);
    used += text.length + 1;
    if (used >= maxChars) break;
  }
  return parts.join(" ");
}

export function firstVisibleHeading(root: ParentNode, viewport: { width: number; height: number }): string | undefined {
  const headings = root.querySelectorAll("h1, h2, h3, [role='heading']");
  for (const heading of headings) {
    if (!isElementInViewport(heading, viewport)) continue;
    const name = accessibleName(heading);
    if (name) return name;
  }
  return undefined;
}

export function openPanelNames(root: ParentNode, viewport: { width: number; height: number }): string[] {
  const names: string[] = [];
  for (const label of ["Notes", "Tasks", "Diagrams", "Command palette", "Terminal"]) {
    const el = root.querySelector(`[aria-label="${label}"]`);
    if (el && isElementInViewport(el, viewport)) names.push(label.toLowerCase());
  }
  if (root.querySelector?.("dialog[open]")) names.push("dialog");
  return names;
}

export interface DigestParts {
  route: string;
  headings: string[];
  focus?: string;
  selected?: string[];
  visible: string;
}

export function collectDigestParts(
  root: ParentNode,
  options: { route: string; viewport: { width: number; height: number }; maxVisibleChars: number },
): DigestParts {
  const main = (root instanceof Element ? root : root.querySelector?.("#main-content, main, [role='main']")) ?? (root instanceof Element ? root : undefined);
  const scope = (main as Element | null) ?? (root instanceof Element ? root : null);
  const headings: string[] = [];
  if (scope) {
    for (const heading of scope.querySelectorAll("h1, h2, h3, [role='heading']")) {
      if (!isElementInViewport(heading, options.viewport)) continue;
      const name = accessibleName(heading);
      if (name && !headings.includes(name)) headings.push(name);
      if (headings.length >= 8) break;
    }
  }
  const selected: string[] = [];
  const selectedRoot = root instanceof Element ? root : root;
  for (const el of selectedRoot.querySelectorAll?.('[aria-selected="true"], [aria-current="page"], [aria-current="location"]') ?? []) {
    if (!isElementInViewport(el, options.viewport)) continue;
    const name = accessibleName(el);
    if (name && !selected.includes(name)) selected.push(name);
    if (selected.length >= 6) break;
  }
  const active = typeof document !== "undefined" ? document.activeElement : null;
  const focus = active && active !== document.body && isElementInViewport(active, options.viewport)
    ? accessibleName(active)
    : undefined;
  const visible = scope ? collectVisibleText(scope, options.viewport, options.maxVisibleChars) : "";
  return {
    route: options.route,
    headings,
    ...(focus ? { focus } : {}),
    ...(selected.length ? { selected } : {}),
    visible,
  };
}

export function formatDigest(parts: DigestParts, maxBytes: number): string {
  const lines: string[] = [`Route: ${parts.route}`];
  if (parts.headings.length) {
    lines.push("Headings:");
    for (const heading of parts.headings) lines.push(`- ${heading}`);
  }
  if (parts.focus) lines.push(`Focus: ${parts.focus}`);
  if (parts.selected?.length) {
    lines.push("Selected:");
    for (const item of parts.selected) lines.push(`- ${item}`);
  }
  if (parts.visible) {
    lines.push("Visible:");
    lines.push(parts.visible);
  }
  return capText(lines.join("\n"), maxBytes).text;
}
