export interface SupabaseConfig {
  url: string;
  key: string;
}

export function getSupabaseConfig(): SupabaseConfig | null {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ""
  ).trim();
  if (!url || !key) return null;
  return { url, key };
}

function authHeaders(config: SupabaseConfig): Record<string, string> {
  return {
    apikey: config.key,
    Authorization: `Bearer ${config.key}`,
    Accept: "application/json",
  };
}

interface SupabaseGetOptions {
  revalidate?: number;
  /** true면 Next 데이터 캐시를 건너뛰고 Supabase에서 새로 읽는다. */
  fresh?: boolean;
}

export async function supabaseGet<T>(
  config: SupabaseConfig,
  pathAndQuery: string,
  options?: SupabaseGetOptions
): Promise<T> {
  const res = await fetch(`${config.url}${pathAndQuery}`, {
    headers: authHeaders(config),
    ...(options?.fresh
      ? { cache: "no-store" as const }
      : { next: { revalidate: options?.revalidate ?? 60 } }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Supabase HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export async function supabasePatch(
  config: SupabaseConfig,
  pathAndQuery: string,
  payload: unknown
): Promise<void> {
  const res = await fetch(`${config.url}${pathAndQuery}`, {
    method: "PATCH",
    headers: {
      ...authHeaders(config),
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Supabase HTTP ${res.status} ${body.slice(0, 200)}`);
  }
}

export async function supabaseUpsert(
  config: SupabaseConfig,
  pathAndQuery: string,
  payload: unknown
): Promise<void> {
  const res = await fetch(`${config.url}${pathAndQuery}`, {
    method: "POST",
    headers: {
      ...authHeaders(config),
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Supabase HTTP ${res.status} ${body.slice(0, 200)}`);
  }
}
