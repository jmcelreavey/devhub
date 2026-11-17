"use client";

import { useEffect, useRef } from "react";

const PROTECTED = [
  "input:not([type='checkbox']):not([type='radio']):not([type='range']):not([type='button']):not([type='submit']):not([type='reset'])",
  "textarea", "select", "[contenteditable]:not([contenteditable='false'])", "[role='textbox']",
  ".cm-editor", ".monaco-editor", ".bn-root", ".terminal-wterm", ".terminal-dock", ".terminal-blocks-view", "iframe",
].join(", ");
const CLICKABLE = "a[href], button, summary, label[for], input, [role='button'], [role='link'], [role='switch'], [role='checkbox'], [role='radio'], [role='tab'], [role^='menuitem']";

/** A native custom cursor keeps the hotspot exact while the decorative ring or snow trails behind. */
export function GraphiteCursorFollower({ className = "graphite-cursor-follower", festive = false, snowfall = false }: { className?: string; festive?: boolean; snowfall?: boolean }) {
  const follower = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const trail = useRef<HTMLDivElement>(null);
  const snow = useRef<HTMLDivElement>(null);
  const sparkle = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ring = follower.current;
    const wash = fill.current;
    if (!festive && (!ring || !wash)) return;
    const pointer = window.matchMedia("(hover: hover) and (pointer: fine) and (forced-colors: none)");
    let cursorTarget: Element | null = null;
    let frame = 0;
    let previousTime = 0;
    let x = 0;
    let y = 0;
    let targetX = 0;
    let targetY = 0;
    let scale = 1;
    let targetScale = 1;
    let fillScale = 0;
    let targetFill = 0;
    let lastFlake = 0;
    let flakeIndex = 0;
    let flakeX = 0;
    let flakeY = 0;
    let snowTimer = 0;
    let snowing = false;
    let snowGesture = false;
    let snowIndex = 0;
    const flakes = trail.current ? Array.from(trail.current.children) : [];
    const snowflakes = snow.current ? Array.from(snow.current.children) : [];
    const sparkles = sparkle.current ? Array.from(sparkle.current.children) : [];
    let sparkleIndex = 0;
    const emitSparkles = (originX: number, originY: number) => {
      for (let count = 0; count < 6 && sparkles.length; count++) {
        const piece = sparkles[sparkleIndex++ % sparkles.length];
        for (const animation of piece.getAnimations()) animation.cancel();
        const angle = (count / 6) * Math.PI * 2 + Math.random() * .6;
        const distance = 16 + Math.random() * 14;
        piece.animate([
          { transform: `translate(${originX - 4.5}px, ${originY - 4.5}px) scale(.3) rotate(0deg)`, opacity: 1 },
          { transform: `translate(${originX - 4.5 + Math.cos(angle) * distance}px, ${originY - 4.5 + Math.sin(angle) * distance}px) scale(1) rotate(90deg)`, opacity: .9, offset: .55 },
          { transform: `translate(${originX - 4.5 + Math.cos(angle) * distance * 1.25}px, ${originY - 4.5 + Math.sin(angle) * distance * 1.25 + 6}px) scale(0) rotate(160deg)`, opacity: 0 },
        ], { duration: 460, easing: "cubic-bezier(.22,1,.36,1)" });
      }
    };

    const stopSnowfall = () => {
      snowing = false;
      window.clearTimeout(snowTimer);
      snowTimer = 0;
    };
    const emitSnow = () => {
      if (!snowing || !snowflakes.length) return;
      const flake = snowflakes[snowIndex++ % snowflakes.length];
      for (const animation of flake.getAnimations()) animation.cancel();
      const startX = targetX - 7 + (Math.random() - .5) * 24;
      const startY = targetY - 7;
      const distance = Math.max(48, window.innerHeight - startY + 24);
      const drift = (Math.random() - .5) * 110;
      const size = .45 + Math.random() * .55;
      // Reuse a bounded pool; holding the button never grows the DOM.
      flake.animate([
        { transform: `translate(${startX}px, ${startY}px) rotate(0deg) scale(${size})`, opacity: .85 },
        { transform: `translate(${startX + drift * .4 + 12}px, ${startY + distance * .5}px) rotate(70deg) scale(${size})`, opacity: .7, offset: .5 },
        { transform: `translate(${startX + drift}px, ${startY + distance}px) rotate(150deg) scale(${size * .75})`, opacity: 0 },
      ], { duration: Math.min(7000, Math.max(900, distance / (100 + Math.random() * 50) * 1000)), easing: "linear" });
      snowTimer = window.setTimeout(emitSnow, 110);
    };

    const paint = () => {
      if (!ring || !wash) return;
      ring.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${scale})`;
      wash.style.transform = `scale(${fillScale})`;
    };
    const hide = () => {
      stopSnowfall();
      snowGesture = false;
      cursorTarget?.removeAttribute("data-theme-cursor-target");
      cursorTarget = null;
      if (ring) ring.hidden = true;
      for (const flake of [...flakes, ...snowflakes, ...sparkles]) for (const animation of flake.getAnimations()) animation.cancel();
      cancelAnimationFrame(frame);
      frame = 0;
      previousTime = 0;
    };
    const tick = (time: number) => {
      // Time-based damping keeps the same short lag on 60Hz and 120Hz screens.
      const elapsed = previousTime ? Math.min(time - previousTime, 64) : 16;
      previousTime = time;
      const positionEase = 1 - Math.exp(-elapsed / 55);
      const stateEase = 1 - Math.exp(-elapsed / 45);
      x += (targetX - x) * positionEase;
      y += (targetY - y) * positionEase;
      scale += (targetScale - scale) * stateEase;
      fillScale += (targetFill - fillScale) * stateEase;
      const settled = Math.abs(targetX - x) < .1 && Math.abs(targetY - y) < .1
        && Math.abs(targetScale - scale) < .001 && Math.abs(targetFill - fillScale) < .001;
      if (settled) {
        x = targetX;
        y = targetY;
        scale = targetScale;
        fillScale = targetFill;
      }
      paint();
      frame = settled ? 0 : requestAnimationFrame(tick);
      if (settled) previousTime = 0;
    };
    const move = (event: PointerEvent) => {
      const target = event.target;
      if (!pointer.matches || event.pointerType !== "mouse" || document.hidden
        || !(target instanceof Element) || target.closest(PROTECTED)) {
        hide();
        return;
      }
      if (cursorTarget !== target) {
        cursorTarget?.removeAttribute("data-theme-cursor-target");
        cursorTarget = null;
        // Preserve text, resize, drag and disabled cursors supplied by the control.
        if (!["auto", "default", "pointer"].includes(getComputedStyle(target).cursor)) {
          hide();
          return;
        }
        target.setAttribute("data-theme-cursor-target", "");
        cursorTarget = target;
      }
      const control = target.closest(CLICKABLE);
      const clickable = control !== null && !control.closest(":disabled, [aria-disabled='true'], [inert]");
      targetX = event.clientX;
      targetY = event.clientY;
      targetScale = event.buttons & 1 ? .76 : clickable ? 1.3 : 1;
      targetFill = clickable ? 1 : 0;
      if (event.type === "pointerdown") {
        snowGesture = false;
        if (snowfall && clickable && event.button === 0) emitSparkles(targetX, targetY);
      }
      if ((event.buttons !== 1 && event.buttons !== 2) || event.shiftKey) stopSnowfall();
      else if (snowfall && !control && event.type === "pointerdown") {
        snowGesture = event.button === 2;
        snowing = true;
        emitSnow();
      }
      const now = performance.now();
      if (event.type === "pointermove" && flakes.length && !event.buttons && now - lastFlake > 70 && Math.hypot(targetX - flakeX, targetY - flakeY) > 18) {
        const flake = flakes[flakeIndex++ % flakes.length];
        for (const animation of flake.getAnimations()) animation.cancel();
        flake.animate([
          { transform: `translate(${targetX - 6}px, ${targetY - 6}px) rotate(0deg) scale(.8)`, opacity: .65 },
          { transform: `translate(${targetX + (flakeIndex % 2 ? 8 : -8)}px, ${targetY + 24}px) rotate(40deg) scale(.35)`, opacity: 0 },
        ], { duration: 600, easing: "cubic-bezier(.22,1,.36,1)" });
        lastFlake = now;
        flakeX = targetX;
        flakeY = targetY;
      }
      if (festive || !ring) return;
      if (ring.hidden) {
        // Re-enter at the pointer: never sweep across text from an old position.
        x = targetX;
        y = targetY;
        scale = targetScale;
        fillScale = targetFill;
        paint();
        ring.hidden = false;
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) hide();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Tab" || event.key === "Escape") hide();
    };
    const contextMenu = (event: MouseEvent) => {
      // App menus and editable controls keep their existing right-click behaviour.
      if (event.defaultPrevented) { hide(); return; }
      if (snowGesture && event.button === 2 && !event.shiftKey
        && event.target instanceof Element && !event.target.closest(`${PROTECTED}, ${CLICKABLE}`)) event.preventDefault();
      snowGesture = false;
    };
    const events = ["pointermove", "pointerover", "pointerdown", "pointerup"] as const;
    for (const event of events) window.addEventListener(event, move, { passive: true, capture: true });
    window.addEventListener("pointerout", leave);
    window.addEventListener("pointercancel", hide);
    window.addEventListener("blur", hide);
    window.addEventListener("dragstart", hide);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("keydown", keyboard);
    if (snowfall) window.addEventListener("contextmenu", contextMenu);
    window.addEventListener("resize", hide);
    document.addEventListener("visibilitychange", hide);
    pointer.addEventListener("change", hide);
    return () => {
      hide();
      for (const event of events) window.removeEventListener(event, move, true);
      window.removeEventListener("pointerout", leave);
      window.removeEventListener("pointercancel", hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("dragstart", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("keydown", keyboard);
      if (snowfall) window.removeEventListener("contextmenu", contextMenu);
      window.removeEventListener("resize", hide);
      document.removeEventListener("visibilitychange", hide);
      pointer.removeEventListener("change", hide);
    };
  }, [festive, snowfall]);

  return <>
    {!festive && <div ref={follower} className={className} hidden aria-hidden="true"><span ref={fill} /></div>}
    {festive && <div ref={trail} className="seasonal-cursor-trail" aria-hidden="true">{Array.from({ length: 6 }, (_, index) => <span key={index} />)}</div>}
    {snowfall && <div ref={snow} className="seasonal-cursor-trail seasonal-cursor-snowfall" aria-hidden="true">{Array.from({ length: 64 }, (_, index) => <span key={index} />)}</div>}
    {snowfall && <div ref={sparkle} className="seasonal-cursor-trail seasonal-click-sparkles" aria-hidden="true">{Array.from({ length: 18 }, (_, index) => <span key={index} />)}</div>}
  </>;
}
