import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { resolveScannedValue } from "@/lib/manualOrder";

/** Valor lido pelo leitor/câmera (código da etiqueta, EAN ou link do produto) → produto + variação. */
export async function GET(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const value = (req.nextUrl.searchParams.get("valor") || "").slice(0, 500);
  const result = await resolveScannedValue(value);
  return NextResponse.json(result, { status: result.ok ? 200 : 404 });
}
