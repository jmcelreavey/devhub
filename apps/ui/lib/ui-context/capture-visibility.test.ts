/** @vitest-environment jsdom */

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { intersectClip, isOccludedByTopElement, overflowClipRect, visibleClientRect } from "./capture";

describe("intersectClip", () => {
  it("returns the overlap and null when the boxes miss", () => {
    expect(intersectClip({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 5, top: 5, right: 15, bottom: 15 })).toEqual({
      left: 5,
      top: 5,
      right: 10,
      bottom: 10,
    });
    expect(intersectClip({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 20, top: 20, right: 30, bottom: 30 })).toBeNull();
  });
});

function stubRect(element: HTMLElement, box: { left: number; top: number; width: number; height: number }) {
  element.getBoundingClientRect = () =>
    ({
      x: box.left,
      y: box.top,
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      right: box.left + box.width,
      bottom: box.top + box.height,
      toJSON() {
        return this;
      },
    }) as DOMRect;
}

const viewport = { width: 400, height: 300 };

describe("overflow clipping", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("hides a descendant that sits outside an overflow:hidden ancestor", () => {
    const clipper = document.createElement("div");
    clipper.style.overflow = "hidden";
    const child = document.createElement("div");
    clipper.append(child);
    document.body.append(clipper);
    stubRect(clipper, { left: 0, top: 0, width: 100, height: 40 });
    stubRect(child, { left: 0, top: 80, width: 80, height: 20 });
    expect(overflowClipRect(child, viewport)).toEqual({ left: 0, top: 0, right: 100, bottom: 40 });
    expect(visibleClientRect(child, viewport)).toBeNull();
  });

  it("keeps the visible slice of a descendant that is only partly clipped", () => {
    const clipper = document.createElement("div");
    clipper.style.overflowY = "auto";
    clipper.style.overflowX = "visible";
    const child = document.createElement("div");
    clipper.append(child);
    document.body.append(clipper);
    stubRect(clipper, { left: 0, top: 0, width: 100, height: 40 });
    stubRect(child, { left: 0, top: 20, width: 80, height: 40 });
    expect(visibleClientRect(child, viewport)).toEqual({ left: 0, top: 20, right: 80, bottom: 40 });
  });
});

describe("isOccludedByTopElement", () => {
  const original = document.elementFromPoint;
  const under = () => document.getElementById("under")!;
  const rect = { left: 10, top: 10, right: 90, bottom: 50 };

  beforeEach(() => {
    document.body.innerHTML = '<div id="under"></div><div id="over"></div>';
  });

  afterEach(() => {
    document.elementFromPoint = original;
  });

  it("skips a node covered by a later overlay", () => {
    const over = document.getElementById("over")!;
    document.elementFromPoint = () => over;
    expect(isOccludedByTopElement(under(), rect)).toBe(true);
  });

  it("keeps a node when the hit target is the node itself or a descendant", () => {
    const parent = under();
    const child = document.createElement("span");
    parent.append(child);
    document.elementFromPoint = () => child;
    expect(isOccludedByTopElement(parent, rect)).toBe(false);
    document.elementFromPoint = () => parent;
    expect(isOccludedByTopElement(parent, rect)).toBe(false);
  });

  it("keeps a node when the hit target is an ancestor (e.g. a wrapping button)", () => {
    const wrap = document.createElement("button");
    const parent = under();
    parent.replaceWith(wrap);
    wrap.append(parent);
    document.elementFromPoint = () => wrap;
    expect(isOccludedByTopElement(parent, rect)).toBe(false);
  });
});
