import type { Metadata } from "next";
import { notFound } from "next/navigation";

import ArticleArchiveView from "@/components/ArticleArchiveView";
import { readArticle } from "@/lib/articles";
import { SITE_NAME } from "@/lib/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const article = await readArticle(id);
  if (!article) return { title: "기사를 찾을 수 없습니다" };
  const item = article.data;
  const title = item.aiTitle?.trim() || item.title || item.keyword;
  const description =
    item.aiSummary?.trim().slice(0, 160) ||
    item.summary?.trim().slice(0, 160) ||
    `${SITE_NAME}에 저장된 기사 스냅샷입니다.`;
  return {
    title,
    description,
    alternates: { canonical: `/article/${id}` },
    openGraph: {
      title,
      description,
      url: `/article/${id}`,
      siteName: SITE_NAME,
      type: "article",
      images: item.image ? [{ url: item.image }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: item.image ? [item.image] : undefined,
    },
  };
}

export default async function ArticlePage({ params }: PageProps) {
  const { id } = await params;
  const article = await readArticle(id);
  if (!article) notFound();
  return <ArticleArchiveView item={article.data} mode={article.mode} />;
}
