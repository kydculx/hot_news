import type { MetadataRoute } from "next";

import { listArticleSitemapEntries } from "@/lib/articles";
import { readAppData } from "@/lib/data";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries = new Map<string, string | undefined>();
  try {
    const archived = await listArticleSitemapEntries();
    for (const entry of archived) {
      entries.set(entry.id, entry.updatedAt);
    }
  } catch {
    // ignore
  }
  try {
    const data = await readAppData();
    const searchItems = data.searchCombined?.items ?? data.search?.items ?? [];
    for (const item of [...(data.items ?? []), ...searchItems]) {
      if (item.articleId) entries.set(item.articleId, data.updatedAt);
    }
  } catch {
    // ignore
  }

  return [
    {
      url: `${SITE_URL}/`,
      lastModified: new Date(),
      changeFrequency: "hourly",
      priority: 1,
    },
    ...Array.from(entries.entries()).map(([id, updatedAt]) => ({
      url: `${SITE_URL}/news/${id}`,
      lastModified: updatedAt ? new Date(updatedAt) : new Date(),
      changeFrequency: "daily" as const,
      priority: 0.7,
    })),
  ];
}
