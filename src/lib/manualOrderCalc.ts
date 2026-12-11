/**
 * Pedido manual — regras puras (sem banco): validação da entrada, cálculo dos totais e leitura
 * dos códigos. Usadas pelo servidor (que sempre recalcula) e pela tela (só para mostrar o resumo).
 *
 * Dinheiro é calculado em CENTAVOS inteiros e só vira reais no fim, para não acumular erro de
 * ponto flutuante (0,1 + 0,2).
 */

export const MANUAL_CHANNELS = ["BALCAO", "INSTAGRAM", "WHATSAPP", "OUTRO"] as const;
export type ManualChannel = (typeof MANUAL_CHANNELS)[number];
export const CHANNEL_LABEL: Record<ManualChannel, string> = {
  BALCAO: "Balcão / loja física",
  INSTAGRAM: "Instagram",
  WHATSAPP: "WhatsApp",
  OUTRO: "Outro",
};

/** Situação inicial do pedido manual (status já existentes — nada de status novo). */
export const MANUAL_INITIAL_STATUS = ["PENDING", "CONFIRMED", "RETIRADO"] as const;
export type ManualInitialStatus = (typeof MANUAL_INITIAL_STATUS)[number];

export const UNIDENTIFIED_CUSTOMER = "Consumidor não identificado";

/** Formas de pagamento do pedido manual — só registro, nenhuma cobrança é feita. */
export const MANUAL_PAYMENT_METHODS = ["Pix", "Dinheiro", "Cartão de crédito", "Cartão de débito", "Transferência", "Outro"] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];
/** Usado quando a forma não foi informada (pedidos antigos ou confirmados sem escolher) */
export const MANUAL_PAYMENT_FALLBACK = "Pagamento manual";

/** Até quantos dias para trás a data da venda/pagamento pode ser lançada */
export const MAX_BACKDATE_DAYS = 90;

/** Hoje no fuso da loja (Brasília), em AAAA-MM-DD. */
export function todayBRT(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Diferença em dias entre duas datas AAAA-MM-DD (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** AAAA-MM-DD válida (existe no calendário)? */
export function isDateOnly(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Data informada → instante gravado. Hoje = agora (hora real). Dia anterior = meio-dia de Brasília,
 * para o pedido cair no dia certo em qualquer relatório (que agrupa no fuso -03:00).
 */
export function dateOnlyToInstant(day: string, now: Date = new Date()): Date {
  return day === todayBRT(now) ? now : new Date(`${day}T12:00:00-03:00`);
}

/** Data mais antiga aceita (AAAA-MM-DD): hoje − MAX_BACKDATE_DAYS, no fuso da loja. */
export function minManualDate(now: Date = new Date()): string {
  const d = new Date(`${todayBRT(now)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - MAX_BACKDATE_DAYS);
  return d.toISOString().slice(0, 10);
}

/** Formata AAAA-MM-DD como DD/MM/AAAA */
export const brDate = (day: string) => day.split("-").reverse().join("/");

/** Valida uma data informada pelo lojista: não pode ser futura nem passar de MAX_BACKDATE_DAYS. */
export function checkManualDate(day: string, label: string, now: Date = new Date()): string | null {
  const diff = daysBetween(day, todayBRT(now));
  if (diff < 0) return `${label} não pode ser no futuro.`;
  if (diff > MAX_BACKDATE_DAYS) return `${label} pode ser de até ${MAX_BACKDATE_DAYS} dias atrás.`;
  return null;
}

export const MAX_LINES = 50;
export const MAX_QUANTITY = 999;
export const MAX_SHIPPING = 10000;

export interface ManualLineInput {
  productId: string;
  quantity: number;
  /** Atributos da variação ({"Tamanho":"M","Cor":"Preta"}); vazio/ausente em produto sem variação */
  attributes?: Record<string, string>;
}

export type ManualCustomerInput =
  | { mode: "none" }
  | { mode: "existing"; id: string }
  | { mode: "new"; name: string; phone?: string; email?: string; cpfCnpj?: string };

export interface ManualDiscountInput {
  type: "VALUE" | "PERCENT";
  value: number;
}

export interface ManualOrderInput {
  lines: ManualLineInput[];
  customer: ManualCustomerInput;
  status: ManualInitialStatus;
  channel: ManualChannel;
  discount: ManualDiscountInput | null;
  shipping: number;
  notes: string | null;
  /** Chave gerada pela tela a cada pedido: clique duplo / reenvio não cria dois pedidos */
  requestId: string | null;
  /** Data da venda (AAAA-MM-DD, fuso de Brasília). Vira a data do pedido nos relatórios. */
  saleDate: string;
  /** Data do pagamento (AAAA-MM-DD) — só informativa; null em pedido aguardando pagamento */
  paidDate: string | null;
  /** Forma de pagamento informada (só registro); null em pedido aguardando pagamento */
  paymentMethod: ManualPaymentMethod | null;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Chave estável da variação (mesma regra de variantKey em variantUtils). */
export function attrsKey(attrs: Record<string, string> | undefined | null): string {
  if (!attrs) return "";
  const entries = Object.entries(attrs).filter(([, v]) => v);
  if (entries.length === 0) return "";
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b))));
}

export function attrsLabel(attrs: Record<string, string> | undefined | null): string {
  if (!attrs) return "";
  return Object.values(attrs).filter(Boolean).join(" / ");
}

/**
 * Valida e normaliza o corpo da requisição. Nunca confia em preço/total vindos da tela:
 * eles nem são lidos. Retorna a mensagem de erro (para o lojista) ou a entrada limpa.
 */
export function parseManualOrderInput(body: unknown, now: Date = new Date()): ManualOrderInput | { error: string } {
  if (!body || typeof body !== "object") return { error: "Requisição inválida" };
  const b = body as Record<string, unknown>;

  if (!Array.isArray(b.lines) || b.lines.length === 0) return { error: "Adicione pelo menos um produto." };
  if (b.lines.length > MAX_LINES) return { error: `No máximo ${MAX_LINES} itens por pedido.` };
  const lines: ManualLineInput[] = [];
  for (const raw of b.lines) {
    if (!raw || typeof raw !== "object") return { error: "Item inválido" };
    const l = raw as Record<string, unknown>;
    if (typeof l.productId !== "string" || !l.productId || l.productId.length > 64) return { error: "Item inválido" };
    if (typeof l.quantity !== "number" || !Number.isInteger(l.quantity) || l.quantity < 1) {
      return { error: "A quantidade de cada item precisa ser um número inteiro maior que zero." };
    }
    if (l.quantity > MAX_QUANTITY) return { error: `Quantidade máxima por item: ${MAX_QUANTITY}.` };
    let attributes: Record<string, string> | undefined;
    if (l.attributes != null) {
      if (typeof l.attributes !== "object" || Array.isArray(l.attributes)) return { error: "Variação inválida" };
      const entries = Object.entries(l.attributes as Record<string, unknown>);
      if (entries.length > 10 || entries.some(([k, v]) => typeof v !== "string" || k.length > 50 || (v as string).length > 100)) {
        return { error: "Variação inválida" };
      }
      attributes = Object.fromEntries(entries) as Record<string, string>;
    }
    lines.push({ productId: l.productId, quantity: l.quantity, attributes });
  }

  let customer: ManualCustomerInput;
  const c = (b.customer && typeof b.customer === "object" ? b.customer : { mode: "none" }) as Record<string, unknown>;
  if (c.mode === "existing") {
    if (typeof c.id !== "string" || !c.id) return { error: "Cliente inválido" };
    customer = { mode: "existing", id: c.id };
  } else if (c.mode === "new") {
    const name = str(c.name, 120);
    if (name.length < 2) return { error: "Informe o nome do cliente (ou venda sem identificar)." };
    const phone = str(c.phone, 30);
    if (phone && phone.replace(/\D/g, "").length < 8) return { error: "Telefone do cliente inválido." };
    const email = str(c.email, 191).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "E-mail do cliente inválido." };
    const cpfCnpj = str(c.cpfCnpj, 20).replace(/\D/g, "");
    if (cpfCnpj && cpfCnpj.length !== 11 && cpfCnpj.length !== 14) return { error: "CPF/CNPJ do cliente inválido." };
    customer = { mode: "new", name, phone: phone || undefined, email: email || undefined, cpfCnpj: cpfCnpj || undefined };
  } else {
    customer = { mode: "none" };
  }

  const status = (MANUAL_INITIAL_STATUS as readonly string[]).includes(b.status as string) ? (b.status as ManualInitialStatus) : null;
  if (!status) return { error: "Situação do pedido inválida." };
  const channel = (MANUAL_CHANNELS as readonly string[]).includes(b.channel as string) ? (b.channel as ManualChannel) : null;
  if (!channel) return { error: "Canal de venda inválido." };

  let discount: ManualDiscountInput | null = null;
  if (b.discount != null) {
    const d = b.discount as Record<string, unknown>;
    if ((d.type !== "VALUE" && d.type !== "PERCENT") || typeof d.value !== "number" || !Number.isFinite(d.value) || d.value < 0) {
      return { error: "Desconto inválido." };
    }
    if (d.type === "PERCENT" && d.value > 100) return { error: "Desconto não pode passar de 100%." };
    if (d.value > 0) discount = { type: d.type, value: d.value };
  }

  const shipping = b.shipping == null ? 0 : b.shipping;
  if (typeof shipping !== "number" || !Number.isFinite(shipping) || shipping < 0 || shipping > MAX_SHIPPING) {
    return { error: "Valor de frete/entrega inválido." };
  }

  const requestId = str(b.requestId, 64);
  if (requestId && !/^[\w-]{8,64}$/.test(requestId)) return { error: "Requisição inválida" };

  // Datas: sem data = hoje. Retroativa até MAX_BACKDATE_DAYS; nunca no futuro.
  const saleDate = b.saleDate == null || b.saleDate === "" ? todayBRT(now) : b.saleDate;
  if (!isDateOnly(saleDate)) return { error: "Data da venda inválida." };
  const saleErr = checkManualDate(saleDate, "A data da venda", now);
  if (saleErr) return { error: saleErr };

  let paidDate: string | null = null;
  let paymentMethod: ManualPaymentMethod | null = null;
  if (status !== "PENDING") {
    paidDate = b.paidDate == null || b.paidDate === "" ? saleDate : (b.paidDate as string);
    if (!isDateOnly(paidDate)) return { error: "Data do pagamento inválida." };
    const paidErr = checkManualDate(paidDate, "A data do pagamento", now);
    if (paidErr) return { error: paidErr };
    if (b.paymentMethod != null && b.paymentMethod !== "") {
      if (!(MANUAL_PAYMENT_METHODS as readonly string[]).includes(b.paymentMethod as string)) return { error: "Forma de pagamento inválida." };
      paymentMethod = b.paymentMethod as ManualPaymentMethod;
    }
  }

  return { lines, customer, status, channel, discount, shipping, notes: str(b.notes, 2000) || null, requestId: requestId || null, saleDate, paidDate, paymentMethod };
}

/** Junta linhas do mesmo produto + mesma variação (bipou duas vezes a mesma peça). */
export function mergeLines(lines: ManualLineInput[]): ManualLineInput[] {
  const map = new Map<string, ManualLineInput>();
  for (const l of lines) {
    const k = `${l.productId}|${attrsKey(l.attributes)}`;
    const cur = map.get(k);
    if (cur) cur.quantity += l.quantity;
    else map.set(k, { ...l, attributes: l.attributes ? { ...l.attributes } : undefined });
  }
  return [...map.values()];
}

const toCents = (reais: number) => Math.round(reais * 100);
const toReais = (cents: number) => cents / 100;

export interface PricedLine {
  unitPrice: number;
  quantity: number;
}

export interface ManualTotals {
  /** Soma dos itens (preço × quantidade) */
  subtotal: number;
  /** Subtotal de cada linha, na mesma ordem */
  lineTotals: number[];
  discount: number;
  shipping: number;
  total: number;
}

/**
 * Totais do pedido. Desconto (valor ou %) incide só sobre os produtos e nunca passa do subtotal;
 * total = subtotal − desconto + frete.
 */
export function computeManualTotals(lines: PricedLine[], discount: ManualDiscountInput | null, shipping: number): ManualTotals {
  const lineCents = lines.map((l) => toCents(l.unitPrice) * l.quantity);
  const subtotalC = lineCents.reduce((s, c) => s + c, 0);
  let discountC = 0;
  if (discount && discount.value > 0) {
    discountC = discount.type === "PERCENT" ? Math.round((subtotalC * Math.min(100, discount.value)) / 100) : toCents(discount.value);
  }
  discountC = Math.max(0, Math.min(discountC, subtotalC));
  const shippingC = Math.max(0, toCents(shipping));
  return {
    subtotal: toReais(subtotalC),
    lineTotals: lineCents.map(toReais),
    discount: toReais(discountC),
    shipping: toReais(shippingC),
    total: toReais(subtotalC - discountC + shippingC),
  };
}

/** Código como fica gravado: maiúsculas, sem espaços. */
export function normalizeCode(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase().slice(0, 191);
}

/**
 * O que foi lido pelo leitor/câmera:
 *  - link da página do produto (QR com a URL da loja) → { slug }
 *  - qualquer outra coisa → { code } (código interno da etiqueta ou EAN do fornecedor)
 */
export function parseScannedValue(raw: string): { slug: string } | { code: string } | null {
  const v = raw.trim();
  if (!v) return null;
  const m = v.match(/^https?:\/\/[^/]+\/produtos\/([^/?#]+)/i);
  if (m) {
    try { return { slug: decodeURIComponent(m[1]) }; } catch { return { slug: m[1] }; }
  }
  const code = normalizeCode(v);
  return code ? { code } : null;
}

/** Código interno novo (vai na etiqueta). Sem 0/O/1/I para não confundir quem digita. */
export function generateInternalCode(random: () => number = Math.random): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let s = "";
  for (let i = 0; i < 8; i++) s += alphabet[Math.floor(random() * alphabet.length)];
  return `VC${s}`;
}
