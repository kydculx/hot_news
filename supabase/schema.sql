-- Supabase SQL Editor에서 실행하세요.
-- 인벤토리 모델 + 운영툴 설정:
--   inventory_items : 주요뉴스/검색순위 항목별 1행 (최대 30개, diff upsert/delete)
--   inventory_state : 마지막 수집 시각/통계/소스 상태 메타데이터 1행
--   app_settings    : 인벤토리 갯수(10~30 호환)와 크롤링 주기(초) 설정 1행
--   카테고리별 수집 갯수는 inventory_state.meta.categoryLimits에 저장한다. (합계 제한 없음)
create table if not exists public.inventory_items (
  mode text not null check (mode in ('news', 'search')),
  keyword text not null,
  position smallint not null,
  rank smallint not null,
  data jsonb not null,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (mode, keyword)
);

create index if not exists inventory_items_mode_position_idx
  on public.inventory_items (mode, position);

create table if not exists public.inventory_state (
  id smallint primary key default 1 check (id = 1),
  updated_at timestamptz,
  news_updated_at timestamptz,
  search_updated_at timestamptz,
  meta jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now()
);

create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  news_limit smallint not null default 15 check (news_limit between 10 and 30),
  search_limit smallint not null default 15 check (search_limit between 10 and 30),
  refresh_interval integer not null default 60 check (refresh_interval between 10 and 3600),
  fold_duration_ms integer not null default 1440 check (fold_duration_ms >= 100),
  updated_at timestamptz not null default now()
);

alter table public.app_settings add column if not exists
  refresh_interval integer not null default 60 check (refresh_interval between 10 and 3600);
alter table public.app_settings add column if not exists
  fold_duration_ms integer not null default 1440 check (fold_duration_ms >= 100);
alter table public.app_settings drop constraint if exists app_settings_fold_duration_ms_check;
alter table public.app_settings add constraint app_settings_fold_duration_ms_check
  check (fold_duration_ms >= 100);

insert into public.app_settings (id, news_limit, search_limit, refresh_interval, fold_duration_ms)
values (1, 15, 15, 60, 1440)
on conflict (id) do nothing;

alter table public.inventory_items enable row level security;
alter table public.inventory_state enable row level security;
alter table public.app_settings enable row level security;

revoke all on table public.inventory_items from anon, authenticated;
revoke all on table public.inventory_state from anon, authenticated;
revoke all on table public.app_settings from anon, authenticated;
grant select, insert, update, delete on table public.inventory_items to service_role;
grant select, insert, update, delete on table public.inventory_state to service_role;
grant select, insert, update, delete on table public.app_settings to service_role;

-- 이전 전체 스냅샷 방식 테이블 정리
drop table if exists public.news_snapshots;

-- 기사 아카이브: 영구 링크(/article/[id])용 스냅샷
create table if not exists public.articles (
  id text primary key,
  mode text not null check (mode in ('news', 'search')),
  keyword text not null,
  data jsonb not null,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists articles_mode_keyword_idx
  on public.articles (mode, keyword);

alter table public.articles enable row level security;

revoke all on table public.articles from anon, authenticated;
grant select, insert, update, delete on table public.articles to service_role;
