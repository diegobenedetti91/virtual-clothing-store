/**
 * Mudanças de situação permitidas, compartilhadas pela API (que decide) e pelo painel (que só mostra
 * os botões). Pedidos do site seguem exatamente as regras de sempre.
 *
 * Pedido manual (venda fora do site) tem duas diferenças:
 *  - "Confirmado" pode ir direto para "Retirado" (entregue em mãos no balcão);
 *  - pode ser cancelado mesmo depois de entregue — não há fluxo de Devoluções para ele (exige conta
 *    do cliente no site); o cancelamento devolve o estoque e deixa o alerta de estorno manual.
 */
export const SITE_TRANSITIONS: Record<string, string[]> = {
  PENDING:              ["CONFIRMED", "CANCELLED"],
  CONFIRMED:            ["SHIPPED", "PRONTO_PARA_RETIRADA", "CANCELLED"],
  // Depois de sair da loja, cancelar = devolução (estorno proporcional e só as peças que voltaram)
  SHIPPED:              ["DELIVERED"],
  PRONTO_PARA_RETIRADA: ["RETIRADO", "CANCELLED"],
  RETIRADO:             [],
  DELIVERED:            [],
  CANCELLED:            [],
};

export const MANUAL_TRANSITIONS: Record<string, string[]> = {
  PENDING:              ["CONFIRMED", "CANCELLED"],
  CONFIRMED:            ["RETIRADO", "SHIPPED", "PRONTO_PARA_RETIRADA", "CANCELLED"],
  SHIPPED:              ["DELIVERED", "CANCELLED"],
  PRONTO_PARA_RETIRADA: ["RETIRADO", "CANCELLED"],
  RETIRADO:             ["CANCELLED"],
  DELIVERED:            ["CANCELLED"],
  CANCELLED:            [],
};

export function allowedTransitions(status: string, origin: string | null | undefined): string[] {
  return (origin === "MANUAL" ? MANUAL_TRANSITIONS : SITE_TRANSITIONS)[status] ?? [];
}

export const ORDER_ORIGIN_LABEL: Record<string, string> = {
  SITE: "Site",
  MANUAL: "Manual",
};
