"use client";

import { toast } from "sonner";

/** Scrolls an element into the middle of the screen and outlines it in gold for a moment, so the eye lands on it. */
export function jumpTo(elementId: string) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add("ring-2", "ring-gold", "ring-offset-2", "ring-offset-[#101a33]");
  window.setTimeout(() => el.classList.remove("ring-2", "ring-gold", "ring-offset-2", "ring-offset-[#101a33]"), 2200);
}

/**
 * A "done" pop-up that takes the editor to the thing it is about: clicking anywhere on its text (or the button) jumps
 * to `elementId`, usually that card's re-roll button, so a finished reprompt is one click away from a new take.
 */
export function jumpToast(title: string, opts: { elementId: string; where: string; description?: string; duration?: number }) {
  const id = toast.success(
    <button
      type="button"
      className="block w-full cursor-pointer text-left"
      onClick={() => {
        jumpTo(opts.elementId);
        toast.dismiss(id);
      }}
    >
      {title} <span className="font-normal opacity-70">· click to go to {opts.where}</span>
    </button>,
    {
      description: opts.description,
      duration: opts.duration ?? 12000,
      action: { label: "Go there", onClick: () => jumpTo(opts.elementId) },
    },
  );
  return id;
}
