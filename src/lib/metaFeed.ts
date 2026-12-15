/**
 * Feed de produtos para o catálogo da Meta (Commerce Manager → Instagram Shopping).
 * Formato RSS 2.0 com o namespace do Google (g:), que a Meta lê direto.
 * Uma linha por variação; as variações do mesmo produto têm o mesmo item_group_id.
 *
 * Funções puras (sem banco) para dar pra testar; a rota /feed/meta.xml só busca os dados.
 */
import { catalogItemId } from "@/lib/catalogIds";
import { generateCombinations, getProductAttributes, normalizeVariantStock } from "@/lib/variantUtils";

export interface FeedProduct {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  /** Preço de venda, já com promoção relâmpago aplicada */
  price: number;
  /** Preço "de" (riscado) */
  comparePrice: number | null;
  images: string;
  sizes: string;
  colors: string;
  attributes: string;
  stock: number;
  variantStock: string;
  category: { name: string } | null;
  flashSale?: { endAt: string } | null;
}

export interface FeedOptions {
  brand: string;
  absoluteUrl: (path: string) => string;
  now?: Date;
}

export interface CatalogVariant {
  attrs: Record<string, string>;
  stock: number;
}

const SIZE_NAMES = new Set(["tamanho", "tam", "size"]);
const COLOR_NAMES = new Set(["cor", "color", "colour"]);

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try { return (JSON.parse(raw || "") as T) ?? fallback; } catch { return fallback; }
}

/** Variações vendáveis de um produto, como aparecem na página (produto sem variação: uma só, sem atributos). */
export function catalogVariants(p: Pick<FeedProduct, "attributes" | "sizes" | "colors" | "variantStock" | "stock">): CatalogVariant[] {
  const defs = getProductAttributes({ attributes: p.attributes || "[]", sizes: p.sizes || "[]", colors: p.colors || "[]" });
  if (defs.length === 0) return [{ attrs: {}, stock: p.stock }];
  const variants = normalizeVariantStock(parseJson<unknown[]>(p.variantStock, []))
    .filter((v) => Object.keys(v.attributes).length > 0)
    .map((v) => ({ attrs: v.attributes, stock: v.stock }));
  if (variants.length > 0) return variants;
  // Atributos sem grade de estoque: todas as combinações dividem o estoque do produto
  return generateCombinations(defs).map((attrs) => ({ attrs, stock: p.stock }));
}

export function hasCatalogVariants(p: Parameters<typeof catalogVariants>[0]): boolean {
  return catalogVariants(p).some((v) => Object.keys(v.attrs).length > 0);
}

function pick(attrs: Record<string, string>, names: Set<string>): string | undefined {
  return Object.entries(attrs).find(([k]) => names.has(k.toLowerCase()))?.[1];
}

/** Categoria do Google pelo nome do produto/categoria. Padrão: camisetas. */
export function googleCategory(productName: string, categoryName?: string | null): string {
  const text = `${categoryName || ""} ${productName}`.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\b(bone|chapeu|bucket|gorro|touca)/.test(text)) return "Apparel & Accessories > Clothing Accessories > Hats";
  if (/\b(bermuda|short)/.test(text)) return "Apparel & Accessories > Clothing > Shorts";
  if (/\b(calca|jogger)/.test(text)) return "Apparel & Accessories > Clothing > Pants";
  if (/\b(moletom|jaqueta|casaco|corta[- ]?vento|hoodie)/.test(text)) return "Apparel & Accessories > Clothing > Outerwear";
  return "Apparel & Accessories > Clothing > Shirts & Tops";
}

const money = (n: number) => `${n.toFixed(2)} BRL`;

function plainText(text: string | null | undefined, fallback: string): string {
  const clean = (text || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[*_#>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (clean || fallback).slice(0, 5000);
}

/** A Meta só aceita JPG/PNG (as versões .webp do site ficam de fora). */
function feedImages(images: string[], abs: (p: string) => string): string[] {
  const usable = images.filter((u) => u && !/\.(webp|gif|svg)(\?|$)/i.test(u));
  return usable.map(abs);
}

export interface FeedItem {
  id: string;
  item_group_id?: string;
  title: string;
  description: string;
  availability: "in stock" | "out of stock";
  condition: "new";
  price: string;
  sale_price?: string;
  sale_price_effective_date?: string;
  link: string;
  image_link: string;
  additional_image_link: string[];
  brand: string;
  google_product_category: string;
  product_type?: string;
  size?: string;
  color?: string;
  gender: "unisex";
  age_group: "adult";
}

export function buildFeedItems(products: FeedProduct[], opts: FeedOptions): FeedItem[] {
  const now = opts.now ?? new Date();
  const items: FeedItem[] = [];
  for (const p of products) {
    const images = feedImages(parseJson<string[]>(p.images, []), opts.absoluteUrl);
    if (images.length === 0 || !(p.price > 0)) continue; // a Meta rejeita item sem imagem ou sem preço

    const regular = Math.max(p.price, p.comparePrice ?? 0);
    const onSale = p.price < regular;
    const variants = catalogVariants(p);
    const grouped = variants.some((v) => Object.keys(v.attrs).length > 0);

    for (const v of variants) {
      items.push({
        id: catalogItemId(p.id, v.attrs),
        ...(grouped ? { item_group_id: p.id } : {}),
        title: p.name.slice(0, 200),
        description: plainText(p.description, p.name),
        availability: v.stock > 0 ? "in stock" : "out of stock",
        condition: "new",
        price: money(regular),
        ...(onSale ? { sale_price: money(p.price) } : {}),
        // Promoção relâmpago tem fim: a Meta volta ao preço cheio sozinha, mesmo antes de buscar o feed de novo
        ...(onSale && p.flashSale?.endAt ? { sale_price_effective_date: `${now.toISOString()}/${new Date(p.flashSale.endAt).toISOString()}` } : {}),
        link: opts.absoluteUrl(`/produtos/${p.slug}`),
        image_link: images[0],
        additional_image_link: images.slice(1, 11),
        brand: opts.brand,
        google_product_category: googleCategory(p.name, p.category?.name),
        ...(p.category?.name ? { product_type: p.category.name } : {}),
        ...(pick(v.attrs, SIZE_NAMES) ? { size: pick(v.attrs, SIZE_NAMES) } : {}),
        ...(pick(v.attrs, COLOR_NAMES) ? { color: pick(v.attrs, COLOR_NAMES) } : {}),
        gender: "unisex",
        age_group: "adult",
      });
    }
  }
  return items;
}

const escapeXml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export function feedXml(items: FeedItem[], channel: { title: string; link: string; description: string }): string {
  const tag = (name: string, value: string) => `      <g:${name}>${escapeXml(value)}</g:${name}>`;
  const body = items
    .map((item) => {
      const lines: string[] = [];
      for (const [key, value] of Object.entries(item)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((v) => lines.push(tag(key, v)));
        else lines.push(tag(key, String(value)));
      }
      return `    <item>\n${lines.join("\n")}\n    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${escapeXml(channel.title)}</title>
    <link>${escapeXml(channel.link)}</link>
    <description>${escapeXml(channel.description)}</description>
${body}
  </channel>
</rss>
`;
}
