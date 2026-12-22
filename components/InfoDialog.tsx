"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

interface InfoDialogProps {
  onClose: () => void;
}

const LEGEND = [
  { color: "#10b981", label: "상승", desc: "이전보다 순위가 오른 이슈" },
  { color: "#f43f5e", label: "하락", desc: "이전보다 순위가 내려간 이슈" },
  { color: "#94a3b8", label: "신규", desc: "새로 진입한 이슈" },
  { color: "#334155", label: "보합", desc: "순위 변동이 없는 이슈" },
];

export default function InfoDialog({ onClose }: InfoDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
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
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#04070d]/80 p-3 backdrop-blur-[3px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="info-dialog-title"
        tabIndex={-1}
        className="flex max-h-[92dvh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d] shadow-[0_30px_90px_rgba(0,0,0,0.65)] outline-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#1a2433] px-4 py-3 sm:px-5">
          <div
            id="info-dialog-title"
            className="text-[15px] font-extrabold tracking-[-0.2px] text-[#f8fafc]"
          >
            쉬운뉴스 안내
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="안내 창 닫기"
            title="닫기 (Esc)"
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/35 text-[20px] leading-none text-[#e2e8f0] transition-colors duration-150 hover:border-white/30 hover:bg-black/60 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
          >
            ×
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-[13px] leading-[1.65] text-[#cbd5e1] sm:px-5">
          <section>
            <h3 className="m-0 mb-2 text-[11px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
              타일 색상
            </h3>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {LEGEND.map((entry) => (
                <li key={entry.label} className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className="mt-[3px] h-3.5 w-3.5 shrink-0 rounded-[4px]"
                    style={{ background: entry.color }}
                  />
                  <span>
                    <strong className="font-extrabold text-[#f1f5f9]">
                      {entry.label}
                    </strong>
                    <span className="text-[#94a3b8]"> · {entry.desc}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="mt-5">
            <h3 className="m-0 mb-2 text-[11px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
              데이터 출처
            </h3>
            <p className="m-0 [word-break:keep-all]">
              핫뉴스는 Zum 실시간 이슈와 네이버 뉴스 많이 본 뉴스를 바탕으로
              네이버·네이트·구글뉴스·MSN·다음과 교차검증한 토픽입니다. 검색순위는
              다음·네이트·구글·네이버 뉴스 신호를 합산한 통합 랭킹입니다.
            </p>
          </section>

          <section className="mt-5">
            <h3 className="m-0 mb-2 text-[11px] font-extrabold uppercase tracking-[1px] text-[#64748b]">
              갱신
            </h3>
            <p className="m-0 [word-break:keep-all]">
              화면은 주기적으로 최신 데이터를 확인하며, 변경된 타일만 접힘
              애니메이션으로 갱신됩니다. 타일 위치는 고정 슬롯을 유지해 화면이
              크게 흔들리지 않도록 합니다.
            </p>
          </section>

          <section className="mt-5 rounded-lg border border-[#263244] bg-[#0f1520] p-3">
            <p className="m-0 text-[12px] leading-[1.6] text-[#94a3b8] [word-break:keep-all]">
              네이버 공식 실시간 검색어(급상승 검색어)는 2021년 2월 25일
              종료되어 공식 실시간 순위 API가 없습니다. 네이버 항목은 네이버 뉴스
              검색 기반 이슈 목록을 참고한 것으로, 실제 네이버 검색 순위와 다를
              수 있습니다.
            </p>
          </section>
        </div>
      </div>
    </div>,
    document.body
  );
}
