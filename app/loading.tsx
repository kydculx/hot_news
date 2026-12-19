import TileLoadingGrid from "@/components/TileLoadingGrid";
import { SITE_NAME } from "@/lib/site";

export default function Loading() {
  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header className="shrink-0 bg-[#0b0f16] px-5 pb-3 pt-3 max-[860px]:px-3 max-[860px]:pb-2.5 max-[860px]:pt-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 max-[860px]:gap-2">
            <img
              src="/logo-mark.svg"
              alt=""
              width={30}
              height={30}
              draggable={false}
              className="h-[30px] w-[30px] shrink-0 max-[860px]:h-[25px] max-[860px]:w-[25px]"
            />
            <h1 className="m-0 min-w-0 whitespace-nowrap text-[clamp(20px,2vw,25px)] font-bold leading-[1.15] tracking-[-0.55px] text-[#f5f3ef] max-[860px]:text-[17px] max-[400px]:text-[16px]">
              {SITE_NAME}
            </h1>
            <span
              aria-hidden="true"
              className="h-[19px] w-[52px] shrink-0 rounded-full border border-[#1c2838] bg-[#0f1520] max-[860px]:h-[16px] max-[860px]:w-[45px]"
            />
          </div>
          <div
            aria-hidden="true"
            className="h-[34px] w-[150px] shrink-0 rounded-full border border-[#263244] bg-[#0f1520] max-[860px]:h-[28px] max-[860px]:w-[124px]"
          />
        </div>
      </header>
      <main className="relative min-h-0 flex-1">
        <TileLoadingGrid />
      </main>
      <div className="breaking-bar shrink-0" aria-hidden="true">
        <div className="breaking-label">속보</div>
        <div className="breaking-viewport" />
      </div>
    </div>
  );
}
