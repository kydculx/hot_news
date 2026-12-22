import { listArchivedFeedEntries } from "@/lib/articles";
import { readAppData } from "@/lib/data";
import { SITE_NAME, SITE_URL, SITE_DESCRIPTION } from "@/lib/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
    const archived = await listArchivedFeedEntries(200);
    for (const entry of archived) {
      entries.set(entry.id, {
        id: entry.id,
        title: entry.title,
        description: entry.description,
        image: entry.image,
        publishedAt: entry.updatedAt,
      });
    }
  } catch {
    // ignore
  }

  try {
    const data = await readAppData();
    const searchItems = data.searchCombined?.items ?? data.search?.items ?? [];
    for (const item of [...(data.items ?? []), ...searchItems]) {
      if (!item.articleId || entries.has(item.articleId)) continue;
      entries.set(item.articleId, {
        id: item.articleId,
        title:
          item.aiTitle?.trim() || item.title?.trim() || item.keyword || SITE_NAME,
        description:
          item.aiSummary?.trim().slice(0, 300) ||
          item.summary?.trim().slice(0, 300) ||
          item.content?.trim().slice(0, 300) ||
          "",
        image: item.image,
        publishedAt: data.updatedAt,
      });
    }
  } catch {
    // ignore
  }

  const items = Array.from(entries.values()).slice(0, 100);
  const latest = items[0]?.publishedAt || new Date().toISOString();
  const itemXml = items
    .map((entry) => {
      const link = `${SITE_URL}/news/${entry.id}`;
      return `    <item>
      <title>${escapeXml(entry.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(toRfc822(entry.publishedAt))}</pubDate>
      <description>${escapeXml(entry.description)}</description>${
        entry.image
          ? `\n      <enclosure url="${escapeXml(entry.image)}" type="image/jpeg" length="0" />`
          : ""
      }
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
      "Cache-Control": "public, max-age=300, s-maxage=300",
    },
  });
}
