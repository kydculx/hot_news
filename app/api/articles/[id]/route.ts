import { NextResponse } from "next/server";

import { readArticle } from "@/lib/articles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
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
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    }
  );
}
