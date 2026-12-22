import { listArticleSitemapEntries } from "@/lib/articles";
import { readHomeListData } from "@/lib/data";
import { SITE_URL } from "@/lib/site";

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

export async function GET() {
  const entries = new Map<string, string | undefined>();
  try {
    const archived = await listArticleSitemapEntries();
    for (const entry of archived) entries.set(entry.id, entry.updatedAt);
  } catch {
    // ignore
  }
  try {
    const data = await readHomeListData(1800);
    const searchItems = data.searchCombined?.items ?? data.search?.items ?? [];
    for (const item of [...(data.items ?? []), ...searchItems]) {
      if (item.articleId) entries.set(item.articleId, data.updatedAt);
    }
  } catch {
    // ignore
  }

  const urls = [
    `  <url>
    <loc>${escapeXml(`${SITE_URL}/`)}</loc>
    <lastmod>${escapeXml(new Date().toISOString())}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>1</priority>
  </url>`,
    ...Array.from(entries.entries()).map(([id, updatedAt]) => {
      const lastmod = updatedAt
        ? new Date(updatedAt).toISOString()
        : new Date().toISOString();
      return `  <url>
    <loc>${escapeXml(`${SITE_URL}/news/${id}`)}</loc>
    <lastmod>${escapeXml(lastmod)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.7</priority>
  </url>`;
    }),
  ].join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control":
        "public, s-maxage=1800, stale-while-revalidate=3600",
    },
  });
}
