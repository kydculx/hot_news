import { NextResponse } from "next/server";

import { searchInventoryItems } from "@/lib/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get("q") || "").trim();
  if (!query) {
    return NextResponse.json(
      { ok: true, query: "", items: [], total: 0 },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const result = await searchInventoryItems(query);
    return NextResponse.json(
      {
        ok: true,
        query,
        items: result.items,
        total: result.total,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error(
      "[api/search] search failed:",
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      {
        ok: false,
        error: "검색 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
