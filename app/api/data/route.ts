import { NextResponse } from "next/server";

import { readHomeListData } from "@/lib/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_HEADER =
  "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

export async function GET(request: Request) {
  const fresh = new URL(request.url).searchParams.get("fresh") === "1";
  try {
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
