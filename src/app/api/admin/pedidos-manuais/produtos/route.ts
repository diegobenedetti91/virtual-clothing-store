import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { searchSellableProducts } from "@/lib/manualOrder";

/** Busca de produtos ativos para o pedido manual (nome, código, categoria, etiqueta). */
export async function GET(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const q = req.nextUrl.searchParams.get("q") || "";
  return NextResponse.json(await searchSellableProducts(q));
}
