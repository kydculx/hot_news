import { NextResponse } from "next/server";

import { readArticle } from "@/lib/articles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const article = await readArticle(id);
    if (!article) {
      return NextResponse.json(
        { ok: false, error: "기사를 찾을 수 없습니다." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    const data = { ...article.data, articleId: article.id };
    return NextResponse.json(
      { ok: true, article: { ...article, data } },
      {
        headers: {
          "Cache-Control":
            "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
        },
      }
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "기사를 불러오지 못했습니다.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
