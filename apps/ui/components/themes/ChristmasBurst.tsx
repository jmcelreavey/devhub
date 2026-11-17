"use client";

import { useEffect, useRef } from "react";
import { GRAPHITE_CELEBRATE_EVENT } from "@/lib/graphite-theme";

const PIECES = 36;

/** Baubles, stars and ribbon scraps thrown up from the celebration toast. Runs once per celebration. */
export function ChristmasBurst() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const pieces = Array.from(container.children);
    const burst = (event: Event) => {
      if (!(event instanceof CustomEvent) || !["task", "merge"].includes(event.detail) || document.hidden) return;
      // The toast sits bottom-centre; throw from just above it.
      const originX = window.innerWidth / 2;
      const originY = window.innerHeight - 110;
      pieces.forEach((piece, index) => {
        // A bounded pool: back-to-back celebrations restart pieces, never add DOM.
        for (const animation of piece.getAnimations()) animation.cancel();
        const angle = (-90 + (Math.random() - .5) * 120) * Math.PI / 180;
        const speed = 160 + Math.random() * 220;
        const peakX = originX + Math.cos(angle) * speed;
        const peakY = originY + Math.sin(angle) * speed;
        const endX = peakX + Math.cos(angle) * speed * .35;
        const endY = Math.min(window.innerHeight + 20, peakY + 180 + Math.random() * 160);
        const spin = (Math.random() - .5) * 720;
        piece.animate([
          { transform: `translate(${originX}px, ${originY}px) rotate(0deg) scale(.4)`, opacity: 1, easing: "cubic-bezier(.15,.75,.35,1)" },
          { transform: `translate(${peakX}px, ${peakY}px) rotate(${spin * .5}deg) scale(1)`, opacity: 1, offset: .4, easing: "cubic-bezier(.55,0,.85,.45)" },
          { transform: `translate(${endX}px, ${endY}px) rotate(${spin}deg) scale(.85)`, opacity: 0 },
        ], { duration: 1300 + Math.random() * 700, delay: (index % 6) * 18 });
      });
    };
    window.addEventListener(GRAPHITE_CELEBRATE_EVENT, burst);
    return () => {
      window.removeEventListener(GRAPHITE_CELEBRATE_EVENT, burst);
      for (const piece of pieces) for (const animation of piece.getAnimations()) animation.cancel();
    };
  }, []);

  return <div ref={root} className="xmas-burst" aria-hidden="true">{Array.from({ length: PIECES }, (_, index) => <i key={index} />)}</div>;
}
