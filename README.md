# hot_news — 쉬운뉴스 (실시간 핫뉴스 · 검색순위)

두 가지를 한 화면에서 구분해 보여준다.

- **핫뉴스**: Zum 실시간 이슈 + 네이버 뉴스 많이 본 뉴스 제목에서 추출한 토픽을 네이버·네이트·구글뉴스·MSN·다음과 교차검증한 섹터 히트맵
- **검색순위**: 다음 · 네이트 · 구글 · 네이버(뉴스 기반) 신호를 하나로 합산한 통합 랭킹
- **테마**: 다크 테마 고정 (라이트 모드·전환 버튼 없음)
- **갱신 애니메이션**: 변경·추가·삭제된 타일만, 타일 안에서 가로 타일은 좌우, 세로 타일은 위아래로 180° 접혀 다음 기사와 한 몸이 됨 (별도 슬라이드/카드 이탈 없음, 접힘 좌표는 타일의 소수점 크기까지 일치시키고 마지막 0.12초는 동일한 최종 화면끼리 부드럽게 합침)
- **타일 표시**: NEW·상승·하락 뱃지는 타일에 넣지 않고, 타일 배경색으로만 상태를 확인
- **실제 기사 연동**: 선택한 타일 패널의 `원문 기사 열기`는 구글뉴스 링크를 원문 언론사 URL로 풀어 새 탭으로 연결 (원문이 없으면 검색 링크로 대체)
- **타일 클릭**: 클릭한 타일이 확대되며 화면 중앙으로 이동한 기사 카드가 열림 (제목·본문 발췌·관련 기사·원문 링크, 내부 스크롤). 닫기는 배경 클릭·× 버튼·Esc. 3D 페이지 턴은 자동 갱신으로 기사가 바뀔 때만 동작
- **기사 본문 발췌**: 원문 기사 페이지에서 본문을 추출해 `content` 필드에 약 10~15줄(최대 700자) 분량으로 저장. MSN처럼 원문 접근이 안 되면 같은 이슈의 관련 기사 원문으로 보완하고, 그것도 없으면 요약으로 대체
- **기사 사진**: 각 타일의 원문 기사 대표 사진 URL(og:image)을 배경으로 직접 연결. 로컬에 이미지를 저장하지 않고 원문 이미지 링크를 사용하며, 구글뉴스 링크는 원문 URL로 푼 뒤 그 기사 사진을 고른다. 기본 로고·플레이스홀더는 제외하고, 사진이 없거나 링크가 막히면 기존 단색 타일 유지
- **3D 뒷면**: 기사 데이터 갱신 시 접히는 면에 새 기사 타일 절반이 먼저 올라오고, 사진 위에서 텍스트만 글로우·blur에서 선명해짐. 뒷면 배경은 새 기사 사진/타일 색, 중간 경계선 색 없음

## 화면

### 핫뉴스
- **15개 A안**: 히어로 1 + 중간 타일 2 + 작은 타일 12. 데스크톱 5×4(중간 타일은 3:4 세로형), 모바일 3×6
- 타일 간격과 화면 가장자리 모두 6px. 작은 타일/히어로는 4:3에 가깝게 유지
- 타일 색: Zum 순위 등락 (상승=에메랄드, 하락=로즈, 보합=무채색)
- 타일 사이 6px 여백, 구분선·테두리·모서리 라운드 없음
- 라벨은 타일 크기에 맞춰 조절하고, 작은 타일은 라벨을 숨김

### 검색순위
- **다음 + 네이트 + 구글 + 네이버(뉴스 기반)** 신호를 하나로 합산
- 같은 키워드는 묶고, 여러 플랫폼에 동시에 오를수록 상위
- **랭킹 벤토**: 15개 (데스크톱 5×4 / 모바일 3×6), 히어로 + 중간 타일 + 작은 타일. 타일 안에 순위·키워드만
- 타일에는 NEW·상승·하락 뱃지 없이 순위와 키워드만 표시
- 키워드 클릭 시 중앙 확대 카드에서 본문·원문/검색 링크 제공
- **몇 곳·기사 수·소스 목록·TOP3·티커 등은 표시하지 않음**

> 네이버 공식 실시간 검색어(급상승 검색어)는 2021년 2월 25일 종료되어
> 실시간 순위를 제공하는 공식 API가 없다. 네이버 데이터랩은 특정 키워드의
> 기간별 검색 추이를 조회하는 API로, 실시간 순위와는 다르다.
> 네이버 항목은 `ai-keyword-master.com`이 네이버 뉴스 검색 API로 재구성한
> 이슈 목록을 참고하며, 실제 네이버 검색 순위와는 다를 수 있다.

## 실행

```bash
cd /Users/kyd/projects/hot_news
npm install
npm run dev        # 개발 서버: http://127.0.0.1:3000
# 또는
npm run build && npm run start -- -H 127.0.0.1 -p 8000
# 브라우저에서 http://127.0.0.1:8000 접속
```

- Next.js 서버는 **크롤링하지 않습니다.** 별도 로컬 Python 운영툴(GUI)이 60초(설정 가능)마다 기사를 수집해 Supabase에 전달하고, 홈페이지는 DB 변경을 감지해 자동으로 갱신합니다.
- `GET /api/data` — Supabase 인벤토리(없으면 `keywords.json`)를 읽어 반환
- `GET/POST /api/settings` — 인벤토리 갯수(10~30)/크롤링 주기(초) 설정 조회/저장 (운영툴 연동용)
- 화면은 5초마다 `/api/data`를 확인하고(탭 활성화/포커스 시 즉시 확인), DB 내용이 바뀌면 기존 타일은 유지한 채 추가·삭제·변경된 타일만 접힘 애니메이션으로 반영합니다.
- 수동 갱신 버튼과 서버 내부 수집기/즉시 수집 API는 제거했습니다.

## Supabase 인벤토리 저장

Supabase 프로젝트를 연결하면 핫뉴스/검색순위 항목을 **항목별 행 인벤토리**로 저장합니다. 별도 운영툴(GUI)에서 크롤링과 갯수 조절을 담당할 수 있도록 테이블 계약을 분리해 두었습니다. 환경변수가 없거나 Supabase 요청이 실패하면 로컬 `keywords.json`을 폴백으로 사용합니다.

1. Supabase SQL Editor에서 `supabase/schema.sql`을 실행해 테이블을 만든다.
2. 프로젝트 폴더에 `.env.local` 파일을 만들고 값을 채운다 (`.env.local.example` 참고, 커밋 금지).

```bash
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

3. 서버를 재시작하면 다음 수집(또는 갱신 버튼)부터 Supabase 인벤토리에 저장되고, 이후 화면은 Supabase에서 읽는다.

### 테이블
- `inventory_items` — `(mode, keyword)` PK. 핫뉴스/실시간 검색 최대 30개가 각각 1행씩 저장됨
  - `mode` (`news` | `search`), `keyword`, `position`, `rank`, `data`(항목 jsonb), `first_seen_at`, `updated_at`
  - **고정 슬롯 인벤토리**: 한 번 자리를 잡은 키워드는 목록에 남아 있는 한 기존 `position`과 저장된 기사 데이터(제목·본문·사진·링크)를 그대로 유지
  - 키워드가 목록에서 빠지면 그 빈 슬롯은 새 키워드가 대신 채움 (기존 타일 재정렬 없음)
  - 같은 키워드의 새 수집 데이터는 기존 기사에 덮어쓰지 않음 (키워드가 같으면 같은 기사로 취급)
- `articles` — 기사 아카이브. 영구 링크 `/article/[id]`용 스냅샷 저장
  - `id` (sha1 기반 16자), `mode`, `keyword`, `data`(기사 스냅샷 jsonb), `first_seen_at`, `updated_at`
  - 상세 카드가 열리면 `/api/articles`가 스냅샷을 upsert하고, 링크 복사는 이 영구 URL을 복사
  - 인벤토리에서 기사가 사라져도 아카이브 페이지는 유지됨
- `inventory_state` — `id = 1` 단일 행. 마지막 갱신 시각, `stats`, `sourceStatus`, `errors` 등 메타데이터
- `app_settings` — `id = 1` 단일 행. `news_limit`, `search_limit` (10~30, 기본 15), `refresh_interval` (10~3600초, 기본 60), `fold_duration_ms` (100ms 이상, 기본 1440 → 화면/운영툴에서는 **초 단위 0.1초 이상, 상한 없음**으로 표시·입력)
  - 운영툴에서 이 값을 바꾸면 다음 수집/갱신부터 적용됨
  - `GET /api/settings`로 조회, `POST /api/settings`로 `{ "newsLimit": 20, "searchLimit": 20, "refreshInterval": 60, "foldDurationSec": 1.44 }` 저장 가능

### 레이아웃
- 15개일 때는 기존 A안(히어로 1 + 세로형 2 + 작은 타일 12, 데스크톱 5×4 / 모바일 3×6) 그대로 사용
- 15개가 아닌 10~30개는 화면 비율에 맞춰 열 수를 자동 선택하는 범용 그리드로 배치 (6px 간격/여백 유지, 마지막 행은 너비를 가득 채움)

### 참고
- 저장은 `fetch.py`의 `save_data()`가 로컬 `keywords.json` 저장 후 `sync_to_supabase()`로 수행한다.
- 읽기는 `lib/data.ts`의 `readAppData()`가 마지막 수집 시각이 일치하는지 확인하지 않고 `inventory_state`와 `inventory_items`를 조합해 반환하고, 실패 시 `keywords.json`으로 폴백한다.
- 작업 단위는 개별 기사가 아니라 키워드 토픽이며, 같은 키워드는 같은 인벤토리 행으로 유지된다.
- `service_role` 키는 서버 전용이며 브라우저에 노출하지 않는다. 테이블은 RLS를 켜고 `anon`/`authenticated` 권한을 회수한다.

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

- 프로젝트 전용 가상환경 `.venv` (Python 3.14 + tkinter)가 준비되어 있습니다.
- `.venv`를 새로 만들어야 하면:
  ```bash
  /opt/homebrew/bin/python3 -m venv .venv
  ```
- Python 표준 라이브러리(tkinter)만 사용합니다. 별도 pip 패키지가 필요 없습니다.
- **인벤토리·주기 설정**: 핫뉴스/실시간 검색 갯수(10~30), 수집 주기(10~3600초), 타일 접힘 시간(0.1초 이상, 상한 없음)을 Supabase `app_settings`에 저장
- **지금 수집**: 즉시 `fetch.py` 크롤링 실행 후 변경분만 Supabase 인벤토리에 반영
- **자동 수집 시작/중지**: 설정 주기마다 자동 크롤링, 다음 수집까지 남은 시간 표시
- **핫뉴스/검색순위 탭**: 현재 Supabase 인벤토리 목록 조회 (행 더블클릭 시 원문 열기)
- **소스 상태 탭**: 수집 통계와 소스별 정상/오류 확인
- **로그 탭**: 수집/동기화/오류 로그 실시간 표시
- `.env.local`의 `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`를 사용합니다.
- 설정을 저장하면 `fetch.set_inventory_limits()`로 즉시 반영되며, "설정 저장 후 즉시 수집"을 체크하면 저장 직후 크롤링까지 실행합니다.

수집만 CLI로 실행하려면:

```bash
.venv/bin/python fetch.py          # keywords.json + Supabase 인벤토리 갱신
.venv/bin/python fetch.py --debug  # 교차검증 매칭 상세 출력
```

Python 3.10+ 표준 라이브러리만 사용한다.

## 파일

| 파일 | 역할 |
|---|---|
| `app/page.tsx` | 서버 컴포넌트: `keywords.json`을 읽어 대시보드에 전달 |
| `app/globals.css` | Tailwind CSS 진입점 + 타일/접힘 애니메이션 스타일 |
| `components/Dashboard.tsx` | 모드 전환, 갱신 폴링, 타일 선택, 3D 접힘 전환 |
| `components/TileFace.tsx` / `FocusedArticle.tsx` / `PageTurn.tsx` | 타일 면, 중앙 확대 기사 카드, 접힘 오버레이 |
| `lib/` | 타입, 레이아웃(`layout.ts`), 표시/링크 유틸, Supabase/설정 읽기, 수집기 |
| `app/api/data/route.ts`, `app/api/settings/route.ts` | 데이터 조회/설정 API |
| `ops_tool.py` | 로컬 크롤링 GUI 운영툴 (설정/자동 수집/인벤토리/로그) |
| `run.sh` | 실행 스크립트 (`gui`/`cli`/`web`) |
| `fetch.py` | 수집/인벤토리 동기화 구현 (`ops_tool.py`와 CLI에서 사용) |
| `keywords.json` | 핫뉴스 15개 + 검색순위 원본 40개 + 통합 15개 (로컬 폴백, 자동 생성) |
| `image_cache.json` | 기사 URL → 원문 URL/원문 사진 URL 캐시 (자동 생성) |
| `content_cache.json` | 기사 URL → 원문 본문 발췌 캐시 (자동 생성) |
| `supabase/schema.sql` | Supabase 인벤토리/설정 테이블 스키마 |
| `.env.local.example` | Supabase 환경변수 예시 (`.env.local`에 복사해 사용) |

## 데이터 구조

```json
{
  "updatedAt": "...",
  "items": ["핫뉴스 15개"],
  "search": { "sourceName": "다음 실시간 트렌드", "items": ["10개"] },
  "searchNate": { "sourceName": "네이트 실시간 이슈", "items": ["10개"] },
  "searchGoogle": { "sourceName": "구글 급상승 검색어", "items": ["10개"] },
  "searchNaver": { "sourceName": "네이버 뉴스 이슈", "items": ["10개"] },
  "searchCombined": { "sourceName": "다음 · 네이트 · 구글 · 네이버 통합", "items": ["15개"] }
}
```

## 점수와 갱신

```text
핫뉴스 heat = (31 - 줌 순위) × 2
            + (교차 출처 - 1) × 8
            + min(언급량, 10) × 2
            + 급상승 모멘텀

검색순위 heat = 플랫폼 순위 점수 합 × 1.6
              + 4 × (참여 플랫폼 - 1)
              + 급상승 모멘텀
```

- 급상승 모멘텀: NEW +12, 상승 +10 + (상승폭 × 3), 하락은 감점
- 15개를 heat 점수 순서대로 A안 벤토(데스크톱 5×4 / 모바일 3×6)에 배치한다. 6px 여백, 작은 타일/히어로는 4:3에 가깝게 유지한다.
- 서버가 60초마다 새로 수집하고, 화면은 60초마다 확인한다.
- 서버 데이터가 바뀌지 않았으면 화면을 다시 그리지 않아 레이아웃이 흔들리지 않는다.
- 검색순위는 각 소스의 갱신 시각(`updatedAt`)을 표시한다.
  - 다음 실시간 트렌드는 01:00~06:00에 제한적으로 운영될 수 있음
  - 구글은 공식 일간 급상승 검색어 RSS라 분 단위 실시간은 아님
