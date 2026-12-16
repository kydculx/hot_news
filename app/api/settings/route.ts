import { NextResponse } from "next/server";

import {
  FOLD_DURATION_MAX,
  FOLD_DURATION_MIN,
  INVENTORY_MAX,
  INVENTORY_MIN,
  REFRESH_INTERVAL_MAX,
  REFRESH_INTERVAL_MIN,
  normalizeSettings,
} from "@/lib/inventory-limits";
import { readAppSettings, saveAppSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await readAppSettings();
  return NextResponse.json(
    {
      ok: true,
      settings,
      min: INVENTORY_MIN,
      max: INVENTORY_MAX,
      refreshIntervalMin: REFRESH_INTERVAL_MIN,
      refreshIntervalMax: REFRESH_INTERVAL_MAX,
      foldDurationMin: FOLD_DURATION_MIN,
      foldDurationMax: FOLD_DURATION_MAX,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();
    const normalized = normalizeSettings(body);
    if (!normalized) {
      return NextResponse.json(
        {
          ok: false,
          error: `설정값이 올바르지 않습니다. 갯수는 ${INVENTORY_MIN}~${INVENTORY_MAX}, 주기는 ${REFRESH_INTERVAL_MIN}~${REFRESH_INTERVAL_MAX}초, 접힘 시간은 ${FOLD_DURATION_MIN}~${FOLD_DURATION_MAX}ms 사이의 정수여야 합니다.`,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const saved = await saveAppSettings(normalized);
    return NextResponse.json(
      { ok: true, settings: saved },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "설정 저장에 실패했습니다.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
