/**
 * Pedidos manuais — vendas feitas fora do site (balcão, Instagram, WhatsApp) registradas pelo dono.
 *
 * Usa as mesmas tabelas do site (Order/OrderItem, origin = "MANUAL"), mas NÃO passa pelo checkout:
 * sem gateway, cupom, cashback, Pixel ou etiqueta. Diferenças de propósito em relação ao site:
 *
 *  - Estoque é baixado NA CRIAÇÃO (a peça fica reservada mesmo com pagamento pendente) e de forma
 *    ESTRITA: falta de estoque bloqueia o pedido (o site só alerta, porque o cliente já pagou).
 *  - Pedido, itens, cadastro do cliente, baixa, histórico de estoque e de status são gravados numa
 *    única transação, com as linhas dos produtos travadas (SELECT … FOR UPDATE): duas vendas
 *    simultâneas da última peça → uma passa, a outra recebe "sem estoque".
 *  - `stockDecrementedAt` já nasce preenchido, então os caminhos existentes (confirmar pagamento,
 *    cancelar) reconhecem a baixa: confirmar não baixa de novo, cancelar devolve uma vez só.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { applyFlashSales } from "@/lib/flashSales";
import { normalizeVariantStock, getProductAttributes } from "@/lib/variantUtils";
import { generateOrderNumber } from "@/lib/utils";
import {
  attrsKey, attrsLabel, brDate, computeManualTotals, dateOnlyToInstant, generateInternalCode, MANUAL_PAYMENT_FALLBACK, mergeLines, normalizeCode,
  parseScannedValue, todayBRT, UNIDENTIFIED_CUSTOMER, type ManualOrderInput,
} from "@/lib/manualOrderCalc";

export class ManualOrderError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const MOVEMENT_SALE = "PEDIDO_MANUAL";
export const MOVEMENT_REVERSAL = "ESTORNO_PEDIDO_MANUAL";

const onlyDigits = (s: string | null | undefined) => (s || "").replace(/\D/g, "");

function parseVariants(variantStock: string | null) {
  let raw: unknown[] = [];
  try { const p = JSON.parse(variantStock || "[]"); raw = Array.isArray(p) ? p : []; } catch { raw = []; }
  return normalizeVariantStock(raw);
}

/** Registro de mudança de situação. Nunca derruba quem chamou (é histórico, não regra). */
export async function logStatusChange(
  orderId: string,
  fromStatus: string | null,
  toStatus: string,
  changedBy: string | null,
  note?: string | null,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<void> {
  await db.orderStatusLog
    .create({ data: { orderId, fromStatus, toStatus, changedBy: changedBy || "sistema", note: note ?? null } })
    .catch((e: unknown) => console.error("[STATUS LOG]", e));
}

export interface CreatedManualOrder {
  id: string;
  orderNumber: string;
  total: number;
  status: string;
  /** Pedido já existia (mesmo requestId): nada foi gravado de novo */
  duplicate: boolean;
}

/**
 * Cria o pedido manual. Preços vêm do cadastro (com promoção relâmpago, como no site); a tela
 * só informa produto, variação e quantidade.
 */
export async function createManualOrder(input: ManualOrderInput, actor: string): Promise<CreatedManualOrder> {
  if (input.requestId) {
    const existing = await prisma.order.findUnique({ where: { manualRequestId: input.requestId }, select: { id: true, orderNumber: true, total: true, status: true } });
    if (existing) return { ...existing, duplicate: true };
  }

  const lines = mergeLines(input.lines);
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const products = await applyFlashSales(await prisma.product.findMany({ where: { id: { in: productIds } } }));
  const byId = new Map(products.map((p) => [p.id, p]));

  // Validação de cadastro (fora da trava): produto existe, está ativo e a variação é dele
  const priced = lines.map((l) => {
    const p = byId.get(l.productId);
    if (!p) throw new ManualOrderError("Um dos produtos não existe mais. Remova-o e adicione de novo.");
    if (!p.active) throw new ManualOrderError(`"${p.name}" está inativo e não pode ser vendido.`);
    const variants = parseVariants(p.variantStock);
    const key = attrsKey(l.attributes);
    let attributes: Record<string, string> = {};
    if (variants.length > 0) {
      const hit = variants.find((v) => attrsKey(v.attributes) === key);
      if (!key) throw new ManualOrderError(`Escolha a variação de "${p.name}" (tamanho, cor…).`);
      if (!hit) throw new ManualOrderError(`A variação ${attrsLabel(l.attributes)} não existe em "${p.name}".`);
      attributes = hit.attributes;
    } else if (key) {
      // Produto sem grade de estoque, mas com atributos descritivos: os valores precisam ser do cadastro
      const defs = getProductAttributes(p);
      for (const [name, value] of Object.entries(l.attributes!)) {
        if (!value) continue;
        const def = defs.find((d) => d.name === name);
        if (!def || !def.values.includes(value)) throw new ManualOrderError(`A opção ${name}: ${value} não existe em "${p.name}".`);
      }
      attributes = Object.fromEntries(Object.entries(l.attributes!).filter(([, v]) => v));
    }
    if (!(p.price > 0)) throw new ManualOrderError(`"${p.name}" está sem preço cadastrado.`);
    return { line: l, product: p, attributes, key: attrsKey(attributes), unitPrice: Math.round(p.price * 100) / 100, hasVariants: variants.length > 0 };
  });

  const totals = computeManualTotals(priced.map((x) => ({ unitPrice: x.unitPrice, quantity: x.line.quantity })), input.discount, input.shipping);

  // Cliente: cópia dos dados vai no pedido (histórico não muda se o cadastro mudar depois)
  let snapshot = { name: UNIDENTIFIED_CUSTOMER, phone: "", email: null as string | null, cpfCnpj: null as string | null, address: null as string | null, streetNumber: null as string | null, neighborhood: null as string | null, city: null as string | null, state: null as string | null, zipCode: null as string | null };
  let storeCustomerId: string | null = null;
  if (input.customer.mode === "existing") {
    const c = await prisma.storeCustomer.findUnique({ where: { id: input.customer.id } });
    if (!c) throw new ManualOrderError("Cliente não encontrado. Busque de novo ou cadastre.");
    storeCustomerId = c.id;
    snapshot = { name: c.name, phone: c.phone || "", email: c.email, cpfCnpj: c.cpfCnpj, address: c.street, streetNumber: c.number, neighborhood: c.neighborhood, city: c.city, state: c.state, zipCode: c.zipCode };
  } else if (input.customer.mode === "new") {
    const c = input.customer;
    snapshot = { ...snapshot, name: c.name, phone: c.phone || "", email: c.email || null, cpfCnpj: c.cpfCnpj || null };
  }

  const delivered = input.status === "RETIRADO";
  const now = new Date();
  // Data da venda (pode ser retroativa): vira a data do pedido em relatórios, número e Bling
  const saleAt = dateOnlyToInstant(input.saleDate, now);
  const backdated = input.saleDate !== todayBRT(now);
  const paidAt = input.status === "PENDING" || !input.paidDate ? null : dateOnlyToInstant(input.paidDate, now);
  const createNote = [
    "Pedido manual criado",
    backdated ? `data da venda informada: ${brDate(input.saleDate)}` : null,
    input.paidDate && input.paidDate !== input.saleDate ? `pagamento em ${brDate(input.paidDate)}` : null,
  ].filter(Boolean).join(" · ");

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const order = await prisma.$transaction(
        async (tx) => {
          // 1) Trava as linhas dos produtos (sempre na mesma ordem: evita deadlock entre duas vendas)
          const locked = await tx.$queryRaw<{ id: string; name: string; active: number | boolean; stock: number; variantStock: string | null }[]>`
            SELECT id, name, active, stock, variantStock FROM Product WHERE id IN (${Prisma.join([...productIds].sort())}) ORDER BY id FOR UPDATE`;
          const lockedById = new Map(locked.map((r) => [r.id, r]));

          // 2) Confere e baixa o estoque com os valores travados (não os lidos antes)
          const movements: Prisma.StockMovementCreateManyInput[] = [];
          for (const pid of [...productIds].sort()) {
            const row = lockedById.get(pid);
            if (!row || !row.active) throw new ManualOrderError(`"${byId.get(pid)?.name ?? "Produto"}" ficou indisponível. Atualize e tente de novo.`, 409);
            const mine = priced.filter((x) => x.product.id === pid);
            const variants = parseVariants(row.variantStock);
            if (variants.length > 0) {
              for (const x of mine) {
                const i = variants.findIndex((v) => attrsKey(v.attributes) === x.key);
                if (i < 0) throw new ManualOrderError(`A variação ${attrsLabel(x.attributes)} de "${row.name}" foi removida do cadastro.`, 409);
                const before = Number(variants[i].stock) || 0;
                if (before < x.line.quantity) throw new ManualOrderError(stockMessage(row.name, x.attributes, before), 409);
                variants[i] = { ...variants[i], stock: before - x.line.quantity };
                movements.push({ productId: pid, variantKey: x.key, variantLabel: attrsLabel(x.attributes) || null, quantity: -x.line.quantity, stockBefore: before, stockAfter: before - x.line.quantity, reason: MOVEMENT_SALE, createdBy: actor });
              }
              const total = variants.reduce((s, v) => s + (Number(v.stock) || 0), 0);
              await tx.product.update({ where: { id: pid }, data: { variantStock: JSON.stringify(variants), stock: total } });
            } else {
              let stock = Number(row.stock) || 0;
              for (const x of mine) {
                if (stock < x.line.quantity) throw new ManualOrderError(stockMessage(row.name, x.attributes, stock), 409);
                movements.push({ productId: pid, variantKey: x.key, variantLabel: attrsLabel(x.attributes) || null, quantity: -x.line.quantity, stockBefore: stock, stockAfter: stock - x.line.quantity, reason: MOVEMENT_SALE, createdBy: actor });
                stock -= x.line.quantity;
              }
              await tx.product.update({ where: { id: pid }, data: { stock } });
            }
          }

          // 3) Cadastro novo do cliente (junto com a venda: sem venda, sem cadastro solto)
          let customerId = storeCustomerId;
          if (input.customer.mode === "new") {
            const c = input.customer;
            const created = await tx.storeCustomer.create({
              data: { name: c.name, phone: c.phone || null, phoneDigits: onlyDigits(c.phone) || null, email: c.email || null, cpfCnpj: c.cpfCnpj || null, source: input.channel, createdBy: actor },
            });
            customerId = created.id;
          }

          // 4) Pedido + itens (preço praticado fica gravado no item)
          const created = await tx.order.create({
            data: {
              orderNumber: generateOrderNumber(saleAt),
              createdAt: saleAt,
              origin: "MANUAL",
              salesChannel: input.channel,
              manualRequestId: input.requestId,
              createdBy: actor,
              storeCustomerId: customerId,
              customerName: snapshot.name,
              customerPhone: snapshot.phone,
              customerEmail: snapshot.email,
              cpfCnpj: snapshot.cpfCnpj,
              address: snapshot.address,
              streetNumber: snapshot.streetNumber,
              neighborhood: snapshot.neighborhood,
              city: snapshot.city,
              state: snapshot.state,
              zipCode: snapshot.zipCode,
              subtotal: totals.subtotal,
              shippingCost: totals.shipping,
              // "retirada"/"local" nunca geram etiqueta do Melhor Envio
              shippingMethod: totals.shipping > 0 ? "local" : "retirada",
              manualDiscount: totals.discount,
              total: totals.total,
              status: input.status,
              paymentMethod: input.status === "PENDING" ? null : input.paymentMethod ?? MANUAL_PAYMENT_FALLBACK,
              paidAt,
              notes: input.notes,
              stockDecrementedAt: now,
              deliveredAt: delivered ? saleAt : null,
              adminSeenAt: now, // quem registrou já viu: não entra no aviso de "novos pedidos"
              items: {
                create: priced.map((x) => ({
                  productId: x.product.id,
                  quantity: x.line.quantity,
                  price: x.unitPrice,
                  size: x.attributes["Tamanho"] ?? null,
                  color: x.attributes["Cor"] ?? null,
                  selectedAttributes: x.key ? JSON.stringify(x.attributes) : null,
                  blingProdutoId: x.product.blingProdutoId || null,
                })),
              },
            },
            select: { id: true, orderNumber: true, total: true, status: true },
          });

          // 5) Histórico: estoque e situação, ligados ao pedido
          await tx.stockMovement.createMany({ data: movements.map((m) => ({ ...m, orderId: created.id })) });
          await tx.orderStatusLog.create({ data: { orderId: created.id, fromStatus: null, toStatus: input.status, changedBy: actor, note: createNote } });
          return created;
        },
        { timeout: 20000, maxWait: 10000 }
      );
      return { ...order, duplicate: false };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const target = String((e.meta as { target?: unknown } | undefined)?.target ?? "");
        if (target.includes("manualRequestId") && input.requestId) {
          // Mesmo pedido enviado duas vezes ao mesmo tempo: o outro envio gravou primeiro
          const existing = await prisma.order.findUnique({ where: { manualRequestId: input.requestId }, select: { id: true, orderNumber: true, total: true, status: true } });
          if (existing) return { ...existing, duplicate: true };
        }
        if (target.includes("orderNumber")) continue; // número sorteado repetiu: tenta outro
      }
      // Deadlock com outra baixa de estoque (ex.: confirmação de pagamento do site no mesmo instante):
      // o MySQL desfaz esta transação inteira; basta tentar de novo
      if (isDeadlock(e) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
        continue;
      }
      throw e;
    }
  }
  throw new ManualOrderError("Não foi possível gerar o número do pedido. Tente de novo.", 500);
}

function isDeadlock(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /deadlock|1213|lock wait timeout|1205/i.test(msg);
}

function stockMessage(name: string, attrs: Record<string, string>, available: number): string {
  const label = `"${name}"${attrsLabel(attrs) ? ` (${attrsLabel(attrs)})` : ""}`;
  return available <= 0 ? `${label} está sem estoque.` : `Só ${available === 1 ? "há 1 unidade" : `há ${available} unidades`} de ${label} em estoque.`;
}

// ───────────────────────────── Produtos: busca e leitura de código ─────────────────────────────

export interface SellableVariant {
  attributes: Record<string, string>;
  label: string;
  stock: number;
}

export interface SellableProduct {
  id: string;
  name: string;
  slug: string;
  image: string | null;
  category: string | null;
  price: number;
  /** Preço cheio, quando há promoção relâmpago */
  regularPrice: number | null;
  stock: number;
  /** Atributos (Tamanho, Cor…) na ordem de exibição */
  attributes: { name: string; values: string[] }[];
  /** Grade com estoque; vazio = produto sem variação (estoque em `stock`) */
  variants: SellableVariant[];
}

type ProductRow = Prisma.ProductGetPayload<{ include: { category: { select: { name: true } } } }>;

async function toSellable(rows: ProductRow[]): Promise<SellableProduct[]> {
  const withSale = await applyFlashSales(rows);
  return withSale.map((p) => {
    let images: string[] = [];
    try { const parsed = JSON.parse(p.images || "[]"); images = Array.isArray(parsed) ? parsed : []; } catch { images = []; }
    const variants = parseVariants(p.variantStock).map((v) => ({ attributes: v.attributes, label: attrsLabel(v.attributes), stock: Number(v.stock) || 0 }));
    const original = rows.find((r) => r.id === p.id)!;
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      image: images[0] ?? null,
      category: original.category?.name ?? null,
      price: Math.round(p.price * 100) / 100,
      regularPrice: p.price < original.price ? original.price : null,
      stock: Number(p.stock) || 0,
      attributes: getProductAttributes(p),
      variants,
    };
  });
}

/** Busca para o pedido manual: só produtos ativos, por nome, código (slug), categoria ou código de etiqueta. */
export async function searchSellableProducts(q: string, limit = 20): Promise<SellableProduct[]> {
  const term = q.trim().slice(0, 100);
  const codeHits = term
    ? await prisma.productCode.findMany({ where: { code: normalizeCode(term) }, select: { productId: true }, take: 5 })
    : [];
  const rows = await prisma.product.findMany({
    where: {
      active: true,
      ...(term
        ? {
            OR: [
              { name: { contains: term } },
              { slug: { contains: term.toLowerCase() } },
              { category: { name: { contains: term } } },
              ...(codeHits.length ? [{ id: { in: codeHits.map((c) => c.productId) } }] : []),
            ],
          }
        : {}),
    },
    include: { category: { select: { name: true } } },
    orderBy: [{ stock: "desc" }, { name: "asc" }],
    take: Math.min(Math.max(limit, 1), 50),
  });
  return toSellable(rows);
}

export type ResolveResult =
  | { ok: true; product: SellableProduct; attributes: Record<string, string> | null }
  | { ok: false; message: string };

/**
 * Valor lido pelo leitor/câmera → produto (+ variação, quando o código é de uma variação).
 * Aceita código interno da etiqueta, EAN cadastrado e o link da página do produto.
 */
export async function resolveScannedValue(raw: string): Promise<ResolveResult> {
  const parsed = parseScannedValue(raw);
  if (!parsed) return { ok: false, message: "Código vazio. Tente de novo." };

  let productId: string | null = null;
  let attributes: Record<string, string> | null = null;
  if ("slug" in parsed) {
    const p = await prisma.product.findUnique({ where: { slug: parsed.slug }, select: { id: true } });
    productId = p?.id ?? null;
  } else {
    const c = await prisma.productCode.findUnique({ where: { code: parsed.code } });
    if (c) {
      productId = c.productId;
      try { const a = JSON.parse(c.attributes || "{}"); attributes = a && typeof a === "object" && Object.keys(a).length ? a : null; } catch { attributes = null; }
    } else {
      // Sem etiqueta: talvez tenham digitado o código do produto (slug)
      const p = await prisma.product.findUnique({ where: { slug: parsed.code.toLowerCase() }, select: { id: true } });
      productId = p?.id ?? null;
    }
  }
  if (!productId) return { ok: false, message: "Código não encontrado. Confira a etiqueta ou pesquise pelo nome." };

  const row = await prisma.product.findUnique({ where: { id: productId }, include: { category: { select: { name: true } } } });
  if (!row) return { ok: false, message: "Código não encontrado. Confira a etiqueta ou pesquise pelo nome." };
  if (!row.active) return { ok: false, message: `"${row.name}" está inativo e não pode ser vendido.` };
  const [product] = await toSellable([row]);

  if (attributes && product.variants.length > 0) {
    const v = product.variants.find((x) => attrsKey(x.attributes) === attrsKey(attributes));
    if (!v) return { ok: false, message: `A variação ${attrsLabel(attributes)} desta etiqueta não existe mais em "${row.name}". Escolha a variação à mão.` };
  }
  return { ok: true, product, attributes };
}

/**
 * Garante um código interno (etiqueta) para cada variação atual do produto. Não apaga códigos
 * antigos: etiquetas já impressas continuam funcionando enquanto a variação existir.
 */
export async function ensureProductCodes(productId: string) {
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true, slug: true, price: true, variantStock: true } });
  if (!product) return null;
  const variants = parseVariants(product.variantStock);
  const wanted = variants.length > 0 ? variants.map((v) => v.attributes) : [{}];
  const existing = await prisma.productCode.findMany({ where: { productId, type: "INTERNAL" } });
  for (const attrs of wanted) {
    const key = attrsKey(attrs);
    if (existing.some((c) => c.variantKey === key)) continue;
    for (let i = 0; i < 5; i++) {
      try {
        const created = await prisma.productCode.create({ data: { code: generateInternalCode(), productId, variantKey: key, attributes: JSON.stringify(attrs), type: "INTERNAL" } });
        existing.push(created);
        break;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
        throw e;
      }
    }
  }
  const currentKeys = new Set(wanted.map(attrsKey));
  const all = await prisma.productCode.findMany({ where: { productId }, orderBy: { createdAt: "asc" } });
  return {
    product: { id: product.id, name: product.name, slug: product.slug, price: product.price },
    codes: all.map((c) => ({ id: c.id, code: c.code, type: c.type, variantKey: c.variantKey, label: attrsLabel(safeAttrs(c.attributes)), current: currentKeys.has(c.variantKey) })),
    variants: wanted.map((a) => ({ key: attrsKey(a), label: attrsLabel(a), attributes: a })),
  };
}

function safeAttrs(s: string): Record<string, string> {
  try { const a = JSON.parse(s || "{}"); return a && typeof a === "object" ? a : {}; } catch { return {}; }
}

/** Liga um código de barras do fornecedor (EAN) a uma variação. */
export async function addSupplierCode(productId: string, rawCode: string, attributes: Record<string, string>) {
  const code = normalizeCode(rawCode);
  if (!/^[0-9A-Z._-]{4,64}$/.test(code)) throw new ManualOrderError("Código inválido (use só letras, números, ponto, traço ou sublinhado).");
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { variantStock: true } });
  if (!product) throw new ManualOrderError("Produto não encontrado.", 404);
  const variants = parseVariants(product.variantStock);
  const key = attrsKey(attributes);
  if (variants.length > 0 && !variants.some((v) => attrsKey(v.attributes) === key)) throw new ManualOrderError("Escolha uma variação existente do produto.");
  if (variants.length === 0 && key) throw new ManualOrderError("Este produto não tem variações.");
  try {
    return await prisma.productCode.create({ data: { code, productId, variantKey: key, attributes: JSON.stringify(key ? attributes : {}), type: "EAN" } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ManualOrderError("Este código já está ligado a outro produto/variação.", 409);
    throw e;
  }
}

// ───────────────────────────── Clientes da loja ─────────────────────────────

export async function searchStoreCustomers(q: string) {
  const term = q.trim().slice(0, 100);
  if (term.length < 2) return [];
  const digits = onlyDigits(term);
  return prisma.storeCustomer.findMany({
    where: {
      OR: [
        { name: { contains: term } },
        { email: { contains: term.toLowerCase() } },
        ...(digits.length >= 3 ? [{ phoneDigits: { contains: digits } }, { cpfCnpj: { contains: digits } }] : []),
      ],
    },
    select: { id: true, name: true, phone: true, email: true, cpfCnpj: true, city: true, _count: { select: { orders: true } } },
    orderBy: { updatedAt: "desc" },
    take: 10,
  });
}

export { onlyDigits };
