import { NextResponse } from "next/server";

import { getTabItems, isTabId } from "@/lib/categories";
import { readHomeListData } from "@/lib/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_HEADER =
  "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const fresh = params.get("fresh") === "1";
  const tabParam = params.get("tab");
  try {
    if (tabParam !== null) {
      if (!isTabId(tabParam)) {
        return NextResponse.json(
          { ok: false, error: "알 수 없는 카테고리입니다." },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
      const data = await readHomeListData(fresh ? 0 : 60, { fresh });
      return NextResponse.json(
        {
          ok: true,
          tab: tabParam,
          items: getTabItems(data, tabParam),
          updatedAt: data.serverUpdatedAt ?? data.updatedAt,
        },
        {
          headers: {
            "Cache-Control": fresh
              ? "no-store"
              : "public, max-age=0, s-maxage=30, stale-while-revalidate=60",
          },
        }
      );
    }
    const data = await readHomeListData(fresh ? 0 : 60, { fresh });
    return NextResponse.json(data, {
      headers: { "Cache-Control": fresh ? "no-store" : CACHE_HEADER },
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "데이터를 읽지 못했습니다.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
