import { NextResponse } from "next/server";

import { saveArticle } from "@/lib/articles";
import type { Item, Mode } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      mode?: unknown;
      item?: unknown;
    };
    const mode: Mode = body.mode === "search" ? "search" : "news";
    const item = body.item as Item | undefined;
    if (!item || typeof item !== "object" || !String(item.keyword || "").trim()) {
      return NextResponse.json(
        { ok: false, error: "기사 정보가 올바르지 않습니다." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const id = await saveArticle(mode, item);
    return NextResponse.json(
      { ok: true, id, url: `/article/${id}` },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error:
          error instanceof Error ? error.message : "기사 저장에 실패했습니다.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
