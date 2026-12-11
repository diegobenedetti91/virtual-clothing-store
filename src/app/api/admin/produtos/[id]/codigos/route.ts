import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { prisma } from "@/lib/prisma";
import { addSupplierCode, ensureProductCodes, ManualOrderError } from "@/lib/manualOrder";

/** Códigos do produto para etiquetas (gera os que faltam para as variações atuais). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const { id } = await params;
  const data = await ensureProductCodes(id);
  if (!data) return NextResponse.json({ error: "Produto não encontrado" }, { status: 404 });
  return NextResponse.json(data);
}

/** Liga um código de barras do fornecedor (EAN) a uma variação: { code, attributes }. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { code?: unknown; attributes?: unknown } | null;
  if (!body || typeof body.code !== "string") return NextResponse.json({ error: "Informe o código" }, { status: 400 });
  const attrs = body.attributes && typeof body.attributes === "object" && !Array.isArray(body.attributes) ? (body.attributes as Record<string, string>) : {};
  if (Object.values(attrs).some((v) => typeof v !== "string")) return NextResponse.json({ error: "Variação inválida" }, { status: 400 });
  try {
    const created = await addSupplierCode(id, body.code, attrs);
    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    if (e instanceof ManualOrderError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

/** Remove um código EAN ligado por engano (?codeId=). Códigos internos de etiqueta não são apagados. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const { id } = await params;
  const codeId = req.nextUrl.searchParams.get("codeId") || "";
  const removed = await prisma.productCode.deleteMany({ where: { id: codeId, productId: id, type: "EAN" } });
  if (removed.count === 0) return NextResponse.json({ error: "Código não encontrado" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
