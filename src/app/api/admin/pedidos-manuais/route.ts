import { NextRequest, NextResponse, after } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseManualOrderInput } from "@/lib/manualOrderCalc";
import { createManualOrder, ManualOrderError } from "@/lib/manualOrder";
import { integrarPedidoBling } from "@/lib/blingService";

/**
 * Cria um pedido manual (venda fora do site). Só admin. A tela manda produto, variação e quantidade;
 * preços, totais e estoque são decididos aqui. Não chama nenhum gateway de pagamento.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = session.user.email || "admin";

  const body = await req.json().catch(() => null);
  const input = parseManualOrderInput(body);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });

  try {
    const order = await createManualOrder(input, actor);
    // Pago na criação: segue para o Bling como um pedido do WhatsApp confirmado à mão
    if (!order.duplicate && order.status !== "PENDING") {
      const bling = await prisma.companySettings.findFirst({ orderBy: { updatedAt: "desc" }, select: { blingAtivo: true } });
      if (bling?.blingAtivo) {
        after(() => integrarPedidoBling(order.id).then((r) => { if (!r.success) console.error("[pedido manual] Bling:", r.error); }).catch(console.error));
      }
    }
    return NextResponse.json(order, { status: order.duplicate ? 200 : 201 });
  } catch (e) {
    if (e instanceof ManualOrderError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[pedido manual] falha ao criar:", e);
    return NextResponse.json({ error: "Não foi possível salvar o pedido. Nada foi gravado — tente de novo." }, { status: 500 });
  }
}
