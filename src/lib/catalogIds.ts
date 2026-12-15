/**
 * IDs do catálogo da Meta (Instagram Shopping / Commerce Manager).
 *
 * O mesmo id precisa aparecer no feed (/feed/meta.xml), no Pixel e na API de
 * Conversões, senão a Meta não liga a venda ao produto do catálogo.
 *
 *   item_group_id = id do produto (cuid), igual para todas as variações
 *   id            = id do produto + valores da variação, ex.: "cmabc123_m_preta"
 *                   (produto sem variação: só o id do produto)
 *
 * Usa o id interno, e não o nome, de propósito: corrigir o nome ou o slug de um
 * produto não pode mudar o id, ou a Meta trata como outro item e perde as
 * marcações nos posts. Sem imports de servidor: roda também no navegador.
 */

function slugPart(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Id de uma variação no catálogo. Valores ordenados pelo nome do atributo (como variantKey). */
export function catalogItemId(productId: string, attrs?: Record<string, string> | null): string {
  const parts = Object.entries(attrs || {})
    .filter(([, v]) => typeof v === "string" && v.trim())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => slugPart(v))
    .filter(Boolean);
  // A Meta aceita até 100 caracteres no id
  return (parts.length ? `${productId}_${parts.join("_")}` : productId).slice(0, 100);
}

/**
 * Atributos de um item de carrinho ou de pedido: o formato novo (selectedAttributes,
 * objeto ou JSON) ou o antigo (size/color), igual ao normalizeVariantStock.
 */
export function itemAttributes(item: {
  selectedAttributes?: Record<string, string> | string | null;
  size?: string | null;
  color?: string | null;
}): Record<string, string> {
  let attrs: unknown = item.selectedAttributes;
  if (typeof attrs === "string") {
    try { attrs = JSON.parse(attrs); } catch { attrs = null; }
  }
  if (attrs && typeof attrs === "object" && Object.keys(attrs).length > 0) return attrs as Record<string, string>;
  const legacy: Record<string, string> = {};
  if (item.size) legacy["Tamanho"] = item.size;
  if (item.color) legacy["Cor"] = item.color;
  return legacy;
}

type ContentItem = {
  productId: string;
  quantity: number;
  price: number;
  selectedAttributes?: Record<string, string> | string | null;
  size?: string | null;
  color?: string | null;
};

/** content_ids + contents dos eventos AddToCart / InitiateCheckout / Purchase. */
export function metaContents(items: ContentItem[]) {
  const contents = items.map((i) => ({
    id: catalogItemId(i.productId, itemAttributes(i)),
    quantity: i.quantity,
    item_price: i.price,
  }));
  return {
    content_type: "product" as const,
    content_ids: [...new Set(contents.map((c) => c.id))],
    contents,
  };
}
