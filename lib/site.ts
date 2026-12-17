export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://easynews-kr.vercel.app"
)
  .trim()
  .replace(/\/+$/, "");

export const SITE_NAME = "쉬운 뉴스";
export const SITE_TITLE = "쉬운 뉴스";
export const SITE_DESCRIPTION =
  "쉬운 뉴스는 대한민국 실시간 핫뉴스와 실시간 검색어를 한눈에 보는 히트맵 대시보드입니다. 지금 가장 뜨거운 뉴스 키워드와 검색 순위를 실시간으로 확인하세요.";
