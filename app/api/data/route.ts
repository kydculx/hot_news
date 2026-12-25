import { NextResponse } from "next/server";

import { readHomeListData } from "@/lib/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_HEADER =
  "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

export async function GET() {
  try {
    const data = await readHomeListData();
    return NextResponse.json(data, {
      headers: { "Cache-Control": CACHE_HEADER },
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
