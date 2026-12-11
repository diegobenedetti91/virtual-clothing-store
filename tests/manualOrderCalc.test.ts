import { describe, expect, it } from "vitest";
import {
  attrsKey, computeManualTotals, dateOnlyToInstant, generateInternalCode, mergeLines, minManualDate, normalizeCode, parseManualOrderInput,
  parseScannedValue, todayBRT,
} from "@/lib/manualOrderCalc";
import { allowedTransitions, MANUAL_TRANSITIONS, SITE_TRANSITIONS } from "@/lib/orderTransitions";

const base = { lines: [{ productId: "p1", quantity: 1 }], status: "CONFIRMED", channel: "BALCAO" };

describe("cálculo do pedido manual", () => {
  it("calcula subtotal da linha (59,90 × 2 = 119,80)", () => {
    const t = computeManualTotals([{ unitPrice: 59.9, quantity: 2 }], null, 0);
    expect(t.lineTotals).toEqual([119.8]);
    expect(t.subtotal).toBe(119.8);
    expect(t.total).toBe(119.8);
  });

  it("soma vários itens sem erro de ponto flutuante", () => {
    const t = computeManualTotals([{ unitPrice: 0.1, quantity: 1 }, { unitPrice: 0.2, quantity: 1 }, { unitPrice: 19.99, quantity: 3 }], null, 0);
    expect(t.subtotal).toBe(60.27);
  });

  it("aplica desconto em valor e em %, mais frete", () => {
    expect(computeManualTotals([{ unitPrice: 100, quantity: 1 }], { type: "VALUE", value: 15.5 }, 10)).toMatchObject({ discount: 15.5, shipping: 10, total: 94.5 });
    expect(computeManualTotals([{ unitPrice: 59.9, quantity: 3 }], { type: "PERCENT", value: 10 }, 0)).toMatchObject({ subtotal: 179.7, discount: 17.97, total: 161.73 });
  });

  it("desconto nunca passa do subtotal (frete continua sendo cobrado)", () => {
    expect(computeManualTotals([{ unitPrice: 50, quantity: 1 }], { type: "VALUE", value: 80 }, 12)).toMatchObject({ discount: 50, total: 12 });
  });

  it("junta a mesma peça bipada duas vezes, independente da ordem dos atributos", () => {
    const merged = mergeLines([
      { productId: "p1", quantity: 1, attributes: { Tamanho: "M", Cor: "Preta" } },
      { productId: "p1", quantity: 2, attributes: { Cor: "Preta", Tamanho: "M" } },
      { productId: "p1", quantity: 1, attributes: { Tamanho: "G", Cor: "Preta" } },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].quantity).toBe(3);
    expect(attrsKey({ B: "2", A: "1" })).toBe(attrsKey({ A: "1", B: "2" }));
  });
});

describe("validação da entrada (nada de preço vindo da tela)", () => {
  it("aceita um pedido mínimo e ignora preço/total enviados", () => {
    const r = parseManualOrderInput({ ...base, lines: [{ productId: "p1", quantity: 2, price: 0.01 }], total: 0.01 });
    expect("error" in r).toBe(false);
    if (!("error" in r)) {
      expect(r.lines[0]).toEqual({ productId: "p1", quantity: 2, attributes: undefined });
      expect(r.customer).toEqual({ mode: "none" });
      expect(r).not.toHaveProperty("total");
    }
  });

  it.each([
    [{ ...base, lines: [] }, "Adicione pelo menos um produto"],
    [{ ...base, lines: [{ productId: "p1", quantity: 0 }] }, "maior que zero"],
    [{ ...base, lines: [{ productId: "p1", quantity: -1 }] }, "maior que zero"],
    [{ ...base, lines: [{ productId: "p1", quantity: 1.5 }] }, "inteiro"],
    [{ ...base, status: "SHIPPED" }, "Situação"],
    [{ ...base, channel: "SITE" }, "Canal"],
    [{ ...base, discount: { type: "PERCENT", value: 120 } }, "100%"],
    [{ ...base, discount: { type: "VALUE", value: -5 } }, "Desconto inválido"],
    [{ ...base, shipping: -1 }, "frete"],
    [{ ...base, customer: { mode: "new", name: "A" } }, "nome"],
    [{ ...base, customer: { mode: "new", name: "Ana", email: "x@" } }, "E-mail"],
    [{ ...base, customer: { mode: "new", name: "Ana", cpfCnpj: "123" } }, "CPF"],
  ])("rejeita entrada inválida %#", (body, msg) => {
    const r = parseManualOrderInput(body);
    expect("error" in r && r.error).toMatch(new RegExp(msg, "i"));
  });

  it("normaliza cliente novo (e-mail minúsculo, CPF só dígitos)", () => {
    const r = parseManualOrderInput({ ...base, customer: { mode: "new", name: " Ana ", phone: "(11) 98888-7777", email: "ANA@X.COM", cpfCnpj: "529.982.247-25" } });
    expect(!("error" in r) && r.customer).toEqual({ mode: "new", name: "Ana", phone: "(11) 98888-7777", email: "ana@x.com", cpfCnpj: "52998224725" });
  });
});

describe("leitura de código", () => {
  it("link da página do produto vira slug", () => {
    expect(parseScannedValue("https://loja.com.br/produtos/camiseta-basica?utm=x")).toEqual({ slug: "camiseta-basica" });
  });
  it("código de etiqueta/EAN é normalizado", () => {
    expect(parseScannedValue("  vc7k2m 9qxa ")).toEqual({ code: "VC7K2M9QXA" });
    expect(normalizeCode("7891234567895")).toBe("7891234567895");
    expect(parseScannedValue("   ")).toBeNull();
  });
  it("código interno tem formato estável e sem caracteres ambíguos", () => {
    const c = generateInternalCode();
    expect(c).toMatch(/^VC[2-9A-HJ-NP-Z]{8}$/);
  });
});

describe("transições de situação", () => {
  it("pedidos do site seguem exatamente as regras anteriores", () => {
    expect(SITE_TRANSITIONS).toEqual({
      PENDING: ["CONFIRMED", "CANCELLED"],
      CONFIRMED: ["SHIPPED", "PRONTO_PARA_RETIRADA", "CANCELLED"],
      SHIPPED: ["DELIVERED"],
      PRONTO_PARA_RETIRADA: ["RETIRADO", "CANCELLED"],
      RETIRADO: [],
      DELIVERED: [],
      CANCELLED: [],
    });
    expect(allowedTransitions("DELIVERED", "SITE")).toEqual([]);
    expect(allowedTransitions("DELIVERED", null)).toEqual([]);
  });
  it("pedido manual pode ir de pago para entregue em mãos e ser desfeito depois", () => {
    expect(allowedTransitions("CONFIRMED", "MANUAL")).toContain("RETIRADO");
    expect(allowedTransitions("RETIRADO", "MANUAL")).toEqual(["CANCELLED"]);
    expect(MANUAL_TRANSITIONS.CANCELLED).toEqual([]);
  });
});

describe("relatório de lucro", async () => {
  const { profitOfOrder } = await import("@/lib/profit");
  const base = { id: "1", orderNumber: "X", customerName: "A", createdAt: new Date(), shippingCost: 0, items: [{ quantity: 1, price: 100, product: { costPrice: 40 } }] };

  it("desconto manual sai na própria linha, não como desconto Pix", () => {
    const r = profitOfOrder({ ...base, subtotal: 100, total: 90, manualDiscount: 10 });
    expect(r).toMatchObject({ gross: 100, manual: 10, pix: 0, revenue: 90 });
  });
  it("pedido do site com desconto Pix continua igual", () => {
    const r = profitOfOrder({ ...base, subtotal: 100, total: 95 });
    expect(r).toMatchObject({ gross: 100, manual: 0, pix: 5, revenue: 95 });
  });
});

describe("data retroativa e forma de pagamento", () => {
  // 11/12/2026 às 10h de Brasília
  const now = new Date("2026-12-11T13:00:00Z");
  const ok = (extra: Record<string, unknown>) => parseManualOrderInput({ ...base, ...extra }, now);

  it("sem data = hoje (fuso de Brasília), pagamento no mesmo dia", () => {
    const r = ok({});
    expect(!("error" in r) && [r.saleDate, r.paidDate, r.paymentMethod]).toEqual(["2026-12-11", "2026-12-11", null]);
    // 23h30 de Brasília ainda é o mesmo dia, mesmo já sendo dia seguinte em UTC
    expect(todayBRT(new Date("2026-12-12T02:30:00Z"))).toBe("2026-12-11");
  });

  it("aceita venda e pagamento retroativos até 90 dias, com forma de pagamento", () => {
    const r = ok({ saleDate: "2026-09-12", paidDate: "2026-09-20", paymentMethod: "Dinheiro" });
    expect(!("error" in r) && [r.saleDate, r.paidDate, r.paymentMethod]).toEqual(["2026-09-12", "2026-09-20", "Dinheiro"]);
  });

  it.each([
    [{ saleDate: "2026-12-12" }, "futuro"],
    [{ saleDate: "2026-09-11" }, "90 dias"],
    [{ saleDate: "2026-02-30" }, "Data da venda inválida"],
    [{ saleDate: "11/12/2026" }, "Data da venda inválida"],
    [{ paidDate: "2026-12-13" }, "futuro"],
    [{ paymentMethod: "Boleto" }, "Forma de pagamento inválida"],
  ])("recusa data/forma inválida %#", (extra, msg) => {
    const r = ok(extra);
    expect("error" in r && r.error).toMatch(new RegExp(msg, "i"));
  });

  it("aguardando pagamento ignora forma e data do pagamento", () => {
    const r = ok({ status: "PENDING", paidDate: "2026-12-01", paymentMethod: "Pix" });
    expect(!("error" in r) && [r.paidDate, r.paymentMethod]).toEqual([null, null]);
  });

  it("data anterior vira meio-dia de Brasília; hoje mantém a hora real", () => {
    expect(dateOnlyToInstant("2026-12-05", now).toISOString()).toBe("2026-12-05T15:00:00.000Z");
    expect(dateOnlyToInstant("2026-12-11", now)).toBe(now);
    expect(minManualDate(now)).toBe("2026-09-12");
  });
});
