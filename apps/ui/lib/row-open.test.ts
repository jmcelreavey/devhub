/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { isRowOpenClick } from "./row-open";

function row() {
  document.body.innerHTML = `<div role="dialog"><ul><li id="row"><p id="reason">Ready for review</p><a id="link" href="/x"><span id="inner">Title</span></a><button id="action">Review</button><input id="tick" type="checkbox" /></li></ul></div><div id="portal"><button id="menu-item">Mark done</button></div>`;
  return document.getElementById("row")!;
}

const click = (currentTarget: Element, id: string, extra: Partial<Parameters<typeof isRowOpenClick>[0]> = {}) =>
  isRowOpenClick({ button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: document.getElementById(id), currentTarget, ...extra });

afterEach(() => { window.getSelection()?.removeAllRanges(); });

// Board thread rows only opened their detail from the title link or the state chip; the row itself ignored clicks.
describe("isRowOpenClick", () => {
  it("opens from the row's own surface, even when the board sits inside a dialog", () => {
    const li = row();
    expect(click(li, "reason")).toBe(true);
    expect(click(li, "row")).toBe(true);
  });

  it("leaves links, buttons, inputs and modified clicks to themselves", () => {
    const li = row();
    expect(click(li, "inner")).toBe(false);
    expect(click(li, "action")).toBe(false);
    expect(click(li, "tick")).toBe(false);
    expect(click(li, "reason", { metaKey: true })).toBe(false);
    expect(click(li, "reason", { defaultPrevented: true })).toBe(false);
  });

  it("ignores clicks bubbled from a portal and the end of a text selection", () => {
    const li = row();
    expect(click(li, "menu-item")).toBe(false);
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("reason")!);
    window.getSelection()!.addRange(range);
    expect(click(li, "reason")).toBe(false);
  });
});
