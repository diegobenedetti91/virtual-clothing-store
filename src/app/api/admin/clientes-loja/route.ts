import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { prisma } from "@/lib/prisma";
import { searchStoreCustomers } from "@/lib/manualOrder";

/** Clientes da loja (cadastro comercial, sem login). ?q= busca por nome, telefone, e-mail ou CPF. */
export async function GET(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const q = req.nextUrl.searchParams.get("q");
  if (q != null) return NextResponse.json(await searchStoreCustomers(q));
  const customers = await prisma.storeCustomer.findMany({
    orderBy: { updatedAt: "desc" },
    take: 500,
    include: { orders: { select: { total: true, status: true, createdAt: true }, orderBy: { createdAt: "desc" } } },
  });
  return NextResponse.json(
    customers.map(({ orders, ...c }) => {
      const valid = orders.filter((o) => o.status !== "CANCELLED" && o.status !== "PENDING");
      return { ...c, orderCount: valid.length, totalSpent: Math.round(valid.reduce((s, o) => s + o.total, 0) * 100) / 100, lastOrderAt: orders[0]?.createdAt ?? null };
    })
  );
}
