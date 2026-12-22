import { listArchivedFeedEntries } from "@/lib/articles";
import { readAppData } from "@/lib/data";
import { SITE_NAME, SITE_URL, SITE_DESCRIPTION } from "@/lib/site";

export const runtime = "nodejs";
export const revalidate = 1800;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function plainSummary(value: unknown, maxLength = 140): string {
  const text = String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, maxLength);
}

function toRfc822(value?: string): string {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().toUTCString();
  return date.toUTCString();
}

export async function GET() {
  const entries = new Map<
    string,
    {
      id: string;
      title: string;
      description: string;
      image?: string;
      publishedAt?: string;
    }
  >();

  try {
    const archived = await listArchivedFeedEntries(60);
    for (const entry of archived) {
      entries.set(entry.id, {
        id: entry.id,
        title: entry.title,
        description: plainSummary(entry.description, 140),
        image: entry.image,
        publishedAt: entry.updatedAt,
      });
    }
  } catch {
    // ignore
  }

  try {
    const data = await readAppData(1800);
    const searchItems = data.searchCombined?.items ?? data.search?.items ?? [];
    for (const item of [...(data.items ?? []), ...searchItems]) {
      if (!item.articleId || entries.has(item.articleId)) continue;
      entries.set(item.articleId, {
        id: item.articleId,
        title:
          item.aiTitle?.trim() || item.title?.trim() || item.keyword || SITE_NAME,
        description: plainSummary(
          item.aiSummary || item.summary || item.content || "",
          140
        ),
        image: item.image,
        publishedAt: data.updatedAt,
      });
    }
  } catch {
    // ignore
  }

  const items = Array.from(entries.values()).slice(0, 40);
  const latest = items[0]?.publishedAt || new Date().toISOString();
  const itemXml = items
    .map((entry) => {
      const link = `${SITE_URL}/news/${entry.id}`;
      return `    <item>
      <title>${escapeXml(entry.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(toRfc822(entry.publishedAt))}</pubDate>
      <description>${escapeXml(entry.description)}</description>
    </item>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(SITE_NAME)}</title>
    <link>${escapeXml(SITE_URL)}</link>
    <description>${escapeXml(SITE_DESCRIPTION)}</description>
    <language>ko</language>
    <lastBuildDate>${escapeXml(toRfc822(latest))}</lastBuildDate>
    <atom:link href="${escapeXml(SITE_URL)}/rss.xml" rel="self" type="application/rss+xml" />
${itemXml}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control":
        "public, s-maxage=1800, stale-while-revalidate=3600",
    },
  });
}
