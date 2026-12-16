import Dashboard from "@/components/Dashboard";
import { readAppData } from "@/lib/data";
import type { AppData } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function Page() {
  let data: AppData | null = null;
  try {
    data = await readAppData();
  } catch {
    data = null;
  }
  return <Dashboard initialData={data} />;
}
