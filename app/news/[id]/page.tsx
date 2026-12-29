import type { Metadata } from "next";
import { notFound } from "next/navigation";

import ArticleArchiveView from "@/components/ArticleArchiveView";
import { readArticle } from "@/lib/articles";
import { SITE_NAME, SITE_URL } from "@/lib/site";

export const runtime = "nodejs";
export const revalidate = 300;
export const dynamicParams = true;

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const article = await readArticle(id, { fresh: false });
  if (!article) return { title: "기사를 찾을 수 없습니다" };
  const item = article.data;
  const title = item.aiTitle?.trim() || item.title || item.keyword;
  const description =
    item.aiSummary?.trim().slice(0, 160) ||
    item.summary?.trim().slice(0, 160) ||
    `${SITE_NAME}에 저장된 기사입니다.`;
  return {
    title,
    description,
    alternates: { canonical: `/news/${id}` },
    openGraph: {
      title,
      description,
      url: `/news/${id}`,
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

export default async function NewsArticlePage({ params }: PageProps) {
  const { id } = await params;
  const article = await readArticle(id, { fresh: false });
  if (!article) notFound();
  const item = article.data;
  const title = item.aiTitle?.trim() || item.title || item.keyword;
  const description =
    item.aiSummary?.trim().slice(0, 200) ||
    item.summary?.trim().slice(0, 200) ||
    item.content?.trim().slice(0, 200) ||
    "";
  const published = article.first_seen_at || article.updated_at || undefined;
  const modified = article.updated_at || published;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: title,
    description,
    image: item.image ? [item.image] : undefined,
    datePublished: published,
    dateModified: modified,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": `${SITE_URL}/news/${id}`,
    },
    author: {
      "@type": "Organization",
      name: SITE_NAME,
    },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: SITE_URL,
    },
    keywords: [item.keyword, ...(item.sources || [])].filter(Boolean).join(", "),
    articleSection: item.categoryLabel || undefined,
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <ArticleArchiveView item={item} mode={article.mode} />
    </>
  );
}
