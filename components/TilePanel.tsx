"use client";

import type { MouseEvent } from "react";
import { useRef } from "react";

import { articleLinkItems } from "@/lib/display";
import type { Item } from "@/lib/types";

interface TilePanelProps {
  item: Item;
  onDeselect: () => void;
}

export default function TilePanel({ item, onDeselect }: TilePanelProps) {
  const down = useRef<{ x: number; y: number } | null>(null);
  const links = articleLinkItems(item);
  const related = (item.related ?? [])
    .filter((relatedItem) => relatedItem.title || relatedItem.url)
    .slice(0, 6);
  const title = item.title || item.keyword;
  const body = item.content || item.summary;

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    down.current = { x: event.clientX, y: event.clientY };
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const target = event.target as HTMLElement;
    if (target.closest("a")) return;

    const start = down.current;
    if (
      start &&
      Math.abs(event.clientX - start.x) + Math.abs(event.clientY - start.y) > 5
    ) {
      return;
    }

    const box = event.currentTarget;
    const rect = box.getBoundingClientRect();
    if (event.clientX > rect.left + box.clientWidth) return;
    if (window.getSelection()?.toString()) return;

    onDeselect();
  };

  return (
    <div
      className="tile-content"
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="mb-1 text-[11.5px] font-extrabold leading-[1.42] text-[#f8fafc] [word-break:keep-all]">
        {title}
      </div>
      {body ? (
        <div className="mb-[5px] text-[10.5px] leading-[1.42] text-[#cbd5e1] [word-break:keep-all]">
          {body}
        </div>
      ) : null}
      {related.length ? (
        <div className="mb-[5px] flex flex-col gap-0.5 text-[10px] leading-[1.42] text-[#94a3b8]">
          {related.map((relatedItem, index) => (
            <span
              key={`${relatedItem.url ?? relatedItem.title ?? "rel"}-${index}`}
              className="truncate"
            >
              {relatedItem.title || relatedItem.url}
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-[3px] flex flex-wrap gap-2 text-[10px]">
        {links.map((link) => (
          <a
            key={link.href}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-[#7dd3fc] no-underline hover:underline"
          >
            {link.label}
          </a>
        ))}
      </div>
    </div>
  );
}
