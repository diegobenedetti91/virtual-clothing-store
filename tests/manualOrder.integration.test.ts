/**
 * Integração com MySQL real (banco descartável *_test, ver tests/setup.ts).
 * Rodar: TEST_DATABASE_URL="mysql://usuario:senha@localhost:3306/virtualstore_test" npm test
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { HAS_TEST_DB } from "./setup";

// Sessão de admin fixa (NextAuth não roda fora do Next)
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => ({ user: { email: "dono@loja.test" } })) }));
// Nenhum e-mail sai durante os testes
vi.mock("@/lib/email", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.keys(real).map((k) => [k, typeof real[k] === "function" ? vi.fn(async () => ({ success: true })) : real[k]]));
});

const { prisma } = await import("@/lib/prisma");
const { createManualOrder, resolveScannedValue, ensureProductCodes, searchSellableProducts, ManualOrderError, MOVEMENT_SALE, MOVEMENT_REVERSAL } = await import("@/lib/manualOrder");
const { parseManualOrderInput } = await import("@/lib/manualOrderCalc");
const { commitOrderStock, releaseOrderStock } = await import("@/lib/stockUtils");
const { cancelOrder } = await import("@/lib/cancelOrder");
const manualRoute = await import("@/app/api/admin/pedidos-manuais/route");
const orderRoute = await import("@/app/api/orders/[id]/route");
const siteOrdersRoute = await import("@/app/api/orders/route");

const ADMIN = "dono@loja.test";

async function wipe() {
  await prisma.orderStatusLog.deleteMany();
  await prisma.stockMovement.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.trackingEvent.deleteMany();
  await prisma.return.deleteMany();
  await prisma.order.deleteMany();
  await prisma.storeCustomer.deleteMany();
  await prisma.productCode.deleteMany();
  await prisma.flashSale.deleteMany();
  await prisma.product.deleteMany();
  await prisma.category.deleteMany();
  await prisma.companySettings.deleteMany();
}

let catId = "";
async function seed() {
  await prisma.companySettings.create({ data: { name: "Loja Teste", bannerImages: "[]", blingAtivo: false, freteAtivo: false } });
  catId = (await prisma.category.create({ data: { name: "Camisetas", slug: `cat-${Date.now()}` } })).id;
}

/** Camiseta com grade Tamanho × Cor */
async function shirt(stock: { M: number; G: number }, opts: { price?: number; active?: boolean } = {}) {
  const variantStock = [
    { attributes: { Tamanho: "M", Cor: "Preta" }, stock: stock.M },
    { attributes: { Tamanho: "G", Cor: "Preta" }, stock: stock.G },
  ];
  return prisma.product.create({
    data: {
      name: "Camiseta básica", slug: `camiseta-${Math.random().toString(36).slice(2, 8)}`, price: opts.price ?? 59.9, images: "[]", categoryId: catId,
      sizes: "[]", colors: "[]", attributes: JSON.stringify([{ name: "Tamanho", values: ["M", "G"] }, { name: "Cor", values: ["Preta"] }]),
      variantStock: JSON.stringify(variantStock), stock: stock.M + stock.G, active: opts.active ?? true,
    },
  });
}

/** Produto sem variação */
async function cap(stock: number, price = 39.9) {
  return prisma.product.create({
    data: { name: "Boné", slug: `bone-${Math.random().toString(36).slice(2, 8)}`, price, images: "[]", categoryId: catId, sizes: "[]", colors: "[]", attributes: "[]", variantStock: "[]", stock },
  });
}

const M = { Tamanho: "M", Cor: "Preta" };
const G = { Tamanho: "G", Cor: "Preta" };

function input(body: Record<string, unknown>) {
  const r = parseManualOrderInput({ status: "CONFIRMED", channel: "BALCAO", customer: { mode: "none" }, ...body });
  if ("error" in r) throw new Error(r.error);
  return r;
}

async function variantStock(productId: string, attrs: Record<string, string>) {
  const p = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
  const v = (JSON.parse(p.variantStock) as { attributes: Record<string, string>; stock: number }[]).find((x) => x.attributes.Tamanho === attrs.Tamanho);
  return { variant: v?.stock, total: p.stock };
}

const patch = (id: string, body: Record<string, unknown>) =>
  orderRoute.PATCH(new NextRequest(`http://localhost/api/orders/${id}`, { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }), { params: Promise.resolve({ id }) });

describe.skipIf(!HAS_TEST_DB)("pedido manual (MySQL)", () => {
  beforeEach(async () => { await wipe(); await seed(); });
  afterAll(async () => { await wipe(); await prisma.$disconnect(); });

  // ───────────── Criação ─────────────

  it("cria pedido com um produto: preço do cadastro, baixa na hora, histórico de estoque e situação", async () => {
    const p = await cap(5);
    const o = await createManualOrder(input({ lines: [{ productId: p.id, quantity: 2 }] }), ADMIN);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { items: true, stockMovements: true, statusLogs: true } });
    expect(order).toMatchObject({ origin: "MANUAL", salesChannel: "BALCAO", status: "CONFIRMED", subtotal: 79.8, total: 79.8, createdBy: ADMIN, paymentGateway: null, customerName: "Consumidor não identificado", shippingMethod: "retirada" });
    expect(order.stockDecrementedAt).not.toBeNull();
    expect(order.items[0]).toMatchObject({ quantity: 2, price: 39.9 });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(3);
    expect(order.stockMovements).toEqual([expect.objectContaining({ quantity: -2, stockBefore: 5, stockAfter: 3, reason: MOVEMENT_SALE, createdBy: ADMIN })]);
    expect(order.statusLogs).toEqual([expect.objectContaining({ fromStatus: null, toStatus: "CONFIRMED", changedBy: ADMIN })]);
  });

  it("cria pedido com vários produtos e variações, com desconto e entrega calculados no servidor", async () => {
    const s = await shirt({ M: 4, G: 2 });
    const c = await cap(3);
    const o = await createManualOrder(input({
      lines: [{ productId: s.id, quantity: 2, attributes: M }, { productId: s.id, quantity: 1, attributes: G }, { productId: c.id, quantity: 1 }],
      discount: { type: "PERCENT", value: 10 }, shipping: 8.5,
    }), ADMIN);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { items: true } });
    // 59,90×3 + 39,90 = 219,60; −10% = 21,96; + 8,50 = 206,14
    expect(order).toMatchObject({ subtotal: 219.6, manualDiscount: 21.96, shippingCost: 8.5, total: 206.14, shippingMethod: "local" });
    expect(order.items.find((i) => i.size === "M")).toMatchObject({ quantity: 2, color: "Preta", selectedAttributes: JSON.stringify({ Tamanho: "M", Cor: "Preta" }) });
    expect(await variantStock(s.id, M)).toEqual({ variant: 2, total: 3 });
    expect(await variantStock(s.id, G)).toEqual({ variant: 1, total: 3 });
  });

  it("junta a mesma peça bipada duas vezes numa linha só", async () => {
    const s = await shirt({ M: 3, G: 0 });
    const o = await createManualOrder(input({ lines: [{ productId: s.id, quantity: 1, attributes: M }, { productId: s.id, quantity: 1, attributes: { Cor: "Preta", Tamanho: "M" } }] }), ADMIN);
    const items = await prisma.orderItem.findMany({ where: { orderId: o.id } });
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(2);
  });

  it("usa o preço da promoção relâmpago ativa, como o site", async () => {
    const c = await cap(5, 100);
    await prisma.flashSale.create({ data: { title: "Relâmpago", productId: c.id, discountType: "PERCENT", discountValue: 20, startAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 3600000), notifySent: true } });
    const o = await createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }] }), ADMIN);
    expect(o.total).toBe(80);
  });

  it("venda retroativa: data do pedido, número, entrega e pagamento na data informada; estoque baixa agora", async () => {
    const { todayBRT: today, daysBetween } = await import("@/lib/manualOrderCalc");
    const d = new Date(`${today()}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 10);
    const saleDate = d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 2);
    const paidDate = d.toISOString().slice(0, 10);
    const c = await cap(5);
    const o = await createManualOrder(input({ status: "RETIRADO", saleDate, paidDate, paymentMethod: "Cartão de débito", lines: [{ productId: c.id, quantity: 1 }] }), ADMIN);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { statusLogs: true, stockMovements: true } });
    expect(order.createdAt.toISOString()).toBe(new Date(`${saleDate}T12:00:00-03:00`).toISOString());
    expect(order.deliveredAt?.toISOString()).toBe(order.createdAt.toISOString());
    expect(order.paidAt?.toISOString()).toBe(new Date(`${paidDate}T12:00:00-03:00`).toISOString());
    expect(order.paymentMethod).toBe("Cartão de débito");
    expect(order.orderNumber.slice(2, 8)).toBe(saleDate.slice(2).replace(/-/g, ""));
    expect(order.statusLogs[0].note).toMatch(/data da venda informada: .*pagamento em/);
    // Histórico de estoque e log guardam o momento real do registro
    expect(Math.abs(daysBetween(today(), order.stockMovements[0].createdAt.toISOString().slice(0, 10)))).toBeLessThanOrEqual(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(4);
  });

  it("aguardando pagamento não grava forma/data; confirmar depois grava a forma e a data escolhidas", async () => {
    const c = await cap(5);
    const o = await createManualOrder(input({ status: "PENDING", paymentMethod: "Pix", lines: [{ productId: c.id, quantity: 1 }] }), ADMIN);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ paymentMethod: null, paidAt: null });
    expect((await patch(o.id, { status: "CONFIRMED", paymentMethod: "Boleto" })).status).toBe(400);
    expect((await patch(o.id, { status: "CONFIRMED", paymentMethod: "Pix", paidDate: "2099-01-01" })).status).toBe(400);
    const { todayBRT: today } = await import("@/lib/manualOrderCalc");
    expect((await patch(o.id, { status: "CONFIRMED", paymentMethod: "Dinheiro", paidDate: today() })).status).toBe(200);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { statusLogs: { orderBy: { createdAt: "asc" } } } });
    expect(after.paymentMethod).toBe("Dinheiro");
    expect(after.paidAt).not.toBeNull();
    expect(after.statusLogs.at(-1)?.note).toMatch(/Pagamento: Dinheiro em/);
  });

  // ───────────── Validações ─────────────

  it("rejeita variação que não é do produto, variação ausente e produto inativo — sem gravar nada", async () => {
    const s = await shirt({ M: 3, G: 3 });
    const off = await shirt({ M: 3, G: 3 }, { active: false });
    await expect(createManualOrder(input({ lines: [{ productId: s.id, quantity: 1, attributes: { Tamanho: "GG", Cor: "Preta" } }] }), ADMIN)).rejects.toThrow(/não existe/);
    await expect(createManualOrder(input({ lines: [{ productId: s.id, quantity: 1 }] }), ADMIN)).rejects.toThrow(/Escolha a variação/);
    await expect(createManualOrder(input({ lines: [{ productId: off.id, quantity: 1, attributes: M }] }), ADMIN)).rejects.toThrow(/inativo/);
    await expect(createManualOrder(input({ lines: [{ productId: "nao-existe", quantity: 1 }] }), ADMIN)).rejects.toBeInstanceOf(ManualOrderError);
    expect(await prisma.order.count()).toBe(0);
    expect(await variantStock(s.id, M)).toEqual({ variant: 3, total: 6 });
  });

  it("produto sem estoque e quantidade acima do estoque bloqueiam o pedido inteiro (nada é baixado)", async () => {
    const s = await shirt({ M: 1, G: 0 });
    const c = await cap(2);
    await expect(createManualOrder(input({ lines: [{ productId: s.id, quantity: 1, attributes: G }] }), ADMIN)).rejects.toThrow(/sem estoque/);
    // Primeira linha caberia, segunda não: nenhuma é baixada
    await expect(createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }, { productId: s.id, quantity: 2, attributes: M }] }), ADMIN)).rejects.toThrow(/Só há 1 unidade/);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(2);
    expect(await variantStock(s.id, M)).toEqual({ variant: 1, total: 1 });
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  // ───────────── Concorrência e duplicidade ─────────────

  it("duas vendas simultâneas da última peça: só uma passa", async () => {
    const s = await shirt({ M: 1, G: 0 });
    const results = await Promise.allSettled([
      createManualOrder(input({ lines: [{ productId: s.id, quantity: 1, attributes: M }] }), ADMIN),
      createManualOrder(input({ lines: [{ productId: s.id, quantity: 1, attributes: M }] }), ADMIN),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason?.message)).toMatch(/sem estoque/);
    expect(await variantStock(s.id, M)).toEqual({ variant: 0, total: 0 });
    expect(await prisma.order.count()).toBe(1);
  });

  it("dez vendas simultâneas de 1 peça com estoque 4: exatamente 4 passam", async () => {
    const c = await cap(4);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }] }), ADMIN)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(0);
    expect(await prisma.stockMovement.count({ where: { productId: c.id } })).toBe(4);
  });

  it("mesmo requestId (clique duplo / reenvio) cria um pedido só, também em paralelo", async () => {
    const c = await cap(10);
    const body = { lines: [{ productId: c.id, quantity: 1 }], requestId: "req-abc-12345678" };
    const [a, b] = await Promise.all([createManualOrder(input(body), ADMIN), createManualOrder(input(body), ADMIN)]);
    const again = await createManualOrder(input(body), ADMIN);
    expect(new Set([a.id, b.id, again.id]).size).toBe(1);
    expect(again.duplicate).toBe(true);
    expect(await prisma.order.count()).toBe(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(9);
  });

  // ───────────── Clientes ─────────────

  it("cliente novo vira cadastro da loja (sem conta de login) e o pedido guarda a cópia dos dados", async () => {
    const c = await cap(5);
    const o = await createManualOrder(input({ channel: "INSTAGRAM", lines: [{ productId: c.id, quantity: 1 }], customer: { mode: "new", name: "Ana Souza", phone: "(11) 98888-7777" } }), ADMIN);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(order).toMatchObject({ customerName: "Ana Souza", customerPhone: "(11) 98888-7777", customerId: null });
    const sc = await prisma.storeCustomer.findUniqueOrThrow({ where: { id: order.storeCustomerId! } });
    expect(sc).toMatchObject({ name: "Ana Souza", phoneDigits: "11988887777", source: "INSTAGRAM" });
    expect(await prisma.customerUser.count()).toBe(0);

    // Completar/alterar o cadastro depois não muda a venda já registrada
    await prisma.storeCustomer.update({ where: { id: sc.id }, data: { name: "Ana Souza Lima", email: "ana@x.com" } });
    const again = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(again.customerName).toBe("Ana Souza");
    expect(again.customerEmail).toBeNull();
  });

  it("usa cliente já cadastrado; cliente inexistente é recusado", async () => {
    const c = await cap(5);
    const sc = await prisma.storeCustomer.create({ data: { name: "João", phone: "11 97777-6666", phoneDigits: "11977776666", email: "joao@x.com" } });
    const o = await createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }], customer: { mode: "existing", id: sc.id } }), ADMIN);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ storeCustomerId: sc.id, customerName: "João", customerEmail: "joao@x.com" });
    await expect(createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }], customer: { mode: "existing", id: "x" } }), ADMIN)).rejects.toThrow(/Cliente não encontrado/);
  });

  // ───────────── Códigos (QR / barras) e busca ─────────────

  it("etiqueta identifica produto + variação; link do produto identifica o produto; código desconhecido avisa", async () => {
    const s = await shirt({ M: 2, G: 2 });
    const labels = await ensureProductCodes(s.id);
    expect(labels!.codes.filter((c) => c.type === "INTERNAL")).toHaveLength(2);
    // Chamar de novo não gera códigos novos (etiquetas impressas continuam valendo)
    expect((await ensureProductCodes(s.id))!.codes).toHaveLength(2);

    const gCode = labels!.codes.find((c) => c.label === "G / Preta")!.code;
    const r = await resolveScannedValue(` ${gCode.toLowerCase()} `);
    expect(r.ok && r.product.id).toBe(s.id);
    expect(r.ok && r.attributes).toEqual({ Tamanho: "G", Cor: "Preta" });

    const url = await resolveScannedValue(`https://minhaloja.com.br/produtos/${s.slug}`);
    expect(url.ok && url.product.id).toBe(s.id);
    expect(url.ok && url.attributes).toBeNull();

    expect(await resolveScannedValue("NAOEXISTE123")).toMatchObject({ ok: false, message: expect.stringMatching(/não encontrado/) });
    await prisma.product.update({ where: { id: s.id }, data: { active: false } });
    expect(await resolveScannedValue(gCode)).toMatchObject({ ok: false, message: expect.stringMatching(/inativo/) });
  });

  it("busca manual traz só produtos ativos, por nome e por categoria, com a grade de estoque", async () => {
    await shirt({ M: 1, G: 0 });
    await shirt({ M: 1, G: 0 }, { active: false });
    const byName = await searchSellableProducts("camiseta");
    expect(byName).toHaveLength(1);
    expect(byName[0].variants).toEqual([{ attributes: M, label: "M / Preta", stock: 1 }, { attributes: G, label: "G / Preta", stock: 0 }]);
    expect(await searchSellableProducts("Camisetas")).toHaveLength(1);
  });

  // ───────────── Situação e cancelamento ─────────────

  it("aguardando pagamento → pago não baixa de novo; o histórico registra quem mudou", async () => {
    const c = await cap(5);
    const o = await createManualOrder(input({ status: "PENDING", lines: [{ productId: c.id, quantity: 2 }] }), ADMIN);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(3);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).paymentMethod).toBeNull();
    const res = await patch(o.id, { status: "CONFIRMED" });
    expect(res.status).toBe(200);
    // Confirmado depois: a forma de pagamento aparece nos relatórios
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).paymentMethod).toBe("Pagamento manual");
    await commitOrderStock(o.id); // de novo, de propósito
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(3);
    const res2 = await patch(o.id, { status: "RETIRADO" });
    expect(res2.status).toBe(200);
    const logs = await prisma.orderStatusLog.findMany({ where: { orderId: o.id }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => [l.fromStatus, l.toStatus, l.changedBy])).toEqual([[null, "PENDING", ADMIN], ["PENDING", "CONFIRMED", ADMIN], ["CONFIRMED", "RETIRADO", ADMIN]]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).deliveredAt).not.toBeNull();
    // Transição fora da regra é recusada
    expect((await patch(o.id, { status: "SHIPPED" })).status).toBe(400);
  });

  it("cancelar devolve o estoque uma vez só e grava o estorno; venda paga pede estorno manual do dinheiro", async () => {
    const s = await shirt({ M: 3, G: 1 });
    const o = await createManualOrder(input({ status: "RETIRADO", lines: [{ productId: s.id, quantity: 2, attributes: M }, { productId: s.id, quantity: 1, attributes: G }] }), ADMIN);
    expect(await variantStock(s.id, M)).toEqual({ variant: 1, total: 1 });

    const res = await patch(o.id, { status: "CANCELLED", cancelReason: "Cliente desistiu" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.manualRefund).toBe(true);
    expect(await variantStock(s.id, M)).toEqual({ variant: 3, total: 4 });
    expect(await variantStock(s.id, G)).toEqual({ variant: 1, total: 4 });

    // Repetições não repõem de novo
    await releaseOrderStock(o.id);
    expect((await cancelOrder(o.id, { by: "admin" })).already).toBe(true);
    expect((await patch(o.id, { status: "CANCELLED" })).status).toBe(400);
    expect(await variantStock(s.id, M)).toEqual({ variant: 3, total: 4 });

    const moves = await prisma.stockMovement.findMany({ where: { orderId: o.id }, orderBy: [{ reason: "asc" }, { variantKey: "asc" }] });
    expect(moves.map((m) => [m.reason, m.variantLabel, m.quantity])).toEqual([
      [MOVEMENT_REVERSAL, "G / Preta", 1], [MOVEMENT_REVERSAL, "M / Preta", 2],
      [MOVEMENT_SALE, "G / Preta", -1], [MOVEMENT_SALE, "M / Preta", -2],
    ]);
    expect(moves.filter((m) => m.reason === MOVEMENT_REVERSAL).every((m) => m.createdBy === ADMIN)).toBe(true);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(order.opsAlert).toMatch(/estorno MANUAL/);
    expect((await prisma.orderStatusLog.findMany({ where: { orderId: o.id } })).at(-1)).toMatchObject({ fromStatus: "RETIRADO", toStatus: "CANCELLED", note: "Cliente desistiu" });
  });

  it("cliente do site não consegue cancelar um pedido manual", async () => {
    const c = await cap(5);
    const o = await createManualOrder(input({ lines: [{ productId: c.id, quantity: 1 }] }), ADMIN);
    const r = await cancelOrder(o.id, { by: "customer" });
    expect(r.ok).toBe(false);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("CONFIRMED");
  });

  // ───────────── Rota HTTP ─────────────

  it("POST /api/admin/pedidos-manuais: cria, ignora preço vindo da tela e responde erro claro sem estoque", async () => {
    const c = await cap(1);
    const req = (b: unknown) => new NextRequest("http://localhost/api/admin/pedidos-manuais", { method: "POST", body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
    const ok = await manualRoute.POST(req({ status: "RETIRADO", channel: "WHATSAPP", lines: [{ productId: c.id, quantity: 1, price: 0.01 }], total: 0.01 }));
    expect(ok.status).toBe(201);
    expect((await ok.json()).total).toBe(39.9);
    const out = await manualRoute.POST(req({ status: "RETIRADO", channel: "WHATSAPP", lines: [{ productId: c.id, quantity: 1 }] }));
    expect(out.status).toBe(409);
    expect((await out.json()).error).toMatch(/sem estoque/);
    expect((await manualRoute.POST(req({ lines: [] }))).status).toBe(400);
  });

  it("POST /api/admin/pedidos-manuais exige admin logado", async () => {
    const { auth } = await import("@/lib/auth");
    vi.mocked(auth).mockResolvedValueOnce(null as never);
    const res = await manualRoute.POST(new NextRequest("http://localhost/api/admin/pedidos-manuais", { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
  });
});

// ───────────── Regressão: pedidos do site continuam iguais ─────────────

describe.skipIf(!HAS_TEST_DB)("regressão — pedidos do site", () => {
  beforeEach(async () => { await wipe(); await seed(); });
  afterAll(async () => { await prisma.$disconnect(); });

  async function siteOrder(productId: string, attrs: Record<string, string> | null, quantity: number, status = "PENDING") {
    return prisma.order.create({
      data: {
        orderNumber: `PDTEST${Math.random().toString().slice(2, 8)}`, customerName: "Cliente Site", customerPhone: "11999999999", subtotal: 59.9 * quantity, total: 59.9 * quantity, status,
        items: { create: [{ productId, quantity, price: 59.9, size: attrs?.Tamanho ?? null, color: attrs?.Cor ?? null, selectedAttributes: attrs ? JSON.stringify(attrs) : null }] },
      },
    });
  }

  it("checkout do WhatsApp (POST /api/orders) cria pedido SITE sem baixar estoque", async () => {
    const s = await shirt({ M: 2, G: 2 });
    const res = await siteOrdersRoute.POST(new NextRequest("http://localhost/api/orders", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerName: "Maria", customerPhone: "11999990000", items: [{ productId: s.id, quantity: 1, selectedAttributes: M }] }),
    }));
    expect(res.status).toBe(201);
    const created = await res.json();
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id } });
    expect(order).toMatchObject({ origin: "SITE", salesChannel: null, manualDiscount: 0, stockDecrementedAt: null, status: "PENDING", total: 59.9 });
    expect(await variantStock(s.id, M)).toEqual({ variant: 2, total: 4 });
  });

  it("confirmação do pagamento (admin) baixa uma vez só e não grava histórico de estoque manual", async () => {
    const s = await shirt({ M: 2, G: 2 });
    const o = await siteOrder(s.id, M, 1);
    expect((await patch(o.id, { status: "CONFIRMED" })).status).toBe(200);
    await commitOrderStock(o.id);
    expect(await variantStock(s.id, M)).toEqual({ variant: 1, total: 3 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).paymentMethod).toBeNull(); // site: sem mudança
    expect(await prisma.stockMovement.count()).toBe(0);
    // Agora toda mudança de situação feita no admin fica no histórico
    expect(await prisma.orderStatusLog.count({ where: { orderId: o.id } })).toBe(1);
  });

  it("baixa do site continua NÃO bloqueando (pago sem estoque vira alerta, como antes)", async () => {
    const s = await shirt({ M: 0, G: 1 });
    const o = await siteOrder(s.id, M, 1, "CONFIRMED");
    await commitOrderStock(o.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).opsAlert).toMatch(/VENDIDO SEM ESTOQUE/);
    expect(await variantStock(s.id, M)).toEqual({ variant: 0, total: 1 });
  });

  it("cancelamento do site devolve o estoque uma vez e não grava histórico manual", async () => {
    const s = await shirt({ M: 2, G: 2 });
    const o = await siteOrder(s.id, M, 2, "CONFIRMED");
    await commitOrderStock(o.id);
    expect(await variantStock(s.id, M)).toEqual({ variant: 0, total: 2 });
    const r = await cancelOrder(o.id, { by: "admin" });
    expect(r.ok).toBe(true);
    await releaseOrderStock(o.id);
    expect(await variantStock(s.id, M)).toEqual({ variant: 2, total: 4 });
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it("venda manual e confirmação do site ao mesmo tempo, nos mesmos produtos em ordem inversa: estoque fecha certo", async () => {
    const a = await cap(50);
    const b = await cap(50);
    let manualOk = 0;
    for (let round = 0; round < 5; round++) {
      const site = await prisma.order.create({
        data: {
          orderNumber: `PDMIX${round}${Math.random().toString().slice(2, 6)}`, customerName: "Site", customerPhone: "1", subtotal: 2, total: 2, status: "CONFIRMED",
          items: { create: [{ productId: b.id, quantity: 1, price: 1 }, { productId: a.id, quantity: 1, price: 1 }] },
        },
      });
      const [m] = await Promise.allSettled([
        createManualOrder(input({ lines: [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }] }), ADMIN),
        commitOrderStock(site.id),
      ]);
      if (m.status === "fulfilled") manualOk++;
    }
    expect(manualOk).toBe(5);
    // 5 vendas manuais + 5 do site, 1 unidade de cada produto em cada
    expect((await prisma.product.findUniqueOrThrow({ where: { id: a.id } })).stock).toBe(40);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: b.id } })).stock).toBe(40);
  });

  it("pedido do site entregue continua sem poder ser cancelado (vai para Devoluções)", async () => {
    const c = await cap(3);
    const o = await siteOrder(c.id, null, 1, "DELIVERED");
    expect((await patch(o.id, { status: "CANCELLED" })).status).toBe(400);
    expect((await cancelOrder(o.id, { by: "admin" })).ok).toBe(false);
    const shipped = await siteOrder(c.id, null, 1, "SHIPPED");
    expect((await patch(shipped.id, { status: "CANCELLED" })).status).toBe(400);
  });

  it("cliente do site ainda cancela o próprio pedido pago (regra anterior)", async () => {
    const c = await cap(3);
    const o = await siteOrder(c.id, null, 1, "CONFIRMED");
    await commitOrderStock(o.id);
    const r = await cancelOrder(o.id, { by: "customer" });
    expect(r.ok).toBe(true);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: c.id } })).stock).toBe(3);
  });
});
