import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { prisma } from "@/lib/prisma";
import { onlyDigits } from "@/lib/manualOrder";

const FIELDS = ["name", "phone", "email", "cpfCnpj", "street", "number", "neighborhood", "city", "state", "zipCode", "notes"] as const;
const MAX: Record<(typeof FIELDS)[number], number> = { name: 120, phone: 30, email: 191, cpfCnpj: 20, street: 191, number: 20, neighborhood: 120, city: 120, state: 2, zipCode: 9, notes: 2000 };

/**
 * Completar/corrigir o cadastro depois da venda. Só o cadastro muda: os pedidos já feitos guardam
 * a cópia dos dados da época (histórico preservado).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });

  const data: Record<string, string | null> = {};
  for (const f of FIELDS) {
    if (!(f in body)) continue;
    const v = body[f];
    if (v != null && typeof v !== "string") return NextResponse.json({ error: `Campo ${f} inválido` }, { status: 400 });
    const t = (v ?? "").trim().slice(0, MAX[f]);
    data[f] = t || null;
  }
  if ("name" in data && (!data.name || data.name.length < 2)) return NextResponse.json({ error: "Informe o nome do cliente." }, { status: 400 });
  if (data.email) {
    data.email = data.email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return NextResponse.json({ error: "E-mail inválido." }, { status: 400 });
  }
  if (data.cpfCnpj) {
    data.cpfCnpj = onlyDigits(data.cpfCnpj);
    if (data.cpfCnpj.length !== 11 && data.cpfCnpj.length !== 14) return NextResponse.json({ error: "CPF/CNPJ inválido." }, { status: 400 });
  }
  if (data.state) data.state = data.state.toUpperCase();
  if ("phone" in data) (data as Record<string, string | null>).phoneDigits = onlyDigits(data.phone) || null;

  const exists = await prisma.storeCustomer.findUnique({ where: { id }, select: { id: true } });
  if (!exists) return NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 });
  const updated = await prisma.storeCustomer.update({ where: { id }, data });
  return NextResponse.json(updated);
}
