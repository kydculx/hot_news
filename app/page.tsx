import Dashboard from "@/components/Dashboard";
import { readHomeListData } from "@/lib/data";
import {
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
} from "@/lib/site";
import type { AppData } from "@/lib/types";

export const revalidate = 120;

export default async function Page() {
  let data: AppData | null = null;
  try {
    data = await readHomeListData(120);
  } catch {
    data = null;
  }

  const newsItems = data?.items ?? [];
  const websiteId = `${SITE_URL}/#website`;
  const webpageId = `${SITE_URL}/#webpage`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": websiteId,
        url: `${SITE_URL}/`,
        name: SITE_NAME,
        alternateName: SITE_TITLE,
        description: SITE_DESCRIPTION,
        inLanguage: "ko-KR",
      },
      {
        "@type": "WebPage",
        "@id": webpageId,
        url: `${SITE_URL}/`,
        name: SITE_TITLE,
        description: SITE_DESCRIPTION,
        isPartOf: { "@id": websiteId },
        inLanguage: "ko-KR",
        primaryImageOfPage: {
          "@type": "ImageObject",
          url: `${SITE_URL}/opengraph-image.png`,
        },
      },
      ...(newsItems.length
        ? [
            {
              "@type": "ItemList",
              "@id": `${SITE_URL}/#news`,
              name: "쉬운뉴스 실시간 주요뉴스",
              numberOfItems: newsItems.length,
              itemListOrder: "https://schema.org/ItemListOrderAscending",
              itemListElement: newsItems.slice(0, 30).map((item, index) => ({
                "@type": "ListItem",
                position: index + 1,
                name: item.title || item.keyword,
                ...(item.url ? { url: item.url } : {}),
              })),
            },
          ]
        : []),
    ],
  };
  const jsonLdText = JSON.stringify(jsonLd).replace(/</g, "\\u003c");

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdText }}
      />
      <Dashboard initialData={data} />
    </>
  );
}
