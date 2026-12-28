# hot_news — 쉬운뉴스 (실시간 주요뉴스 · 검색순위 · 카테고리)

대한민국 실시간 이슈를 카테고리별로 모아 보여주는 대시보드.

- **카테고리 탭**: 주요뉴스 · 키워드 · 정치 · 국제 · IT·과학 · 연예·스포츠 · 경제 · 사회 · 기타
- **카테고리 수집**: 정치·국제·IT·과학·연예·스포츠·경제·사회·기타별로 정해진 갯수만큼 토픽을 수집
- **주요뉴스**: 카테고리별로 수집된 항목 중 교차검증 점수 순으로 선별한 주요뉴스
- **검색순위(키워드)**: 시그널 실시간 검색어 · 구글 트렌드 급상승 검색어 등 실제 검색 키워드가 있는 항목만 모아 보여주는 실시간 검색 랭킹 (별도 갯수 설정)
- **테마**: 다크 테마 고정
- **언어/시간대**: 한국어, Asia/Seoul 기준
- **기사 주소**: 모든 기사는 `/news/{기사번호}` 자체 주소를 가지며, 공유·sitemap·RSS 모두 이 주소를 사용

> 네이버 공식 실시간 검색어(급상승 검색어)는 2021년 2월 25일 종료되어 공식 실시간 순위 API가 없다.
> 네이버 항목은 네이버 뉴스 검색 기반 이슈 목록을 참고하므로 실제 네이버 검색 순위와 다를 수 있다.

## 홈 화면

### 데이터·카테고리 탭
- `/api/data`를 60초마다 확인하고 탭 활성화·포커스 시 즉시 갱신(최소 15초 간격)
- 헤더 오른쪽 업데이트 pill에 새로고침 아이콘을 표시하고, 누르면 CDN·브라우저·Next 데이터 캐시를 건너뛰어 Supabase에서 최신 목록을 다시 읽음 (완료 시 잠시 체크 아이콘·파란 테두리 표시)
  - pill의 상대 시각은 클라이언트 확인 시각이 아니라 서버가 공유하는 업데이트 시각(`inventory_state.synced_at`) 기준이라 모든 사용자에게 동일하게 표시됨
  - 서버 시각이 없는 로컬 `keywords.json` 폴백에서만 데이터의 `updatedAt`을 사용하고, hover 시 데이터 기준 시각을 함께 표시
- 헤더 아래·타일 위에 가로 스크롤 카테고리 탭을 표시
  - 탭: `주요뉴스`, `키워드`, `정치`, `국제`, `IT·과학`, `연예·스포츠`, `경제`, `사회`, `기타`
  - 기본 탭은 `주요뉴스`이며, `주요뉴스`는 카테고리 수집 항목 중 주요뉴스로 선별된 항목만 표시
  - `키워드`는 실제 실시간 검색/트렌드 키워드가 있는 항목만 표시 (뉴스 제목만으로 만든 클러스터 제외)
  - 콘텐츠 카테고리 탭은 카테고리별로 수집된 항목만 표시
  - 운영툴에서 카테고리 수집 갯수를 0으로 설정하면 해당 카테고리 탭을 숨기고 스와이프 이동에서도 건너뜀 (현재 탭이 숨겨지면 기본 `주요뉴스` 탭으로 이동)
  - 활성 탭은 파란 알약으로 강조하고 탭 선택 시 URL `?tab=`에 반영
  - 모바일에서는 이전·현재·다음 탭 3페이지를 가로 트랙으로 두고, 타일 영역을 좌우로 스와이프하면 손가락을 따라 페이지가 움직인 뒤 이어서 안착 (첫/마지막 탭에서는 저항만 적용)
  - 세로 드래그는 타일 화면의 네이티브 세로 스크롤로 동작
  - 각 카테고리의 맨 위에서 아래로 당기면 현재 카테고리 탭만 새로고침 (헤더 업데이트와 동일한 최신 조회 후 현재 탭 타일만 갱신)
  - 인접 탭을 누르면 같은 방향으로 이어서 슬라이드하고, 멀리 떨어진 탭을 누르면 중간 탭을 거치지 않고 새 탭이 부드럽게 페이드·슬라이드로 표시
  - 활성 탭의 파란 알약은 버튼 사이를 부드럽게 이동하고, 선택 탭이 화면 밖이면 탭 바만 부드럽게 가로 스크롤
- 기사 선택은 URL에 반영되며 뒤로가기로 상세 닫기 가능
- 페이지는 단일 타일 맵으로 동작하며, 탭마다 별도 페이지를 미리 렌더링하지 않음

### 타일 표시
- Google **Noto Sans KR**(가변 폰트)을 `next/font`로 셀프 호스팅해 사용하고, 페이지 턴 스냅샷에도 실제 쓰인 글자의 폰트 조각을 심어 동일하게 렌더링
- 모바일(860px 미만)에서는 가로 2열 배치, 타일 비율 3:4, 세로 스크롤 가능한 그리드로 표시
  - 타일을 세로로 스와이프하면 타일 화면이 스크롤되고, 가로 스와이프는 탭 이동으로 동작
  - 드래그 중 타일 맵이 손가락을 따라 이동하고, 전환 시 새 탭이 슬라이드로 나타남
  - 세로 스크롤 후 탭을 바꾸면 새 탭은 맨 위에서 시작
- 데스크톱(860px 이상)에서도 3:4 비율을 유지하고 타일 폭을 최대 200px로 제한
- 타일은 둥근 모서리(모바일 12px·데스크톱 16px)의 사진 카드로 표시
  - 사진 전체 배경 + 하단 어두운 그라데이션
  - 제목은 카드 좌하단 정렬, 핵심 단어는 노란색(`#f6c453`) 텍스트로 강조
  - 페이지 턴·스냅샷·로딩 스켈레톤에도 동일한 둥근 모서리와 스타일 적용
- NEW·상승·하락 뱃지는 넣지 않고 타일 배경색으로 상태 표시
  - 상승: 에메랄드, 하락: 로즈, 신규·보합: 무채색
- 랜덤 타일 shimmer(유리 광택) 효과가 일정 간격으로 발생
- 데스크톱 호버 시 마우스 이동을 따라가는 빛 반사 효과는 사용하지 않음 (타일 확대·밝기 효과만 적용)
- 모바일 터치 시 누른 타일 하나에만 원형 글로우 효과 적용
- 타일 크기에 맞춰 텍스트 크기를 자동 계산하고, 너무 작은 타일은 라벨을 숨김
- 데스크톱(1000px 이상)에서는 제목이 과하게 커 보이지 않도록 타일 글자 크기를 20% 줄여 표시(`--tile-font-scale`, 스냅샷에도 동일 적용)
- 모바일(860px 이하)에서는 2열 3:4 타일에 맞춰 제목을 30% 줄여 표시(`--tile-font-scale: 0.7`)
- 이슈 제목에서 핵심 단어 1~2개를 자동 선별해 더 크고 굵게 강조
  - 조사·서술어·직함·숫자 단위·불용어 제외
  - 키워드 타일은 별도의 짧은 검색어 라벨 사용
- 각 타일은 `/news/{기사번호}`를 가리키는 실제 링크
  - 일반 클릭: 상세 모달 열림
  - 새 탭/수정 키 클릭: `/news/{기사번호}` 기사 페이지 열림

### 갱신·접힘 애니메이션
- 변경·추가·삭제된 타일만 3D 페이지 턴 애니메이션으로 갱신
  - 타일 크기에 맞춰 책장 모서리가 말리며 대각선 곡면으로 넘어감
  - WebGL 페이지 컬 셰이더로 곡면·접힌 면의 그림자·뒷면(종이 질감)을 함께 표현
  - 컬 전환은 고전 WebVFX/HP page curl 셰이더를 기반으로 구현
  - 접힘 좌표를 타일 크기에 맞추고, 마지막 구간은 동일 화면끼리 합침
  - 여러 타일이 바뀌면 소그룹으로 묶어 순차 처리
- `prefers-reduced-motion`에서는 접힘·터치 글로우·shimmer 애니메이션을 최소화
- 갱신 실패 시 “마지막 데이터 표시 중” 안내와 재시도 버튼 표시
- 탭이 숨겨진 동안에는 폴링 중지

### 속보 티커
- 하단에 빨간 둥근 `속보` pill과 최근 속보 마퀴 표시, 링크 클릭 시 원문 새 탭으로 이동
- 호버/포커스 중 일시정지, 우측 버튼으로 터치 환경에서도 일시정지·재생 가능
- 속보가 없으면 `현재 속보가 없습니다` 표시

### 레이아웃
- 고정 슬롯 인벤토리: 항목이 빠져도 기존 타일 위치가 재배치되지 않음
- 현재 탭의 타일 수에 맞춰 모든 타일을 같은 크기의 균등 그리드로 자동 배치
  - 타일 수가 열·행에 나누어떨어지면 모바일·데스크톱 모두 빈 칸 없이 화면을 가득 채우는 그리드를 우선 선택
  - 모든 타일을 같은 크기·비율로 자동 계산하고, 나누어떨어지지 않을 때만 남는 칸을 각 행 가운데 정렬
  - 히어로·세로형 없이 타일 간격·가장자리 6px 유지
- 로딩 중에는 실제 타일 갯수·위치와 일치하는 스켈레톤 표시

## 기사 상세페이지

### 여는 방법
- 홈 타일 클릭 → 중앙 확대 모달 (주소는 `/news/{기사번호}`로 변경)
- `/news/{기사번호}` 직접 접속 → 전체 기사 페이지
- 예전 `/article/{기사번호}` 주소는 `/news/{기사번호}`로 308 리다이렉트

### 상세 모달 기능
- **모바일 히어로 자연 스크롤**: 히어로가 본문과 함께 자연스럽게 스크롤되어 사라짐
  - 히어로가 거의 사라질 때 상단에 카테고리+제목 고정 바가 페이드·슬라이드로 표시
  - 상단에 읽기 진행률 바 표시
  - 닫기·공유 버튼은 스크롤 중에도 상단에 유지
- **좌우 스와이프**: 히어로·본문 어디서나 좌우 스와이프로 이전/다음 기사 이동
- **위/아래로 당겨 닫기**: 상세페이지가 맨 위에 있을 때는 히어로·본문·카드 어디서든 아래로, 맨 아래에 있을 때는 위로 당기면 모달 닫힘
  - 스크롤이 중간에 있을 때는 일반 스크롤로 동작하고, 맨 위/맨 아래에서 해당 방향으로 새로 당길 때만 닫힘 (Property/capture 충돌 방지용 네이티브 터치 처리)
- **어떤 기사인가? 카드**: 기사 소개 문장만 표시 (주요 수치는 본문 `핵심 수치` 블록으로 일원화해 중복 제거)
- **왜 지금 뜨나? 카드**: 도식/타임라인 또는 문단에서 배경·현재·앞으로 추출
- **핵심 문장 강조**: 본문에서 핵심 문장 1~2개를 선별해 하이라이트
  - 원문 강조·핵심 문장·`mark`의 배경(`rgba(56,189,248,0.14)`)과 글자색(`#7dd3fc`)을 모두 동일하게 통일
- **어려운 용어 풀이**: 본문의 경제·법률·정치·사회·기술·재난·노동·부동산·스포츠 용어와 주요 뉴스 단어를 점선 밑줄로 표시하고, 탭하면 하단 시트로 쉬운 설명 표시 (기사당 최대 20개, 약 590개 용어 사전)
- **콘텐츠 블록 시각 구분**:
  - 핵심 수치(파랑), 진행 흐름(시안), 타임라인(앰버), 비교(보라/초록·로즈), 비율 차트(에메랄드), 인용문(앰버), 표(인디고 카드·헤더)
  - 각 블록 상단에 `핵심 수치`, `진행 흐름`, `타임라인`, `비교`, `비율`, `표 정리` 라벨 표시
  - 블록 유형 라벨과 “왜 지금 뜨나?”의 `배경`·`지금`·`앞으로` 라벨 배경/글자색은 모두 같은 파란 계열 사용
- **읽기 편한 레이아웃**: 본문 최대 폭 700px, 줄 간격 1.82(모바일 1.86), 문단·목록·표·이미지 여백 최적화
- **상세 로딩**: 본문을 불러오는 동안 “어떤 기사인가?” 카드·본문 라인 형태의 스켈레톤과 파란 shimmer 표시
- **배경 갱신 일시정지**: 상세 모달이 열려 있는 동안 뒤쪽 홈 타일의 데이터 갱신·페이지 턴·shimmer를 멈추고, 닫을 때 그동안의 최신 목록을 페이지 턴 없이 조용히 반영
- **실패 처리**: 상세 API 실패 시 자동 재시도(최대 3회) 후 안내 문구 표시 (무한 로딩 방지)
- **이전/다음 슬라이드 최적화**: 비활성 슬라이드의 영상·iframe은 마운트하지 않음
- **출처 아이콘**: 하단 출처 아이콘을 누르면 해당 기사 원문 URL을 새 탭으로 엶
- **관련 기사**: 출처와 함께 텍스트 목록으로 표시 (외부 링크 없음)
- **공유**: 상단 공유 버튼이 영구 링크(`/news/{기사번호}`)를 네이티브 공유 또는 클립보드 복사
- **링크 복사(아카이브 페이지)**: `/news/{id}` 상단의 `링크 복사` 버튼으로 현재 주소 복사
- **이미지 공유 스크린샷 UI는 제거**: 공유는 URL 공유만 사용
- **접근성**: 다이얼로그 포커스 트랩·닫을 때 원래 타일로 포커스 복귀, Esc 닫기, 방향키로 이전/다음 기사 이동
- **용어 풀이·공유 시트**: `Esc`·배경 클릭으로 닫기

### 기사 아카이브
- 상세를 공유하거나 링크를 복사할 때 기사 스냅샷을 Supabase `articles` 테이블에 저장
- 아카이브 스냅샷에 본문이 없으면 현재 인벤토리에서 본문을 보완해 저장·조회
- 인벤토리에서 기사가 사라져도 `/news/{id}` 페이지는 유지
- 아직 아카이브에 없는 현재 인벤토리 기사도 `/news/{id}`에서 인벤토리 데이터로 바로 열림

### 기사 본문 데이터
- `aiSummary`(본문 HTML), `aiTitle`, `content`, `summary`, `image`, `originalUrl`/`url`, `sources`, `related`, `videos`, `category` 등 사용
- 카테고리는 **원문 기사 페이지의 섹션 정보를 우선 사용**(네이버 뉴스 섹션 코드, `article:section` 메타, JSON-LD `articleSection`, 네이트 `mid`, 언론사 URL 섹션 경로 등)하고, 원문에서 확인할 수 없을 때만 키워드 기반 분류로 보완
  - 원문 섹션/카테고리 결과는 `content_cache.json`에 캐시하고 기존 인벤토리 행에도 카테고리 메타데이터를 갱신
- 원문 기사 본문을 추출해 `content`에 약 10~15줄(최대 700자) 저장. 원문 접근이 안 되면 같은 이슈 관련 기사로 보완하고, 없으면 요약 사용
- 각 타일 대표 사진은 원문 기사 `og:image` URL을 직접 사용하며, 실패하면 단색 타일 유지

## SEO · 라우팅 · 캐싱

### 메타·검증
- Google 소유확인: `<meta name="google-site-verification" content="GnpzRf6QFNmzR-pK5nWIsiknvpB7-hhHB_wAZ8XCpCw">`
- Naver 소유확인: `<meta name="naver-site-verification" content="8883235a22fd98126ca8098dee6cd1cd457b200e">`
- RSS 자동 발견 링크: `<link rel="alternate" type="application/rss+xml" href="/rss.xml">`
- `/news/{id}`: canonical, OpenGraph, Twitter 카드, `NewsArticle` JSON-LD

### 라우트
| 경로 | 설명 |
|---|---|
| `/` | 홈 (ISR 120초) |
| `/news/[id]` | 기사 아카이브/상세 페이지 (ISR 300초, 온디맨드 생성) |
| `/article/[id]` | `/news/[id]`로 308 리다이렉트 |
| `/sitemap.xml` | 홈 + 아카이브 기사 + 현재 인벤토리 기사를 동적으로 포함, ISR 1800초 |
| `/rss.xml` | 최신 기사 40개 RSS 2.0, 요약 140자, ISR 1800초 |
| `/robots.txt` | 검색 로봇 허용, `/api/` 차단, sitemap 안내 |
| `/api/data` | 홈 목록용 최소 필드 데이터 |
| `/api/articles` | 기사 스냅샷 저장 (POST) |
| `/api/articles/[id]` | 기사 상세 데이터 (GET) |
| `/api/settings` | 설정 조회(GET)/저장(POST) |
| `/api/image` | 외부 이미지 프록시 (SSRF 방지, 캐시) |

### 캐시 헤더·ISR
- `GET /api/data`:
  `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300`
- `GET /api/data?fresh=1` (수동 새로고침):
  `Cache-Control: no-store`, Supabase 조회도 캐시 없이 새로 읽음
- `GET /api/settings`:
  `Cache-Control: public, s-maxage=60, stale-while-revalidate=300`
- `GET /api/articles/[id]`:
  `Cache-Control: public, max-age=0, s-maxage=3600, stale-while-revalidate=86400`
- `/sitemap.xml`, `/rss.xml`:
  `Cache-Control: public, s-maxage=1800, stale-while-revalidate=3600`
- 홈 `revalidate = 120`, 기사 페이지 `revalidate = 300`
- Supabase 조회는 `next: { revalidate }` 기반으로 캐시
  - 홈 목록은 `inventory_items.data` 전체를 가져오지 않고 타일에 필요한 필드만 JSON 경로로 선택하며, `aiSummary`·`aiTitle`이 있는 행만 조회
  - 기사 상세는 서버 메모리 캐시(10분) + CDN 캐시(1시간) + 동시 요청 합치기(single-flight)로 기사당 DB 조회를 최소화하고, 성공한 본문은 클라이언트에서도 재사용하며 Supabase 오류 시 `keywords.json` 폴백
  - 기사 상세(`readArticle`)가 캐시된 아카이브·인벤토리에서 기사를 못 찾으면 최신 Supabase 데이터를 `no-store`로 한 번 더 확인해 새 이슈·새 아카이브의 일시적 404 방지
- `/api/data`는 카드에 필요한 최소 필드만 반환
  - `keyword`, `articleId`, `rank`, `title`, `aiTitle`, `url`, `image`, `state`, `delta`, `category`, `categoryLabel`, `sources`, `urlSource`
  - 긴 본문(`aiSummary`, `content`, `summary`), `related`, `videos`, `originalUrl` 등은 상세 API에서만 전달
- 상세 모달은 목록의 최소 데이터로 먼저 열고 `/api/articles/[id]`에서 본문을 추가 로딩
- Vercel Fast Origin Transfer 절감을 위해 CDN 캐시 + ISR + 목록 응답 경량화 적용
- `middleware.ts`는 현재 없음

## Supabase 저장 구조

1. Supabase SQL Editor에서 `supabase/schema.sql`을 실행해 테이블을 생성한다.
2. 프로젝트 폴더의 `.env.local`에 값을 설정한다 (`.env.local.example` 참고, 커밋 금지).

```bash
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

### 테이블
- `inventory_items` — `(mode, keyword)` PK. 카테고리 수집(주요뉴스 선별 대상)과 키워드 항목별 1행 저장
  - `mode` (`news` = 카테고리별 수집 인벤토리, `search` = 키워드 수집 인벤토리), `keyword`, `position`, `rank`, `data`(항목 jsonb), `first_seen_at`, `updated_at`
  - `news` 인벤토리는 카테고리별 수집 갯수 한도(각 0 이상, 갯수·합계 제한 없음)를 적용하고, 수집된 항목 중 `hot_limit`개를 점수 순으로 주요뉴스 선별
  - `search` 인벤토리는 키워드 갯수 한도(10~30개)를 적용
  - **고정 슬롯 인벤토리**: 한 번 자리를 잡은 키워드는 목록에 남아 있는 한 기존 `position`과 저장된 기사 데이터를 유지
  - 키워드가 목록에서 빠지면 그 빈 슬롯을 새 키워드가 채움 (기존 타일 재정렬 없음)
  - 같은 키워드의 새 수집 데이터는 기존 기사에 덮어쓰지 않음
- `articles` — 기사 아카이브. 영구 링크 `/news/{id}`용 스냅샷 저장
  - `id` (sha1 기반 16자), `mode`, `keyword`, `data`(기사 스냅샷 jsonb), `first_seen_at`, `updated_at`
  - `saveArticle` 시 본문이 없으면 현재 인벤토리 데이터를 보완
  - `readArticle` 시 아카이브 데이터에 본문이 없으면 인벤토리에서 보완
  - 아카이브에 없으면 현재 인벤토리에서 `id`로 역조회
- `inventory_state` — `id = 1` 단일 행. 마지막 갱신 시각, `stats`, `sourceStatus`, `errors` 등 메타데이터
  - `meta.categoryLimits`: 카테고리별 수집 갯수 (`politics`, `world`, `tech`, `culture`, `economy`, `society`, `etc` 각 0 이상, 갯수·합계 제한 없음)
  - `meta.crawlCategories`: 수집 갯수가 1 이상인 카테고리 목록 (호환용)
- `app_settings` — `id = 1` 단일 행. `news_limit`(주요뉴스 갯수 10~30), `search_limit`(키워드 갯수 10~30), `refresh_interval` (10~3600초, 기본 60), `fold_duration_ms` (100ms 이상, 기본 1440 → 운영툴에서는 초 단위 0.1초 이상). 카테고리별 수집 갯수는 `inventory_state.meta.categoryLimits`에 저장

### 레이아웃
- 모바일(860px 미만): 가로 2열 · 3:4 비율 타일 · 세로 스크롤
- 데스크톱: 타일 영역 폭 1280px 고정(화면 중앙 정렬) · 타일 크기 `200×267`(3:4) 고정 · **가로 최대 4개** · 행별 가로 가운데 정렬 · 내용이 넘치면 세로 스크롤
  - 브라우저 폭이 줄어도 타일 배치를 다시 계산하지 않으며 그리드 전체를 가운데 정렬 (PC 포인터 환경은 항상 데스크톱 레이아웃 유지, 그리드보다 좁으면 가로 스크롤)
- 화면을 억지로 가득 채우기 위해 타일을 늘이지 않고, 갯수가 적으면 타일 크기를 유지한 채 가운데 정렬

### 참고
- 수집은 `fetch.py`의 `save_data()`가 로컬 `keywords.json` 저장 후 `sync_to_supabase()`로 수행한다.
- 홈 읽기는 `lib/data.ts`의 `readHomeListData()`가 `inventory_state`와 `inventory_items`를 조합해 최소 필드로 가공하고, 실패 시 `keywords.json`으로 폴백한다.
- 작업 단위는 개별 기사가 아니라 키워드 토픽이며, 같은 키워드는 같은 인벤토리 행으로 유지된다.
- `service_role` 키는 서버 전용이며 브라우저에 노출하지 않는다. 테이블은 RLS를 켜고 `anon`/`authenticated` 권한을 회수한다.

## 실행

```bash
cd /Users/kyd/projects/hot_news
npm install
npm run dev        # 개발 서버: http://127.0.0.1:3000
# 또는
npm run build && npm run start -- -H 127.0.0.1 -p 8000
# 브라우저에서 http://127.0.0.1:8000 접속
```

- Next.js 서버는 **크롤링하지 않는다.** 별도 로컬 Python 운영툴(GUI)이 설정 주기(기본 60초)마다 기사를 수집해 Supabase에 전달하고, 홈페이지는 DB 변경을 감지해 자동 갱신한다.
- 수동 갱신 버튼과 서버 내부 수집기/즉시 수집 API는 없다.
- 검증 명령:

```bash
npm run typecheck
npm run build
```

## 로컬 크롤링 GUI 운영툴

```bash
cd /Users/kyd/projects/hot_news
./run.sh          # 크롤링 GUI 운영툴 실행
# 또는
.venv/bin/python ops_tool.py
```

`run.sh` 모드:
- `./run.sh` / `./run.sh gui` — 크롤링 GUI 운영툴을 백그라운드로 실행 (콘솔 프롬프트 유지, 로그 `ops-tool.log`)
- `./run.sh gui --fg` — 크롤링 GUI 운영툴을 포그라운드로 실행
- `./run.sh cli` — `fetch.py` 1회 실행
- `./run.sh web` — Next.js 홈페이지 서버 (`127.0.0.1:8000`)
- `.venv`가 없으면 tkinter가 포함된 Python으로 자동 생성

- 프로젝트 전용 가상환경 `.venv` (Python 3.14 + tkinter)가 준비되어 있다.
- Python 표준 라이브러리(tkinter)만 사용한다. 별도 pip 패키지가 필요 없다.
- **인벤토리·주기 설정**: 주요뉴스 갯수(10~30), 키워드 갯수(10~30), 카테고리별 수집 갯수(정치·국제·IT·과학·연예·스포츠·경제·사회·기타, 각 0 이상·갯수·합계 제한 없음), 수집 주기(10~3600초), 타일 접힘 시간(0.1초 이상)을 Supabase에 저장
- **지금 수집**: 즉시 `fetch.py` 크롤링 실행 후 변경분만 Supabase 인벤토리에 반영
- **자동 수집 시작/중지**: 설정 주기마다 자동 크롤링, 다음 수집까지 남은 시간 표시
- **주요뉴스/검색순위 탭**: 현재 Supabase 인벤토리 목록 조회 (행 더블클릭 시 원문 열기)
- **소스 상태 탭**: 수집 통계와 소스별 정상/오류 확인
- **로그 탭**: 수집/동기화/오류 로그 실시간 표시
- `.env.local`의 `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`를 사용한다.
- 설정을 저장하면 `fetch.set_inventory_limits()`로 즉시 반영되며, "설정 저장 후 즉시 수집"을 체크하면 저장 직후 크롤링까지 실행한다.

### 네이버 블로그 자동 게시 탭
- 운영툴의 **네이버 블로그** 탭에서 자동 게시 설정·로그인·대기열 관리
- **대상 이슈**: 새로 인벤토리에 등록되는 모든 이슈 (주요뉴스 + 옵션 시 키워드)
  - 대기열 정리: 현재 인벤토리에서 사라진 지난 이슈만 제거
  - 최초 동기화 시 현재 인벤토리는 “이미 본 이슈”로 기록하고 이후 새 이슈만 대기열에 추가
- **로그인 세션**: 전용 Chrome 프로필 `.naver_blog_profile/`에 저장
  - `[네이버 로그인]` 클릭 시 기존 세션이 서버 응답으로 유효한지 확인
  - 유효한 세션은 유지하고, 만료된 경우에만 쿠키/저장 세션을 비우고 로그인 화면을 연다
  - `session_cookies.json`에 세션 쿠키를 저장/복원
  - 로그인·게시 후에도 전용 Chrome 창을 닫지 않고 그대로 유지하며, 다음 게시는 같은 창에 CDP로 다시 연결해 이어서 작성
  - `[세션 종료]` 버튼으로 전용 프로필 쿠키·저장 세션·로그인 상태를 초기화하고 전용 Chrome을 종료
- **게시 동작**:
  - 게시 전 `/news/{id}` 아카이브 페이지를 모바일 뷰포트로 전체 캡처해 PNG로 저장
  - 상세 API가 아닌 아카이브 페이지 스크린샷을 사용하며, 필요 시 `/api/articles`로 스냅샷 생성
  - 네이버 스마트에디터에 제목·본문·스크린샷·썸네일·대표이미지·해시태그 입력 후 발행/임시저장
  - 블로그 본문에는 외부 링크(`쉬운뉴스에서 보기`, `원문 기사 보기`)를 넣지 않음
  - 스크린샷·썸네일 아래, 해시태그 위에 상세페이지의 AI 쉬운 본문(`aiSummary`) 중 텍스트 문단만 빈 줄 간격으로 추가 (도식·표·수치·막대 블록 제외, 원문 발췌 `content` 사용 안 함)
  - 게시 가능 시간대, **게시 간격(분, 1~1440분)**, 하루 최대 게시 수, 회당 최대 게시 수, 임시저장 모드 지원
  - 게시 간격은 마지막 게시 시각 기준으로 적용되며, 자동 게시만 제한 (수동 `대기열 지금 게시`는 즉시 처리)
  - 게시 실패 시 최대 3회 재시도 후 실패 목록으로 이동
- **로컬 파일**: `.naver_blog_profile/`, `naver_blog_config.json`, `naver_blog_state.json`, `blog_drafts/`는 `.gitignore` 대상

수집만 CLI로 실행하려면:

```bash
.venv/bin/python fetch.py          # keywords.json + Supabase 인벤토리 갱신
.venv/bin/python fetch.py --debug  # 교차검증 매칭 상세 출력
```

## 파일

| 파일 | 역할 |
|---|---|
| `app/layout.tsx` | 메타데이터, Google/Naver 소유확인, RSS alternate |
| `app/page.tsx` | 홈 서버 컴포넌트 (ISR 120초), 목록 최소 데이터 전달 |
| `app/news/[id]/page.tsx` | 기사 페이지 (ISR 300초), metadata/JSON-LD |
| `app/sitemap.xml/route.ts` | 동적 sitemap + Cache-Control |
| `app/rss.xml/route.ts` | RSS 2.0 (최신 40개) + Cache-Control |
| `app/robots.ts` | robots.txt |
| `app/api/data/route.ts` | 홈 목록 API + 캐시 헤더 |
| `app/api/articles/route.ts` | 기사 스냅샷 저장 |
| `app/api/articles/[id]/route.ts` | 기사 상세 API + 캐시 헤더 |
| `app/api/settings/route.ts` | 설정 조회/저장 |
| `app/api/image/route.ts` | 외부 이미지 프록시 |
| `app/globals.css` | 타일·접힘·상세·아카이브·콘텐츠 블록·스켈레톤 스타일 |
| `components/Dashboard.tsx` | 카테고리 탭, 갱신 폴링, 타일·상세 연결 |
| `components/TileFace.tsx` | 타일 얼굴, 제목 강조, shimmer |
| `components/FocusedArticle.tsx` | 상세 모달, 스와이프·드래그 닫기, 히어로·진행률·시트 |
| `components/ArticleArchiveView.tsx` | `/news/[id]` 기사 페이지 뷰 |
| `components/ArticleGlance.tsx` | “어떤 기사인가?” 요약 카드 |
| `components/ArticleWhyCard.tsx` | “왜 지금 뜨나?” 배경 카드 |
| `components/GlossarySheet.tsx` | 용어 풀이 하단 시트 |
| `components/SourceIcon.tsx` | 출처 아이콘 및 원문 링크 |
| `components/BreakingTicker.tsx` | 속보 티커 (일시정지 지원) |
| `components/PageTurn.tsx` | WebGL 페이지 컬 전환 오케스트레이션, 준비 화면·폴백 |
| `lib/page-curl-renderer.ts` | WebGL 페이지 컬 셰이더 렌더러 (WebVFX/HP 기반) |
| `lib/tile-snapshot.ts` | 타일 앞면 DOM 스냅샷 캡처·캐시 |
| `components/TileLoadingGrid.tsx` | 타일 로딩 스켈레톤 |
| `lib/data.ts` | Supabase/로컬 데이터 읽기, 홈 목록 최소화 |
| `lib/articles.ts` | 기사 아카이브 저장·조회·보완, RSS/sitemap용 목록 |
| `lib/glossary.ts` | 어려운 용어 사전 및 본문 용어 주석 |
| `lib/key-sentence.ts` | 본문 핵심 문장 선별·강조 |
| `lib/layout.ts` | 벤토/범용 그리드 레이아웃 계산 |
| `lib/display.ts` | 표시·링크·키워드 짧은 라벨·강조 단어 유틸 |
| `lib/supabase.ts` | Supabase REST 요청 (revalidate 캐시, fresh 재조회, upsert) |
| `lib/settings.ts` | 앱 설정 조회/저장 |
| `lib/sanitize-html.ts` | 기사 본문 HTML 정제 |
| `lib/share-image.ts` | 공유 이미지 캡처 유틸 (현재 공유 UI에서는 미사용) |
| `components/ShareImageDialog.tsx` | 공유 이미지 미리보기 (현재 미사용) |
| `ops_tool.py` | 로컬 크롤링 GUI 운영툴 + 네이버 블로그 탭 |
| `naver_blog.py` | 네이버 로그인 세션 관리, 아카이브 스크린샷, 블로그 자동 게시 |
| `run.sh` | 실행 스크립트 (`gui`/`cli`/`web`) |
| `fetch.py` | 수집/인벤토리 동기화 구현 |
| `keywords.json` | 최신 수집 결과 (로컬 폴백, 자동 생성) |
| `image_cache.json` | 기사 URL → 원문 URL/원문 사진 URL 캐시 (자동 생성) |
| `content_cache.json` | 기사 URL → 원문 본문 발췌 캐시 (자동 생성) |
| `summary_cache.json` | AI 요약 캐시 (자동 생성) |
| `supabase/schema.sql` | Supabase 인벤토리/아카이브/설정 테이블 스키마 |
| `.env.local.example` | Supabase 환경변수 예시 (`.env.local`에 복사해 사용) |

## 점수와 갱신

```text
주요뉴스 heat = (31 - 줌 순위) × 2
            + (교차 출처 - 1) × 8
            + min(언급량, 10) × 2
            + 급상승 모멘텀

검색순위 heat = 플랫폼 순위 점수 합 × 1.6
              + 4 × (참여 플랫폼 - 1)
              + 급상승 모멘텀
```

- 급상승 모멘텀: NEW +12, 상승 +10 + (상승폭 × 3), 하락은 감점
- 운영툴이 설정 주기(기본 60초)마다 수집하고, 홈 화면은 60초마다 `/api/data` 변경 여부를 확인한다.
- 홈 HTML은 ISR 120초, 기사 페이지는 ISR 300초, `/api/data` 응답은 CDN 60초 캐시한다.
- 서버 데이터가 바뀌지 않았으면 화면을 다시 그리지 않아 레이아웃이 흔들리지 않는다.
- 검색순위는 각 소스의 갱신 시각(`updatedAt`)을 표시한다.
  - 다음 실시간 트렌드는 01:00~06:00에 제한적으로 운영될 수 있음
  - 구글은 공식 일간 급상승 검색어 RSS라 분 단위 실시간은 아님
