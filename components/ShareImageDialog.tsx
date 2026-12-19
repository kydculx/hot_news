"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { saveShareImage } from "@/lib/share-image";

interface ShareImageDialogProps {
  blob: Blob;
  filename: string;
  title: string;
  onClose: () => void;
}

type ClipboardItemWithSupport = typeof ClipboardItem & {
  supports?: (type: string) => boolean;
};

function supportsImageClipboard(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof ClipboardItem === "undefined") return false;
  if (!navigator.clipboard || typeof navigator.clipboard.write !== "function") {
    return false;
  }
  const item = ClipboardItem as ClipboardItemWithSupport;
  if (typeof item.supports === "function") {
    try {
      return item.supports("image/png");
    } catch {
      return false;
    }
  }
  return true;
}

function CopyIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 12 4 4L19 6" />
    </svg>
  );
}

export default function ShareImageDialog({
  blob,
  filename,
  title,
  onClose,
}: ShareImageDialogProps) {
  const canCopy = supportsImageClipboard();
  const fileSizeText = useMemo(() => {
    const kb = Math.max(1, Math.round(blob.size / 1024));
    return `${kb.toLocaleString("ko-KR")}KB PNG`;
  }, [blob]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement | null>(null);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const [imageUrl, setImageUrl] = useState("");
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const target = copyButtonRef.current ?? saveButtonRef.current ?? dialogRef.current;
    target?.focus({ preventScroll: true });
    return () => {
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (!canCopy || copying) return;
    setCopyError("");
    setCopying(true);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2200);
    } catch {
      setCopyError("이미지를 복사하지 못했어요. 이미지 저장을 이용해 주세요.");
    } finally {
      setCopying(false);
    }
  };

  const handleSave = () => {
    saveShareImage(blob, filename);
    setSaved(true);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      setSaved(false);
    }, 2000);
  };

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
        aria-labelledby="share-image-dialog-title"
        tabIndex={-1}
        className="flex max-h-[92dvh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-[#2a3648] bg-[#0d131d] shadow-[0_30px_90px_rgba(0,0,0,0.65)] outline-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#1a2433] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div
              id="share-image-dialog-title"
              className="text-[15px] font-extrabold tracking-[-0.2px] text-[#f8fafc]"
            >
              이미지 공유
            </div>
            <div className="mt-0.5 truncate text-[11.5px] font-semibold text-[#8b99ab]">
              {title} · {fileSizeText}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="공유 창 닫기"
            title="닫기 (Esc)"
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/35 text-[20px] leading-none text-[#e2e8f0] transition-colors duration-150 hover:border-white/30 hover:bg-black/60 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
          >
            ×
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-[#080d15] p-3 [scrollbar-color:#334155_transparent] [scrollbar-width:thin] sm:p-4">
          <div className="overflow-hidden rounded-lg border border-[#1e2938] bg-[#0b111b]">
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={`${title} 공유 이미지`}
                draggable={false}
                className="block h-auto w-full"
              />
            ) : (
              <div className="h-48 animate-pulse bg-[#111a26]" />
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-[#1a2433] px-4 py-3 sm:px-5">
          <p className="m-0 text-[11.5px] leading-[1.5] text-[#94a3b8] [word-break:keep-all]">
            {canCopy
              ? "이미지를 복사해 카카오톡·슬랙·메신저에 붙여넣거나, PNG 파일로 저장하세요."
              : "이 브라우저에서는 이미지 복사를 지원하지 않아요. PNG 파일로 저장해 공유해 보세요."}
          </p>
          {copyError ? (
            <p
              role="alert"
              className="mt-1.5 text-[11.5px] font-semibold text-[#fda4af]"
            >
              {copyError}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {canCopy ? (
              <button
                ref={copyButtonRef}
                type="button"
                onClick={handleCopy}
                disabled={copying}
                className={`inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-4 text-[13px] font-extrabold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] disabled:cursor-default disabled:opacity-70 ${
                  copied
                    ? "bg-[#34d399] text-[#04150f] hover:bg-[#6ee7b7]"
                    : "bg-[#7dd3fc] text-[#08111b] hover:bg-[#bae6fd]"
                }`}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copying ? "복사 중..." : copied ? "복사됨" : "이미지 복사"}
              </button>
            ) : null}
            <button
              ref={saveButtonRef}
              type="button"
              onClick={handleSave}
              className={`inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-4 text-[13px] font-extrabold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] ${
                canCopy
                  ? "border border-[#31435b] bg-[#131c29] text-[#e2e8f0] hover:border-[#475569] hover:bg-[#1a2637] hover:text-white"
                  : "bg-[#7dd3fc] text-[#08111b] hover:bg-[#bae6fd]"
              }`}
            >
              {saved ? <CheckIcon /> : <DownloadIcon />}
              {saved ? "저장됨" : "이미지 저장"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
