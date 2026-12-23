"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { getGlossaryEntry } from "@/lib/glossary";

interface GlossarySheetProps {
  term: string | null;
  onClose: () => void;
}

export default function GlossarySheet({ term, onClose }: GlossarySheetProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const entry = term ? getGlossaryEntry(term) : null;

  useEffect(() => {
    if (!entry) return;
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      previous?.focus?.({ preventScroll: true });
    };
  }, [entry, onClose]);

  if (!entry || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="glossary-backdrop fixed inset-0 z-[70] flex items-end justify-center bg-[#04070d]/55 p-3 sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="glossary-sheet-title"
        className="glossary-sheet w-full max-w-[460px] overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d] shadow-[0_24px_70px_rgba(0,0,0,0.6)]"
      >
        <div className="glossary-sheet-handle" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-4">
          <div className="min-w-0">
            <div className="text-[10.5px] font-extrabold uppercase tracking-[0.8px] text-[#7dd3fc]">
              용어 풀이
            </div>
            <h3
              id="glossary-sheet-title"
              className="m-0 mt-1 text-[19px] font-extrabold tracking-[-0.3px] text-[#f8fafc]"
            >
              {entry.term}
            </h3>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="용어 풀이 닫기"
            title="닫기 (Esc)"
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/35 text-[20px] leading-none text-[#e2e8f0] transition-colors hover:border-white/30 hover:bg-black/60 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
          >
            ×
          </button>
        </div>
        <p className="m-0 px-5 pb-5 text-[14px] font-medium leading-[1.7] text-[#cbd5e1] [word-break:keep-all]">
          {entry.description}
        </p>
      </div>
    </div>,
    document.body
  );
}
