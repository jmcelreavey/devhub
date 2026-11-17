/**
 * On-demand capture of the visible DevHub viewport, done entirely in the
 * page. The desktop shell is Tauri, not Electron, so there is no
 * webContents.capturePage(); this paints the viewport to a canvas, downscales
 * to ~1280px wide, and JPEG-compresses under 300KB. Called only when the
 * server asks, never in the background.
 *
 * WebKit often refuses to rasterise a foreignObject of the live DOM, so a
 * fallback painter walks visible boxes and text. It is not pixel-perfect,
 * but it is a real image of what is on screen rather than a timeout.
 */
import { fitWithinWidth, SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_WIDTH } from "@shared/ui-lib/ui-context/caps.ts";
import { isElementInViewport } from "./digest";

export interface CapturedScreenshot {
  mimeType: "image/jpeg";
  data: string;
  width: number;
  height: number;
  bytes: number;
}

async function canvasToCappedJpeg(
  canvas: HTMLCanvasElement,
  maxBytes: number,
): Promise<{ data: string; bytes: number }> {
  const qualities = [0.8, 0.7, 0.6, 0.5, 0.42];
  let last: { data: string; bytes: number } | null = null;
  for (const quality of qualities) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) continue;
    const buffer = await blob.arrayBuffer();
    const bytes = buffer.byteLength;
    const data = arrayBufferToBase64(buffer);
    last = { data, bytes };
    if (bytes <= maxBytes) return last;
  }
  if (!last) throw new Error("Could not encode a screenshot of this window.");
  if (last.bytes <= maxBytes) return last;
  const shrink = document.createElement("canvas");
  const scale = Math.sqrt(maxBytes / last.bytes) * 0.9;
  shrink.width = Math.max(1, Math.round(canvas.width * scale));
  shrink.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = shrink.getContext("2d");
  if (!ctx) throw new Error("Could not encode a screenshot of this window.");
  ctx.drawImage(canvas, 0, 0, shrink.width, shrink.height);
  const blob = await new Promise<Blob | null>((resolve) => shrink.toBlob(resolve, "image/jpeg", 0.42));
  if (!blob) throw new Error("Could not encode a screenshot of this window.");
  const buffer = await blob.arrayBuffer();
  if (buffer.byteLength > maxBytes) throw new Error("Screenshot was larger than 300KB after compression.");
  return { data: arrayBufferToBase64(buffer), bytes: buffer.byteLength };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function pageBackground(): string {
  return getComputedStyle(document.body).backgroundColor || "#ffffff";
}

function isTransparent(color: string): boolean {
  const value = color.trim().toLowerCase();
  return !value || value === "transparent" || value === "rgba(0, 0, 0, 0)" || value.endsWith(", 0)");
}

export interface ClipRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function intersectClip(a: ClipRect, b: ClipRect): ClipRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right - left < 1 || bottom - top < 1) return null;
  return { left, top, right, bottom };
}

const CLIP_OVERFLOW = new Set(["hidden", "auto", "scroll", "clip"]);

function overflowAxisClips(specific: string, shorthand: string, index: 0 | 1): boolean {
  if (CLIP_OVERFLOW.has(specific)) return true;
  const parts = shorthand.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return CLIP_OVERFLOW.has(parts[0]!);
  if (parts.length >= 2) return CLIP_OVERFLOW.has(parts[index]!);
  return false;
}

/** Intersection of the viewport and any overflow-clipping ancestors. Null if fully clipped. */
export function overflowClipRect(element: Element, viewport: { width: number; height: number }): ClipRect | null {
  let clip: ClipRect = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
  let current: Element | null = element instanceof Element ? element : null;
  while (current && current !== document.documentElement) {
    if (current instanceof HTMLElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return null;
      const clipX = overflowAxisClips(style.overflowX, style.overflow, 0);
      const clipY = overflowAxisClips(style.overflowY, style.overflow, 1);
      if (clipX || clipY) {
        const rect = current.getBoundingClientRect();
        const next: ClipRect = {
          left: clipX ? rect.left : clip.left,
          top: clipY ? rect.top : clip.top,
          right: clipX ? rect.right : clip.right,
          bottom: clipY ? rect.bottom : clip.bottom,
        };
        const intersection = intersectClip(clip, next);
        if (!intersection) return null;
        clip = intersection;
      }
    }
    current = current.parentElement;
  }
  return clip;
}

function rectAgainstClip(rect: { left: number; top: number; right: number; bottom: number }, clip: ClipRect): ClipRect | null {
  return intersectClip(clip, { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
}

/** The element's box after clipping to overflow ancestors and the viewport. */
export function visibleClientRect(element: Element, viewport: { width: number; height: number }): ClipRect | null {
  const clip = overflowClipRect(element, viewport);
  if (!clip) return null;
  const rect = element.getBoundingClientRect();
  return rectAgainstClip(rect, clip);
}

/**
 * True when the topmost element at the centre of `rect` is not this node
 * or one of its ancestors/descendants — i.e. another layer covers it.
 */
export function isOccludedByTopElement(element: Element, rect: { left: number; top: number; right: number; bottom: number }): boolean {
  if (typeof document.elementFromPoint !== "function") return false;
  const x = (rect.left + rect.right) / 2;
  const y = (rect.top + rect.bottom) / 2;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
  const top = document.elementFromPoint(x, y);
  if (!top) return true;
  return !element.contains(top) && !top.contains(element);
}

function paintVisiblePage(canvas: HTMLCanvasElement, viewWidth: number, viewHeight: number): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not capture this window.");
  const scale = canvas.width / viewWidth;
  ctx.fillStyle = pageBackground();
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.scale(scale, scale);
  const viewport = { width: viewWidth, height: viewHeight };
  const root = document.body;
  const elements = root.querySelectorAll<HTMLElement>("*");
  let painted = 0;
  let visited = 0;
  for (const element of elements) {
    if (visited >= 800 || painted > 1_200) break;
    visited += 1;
    if (!isElementInViewport(element, viewport)) continue;
    const clip = overflowClipRect(element, viewport);
    if (!clip) continue;
    const rect = element.getBoundingClientRect();
    const visible = rectAgainstClip(rect, clip);
    if (!visible) continue;
    if (isOccludedByTopElement(element, visible)) continue;
    const style = getComputedStyle(element);
    if (!isTransparent(style.backgroundColor)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
      ctx.clip();
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
      ctx.restore();
      painted += 1;
    }
    if (style.borderTopWidth !== "0px" && !isTransparent(style.borderTopColor)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
      ctx.clip();
      ctx.strokeStyle = style.borderTopColor;
      ctx.lineWidth = Math.max(1, Number.parseFloat(style.borderTopWidth) || 1);
      ctx.strokeRect(rect.left, rect.top, rect.width, rect.height);
      ctx.restore();
    }
  }
  ctx.fillStyle = getComputedStyle(document.body).color || "#111111";
  const textWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim()) return NodeFilter.FILTER_REJECT;
      if (!isElementInViewport(parent, viewport)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let texts = 0;
  let node: Node | null;
  while (texts < 250 && (node = textWalker.nextNode())) {
    const parent = node.parentElement;
    if (!parent) continue;
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const clip = overflowClipRect(parent, viewport);
    if (!clip) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const visible = rectAgainstClip(rect, clip);
    if (!visible) continue;
    if (isOccludedByTopElement(parent, visible)) continue;
    const style = getComputedStyle(parent);
    const fontSize = Number.parseFloat(style.fontSize) || 13;
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
    ctx.clip();
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
    ctx.fillStyle = style.color || "#111111";
    ctx.textBaseline = "top";
    ctx.fillText(text.slice(0, 200), rect.left, rect.top, Math.max(1, visible.right - visible.left));
    ctx.restore();
    texts += 1;
  }
  ctx.restore();
}

function stripVolatile(clone: Element): void {
  clone.querySelectorAll("script, iframe, video, audio, object, embed, canvas").forEach((node) => node.remove());
}

async function renderViaForeignObject(width: number, height: number): Promise<HTMLCanvasElement> {
  const clone = document.body.cloneNode(true) as HTMLElement;
  stripVolatile(clone);
  clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const serialized = new XMLSerializer().serializeToString(clone);
  const background = pageBackground();
  const svg = `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;overflow:hidden;background:${background}">${serialized}</div>` +
    `</foreignObject></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      const timer = window.setTimeout(() => reject(new Error("foreignObject timed out")), 400);
      img.onload = () => { window.clearTimeout(timer); resolve(img); };
      img.onerror = () => { window.clearTimeout(timer); reject(new Error("Could not capture this window.")); };
      img.src = url;
    });
    const fitted = fitWithinWidth(width, height, SCREENSHOT_MAX_WIDTH);
    const canvas = document.createElement("canvas");
    canvas.width = fitted.width;
    canvas.height = fitted.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not capture this window.");
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, fitted.width, fitted.height);
    ctx.drawImage(image, 0, 0, fitted.width, fitted.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderViaPainter(width: number, height: number, maxWidth: number): HTMLCanvasElement {
  const fitted = fitWithinWidth(width, height, maxWidth);
  const canvas = document.createElement("canvas");
  canvas.width = fitted.width;
  canvas.height = fitted.height;
  paintVisiblePage(canvas, width, height);
  return canvas;
}

/** Cloning a large live DOM into an SVG foreignObject can stall WebKit for
 *  many seconds, so only try that path on small pages. */
export function shouldTryForeignObject(nodeCount: number): boolean {
  return nodeCount <= 400;
}

export async function captureVisiblePage(
  options: { maxWidth?: number; maxBytes?: number } = {},
): Promise<CapturedScreenshot> {
  const maxWidth = options.maxWidth ?? SCREENSHOT_MAX_WIDTH;
  const maxBytes = options.maxBytes ?? SCREENSHOT_MAX_BYTES;
  const width = Math.max(1, window.innerWidth);
  const height = Math.max(1, window.innerHeight);
  const nodeCount = document.body.querySelectorAll("*").length;
  let canvas: HTMLCanvasElement;
  if (shouldTryForeignObject(nodeCount)) {
    try {
      canvas = await renderViaForeignObject(width, height);
    } catch {
      canvas = renderViaPainter(width, height, maxWidth);
    }
  } else {
    canvas = renderViaPainter(width, height, maxWidth);
  }
  const encoded = await canvasToCappedJpeg(canvas, maxBytes);
  return {
    mimeType: "image/jpeg",
    data: encoded.data,
    width: canvas.width,
    height: canvas.height,
    bytes: encoded.bytes,
  };
}
