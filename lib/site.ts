export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://easynews-kr.vercel.app"
)
  .trim()
  .replace(/\/+$/, "");

export const SITE_NAME = "이지뉴스 KR";
export const SITE_TITLE = "대한민국 실시간 핫뉴스 · 실시간 검색";
export const SITE_DESCRIPTION =
  "대한민국 실시간 핫뉴스와 실시간 검색어를 한눈에 보는 히트맵 대시보드. 지금 가장 뜨거운 뉴스 키워드와 검색 순위를 실시간으로 확인하세요.";
