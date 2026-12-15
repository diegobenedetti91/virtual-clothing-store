import { describe, expect, it } from "vitest";
import { catalogItemId, itemAttributes, metaContents } from "@/lib/catalogIds";
import { buildFeedItems, feedXml, googleCategory, type FeedProduct } from "@/lib/metaFeed";

const abs = (p: string) => (p.startsWith("http") ? p : `https://loja.test${p}`);

const product = (over: Partial<FeedProduct> = {}): FeedProduct => ({
  id: "prod1",
  name: "Over Camelo Offwhite",
  slug: "over-camelo-offwhite",
  description: "Camiseta oversized & 100% algodão",
  price: 104.99,
  comparePrice: 129.99,
  images: JSON.stringify(["/api/files/a.jpeg", "/api/files/b.webp", "/api/files/c.png"]),
  sizes: "[]",
  colors: "[]",
  attributes: JSON.stringify([{ name: "Tamanho", values: ["P", "M"] }, { name: "Cor", values: ["Offwhite"] }]),
  stock: 3,
  variantStock: JSON.stringify([
    { attributes: { Tamanho: "P", Cor: "Offwhite" }, stock: 0 },
    { attributes: { Tamanho: "M", Cor: "Offwhite" }, stock: 3 },
  ]),
  category: { name: "Oversized" },
  ...over,
});

describe("ids do catálogo da Meta", () => {
  it("variação = id do produto + valores, em ordem fixa", () => {
    expect(catalogItemId("prod1", { Tamanho: "M", Cor: "Offwhite" })).toBe("prod1_offwhite_m");
    expect(catalogItemId("prod1", { Cor: "Offwhite", Tamanho: "M" })).toBe("prod1_offwhite_m");
    expect(catalogItemId("prod1", { Cor: "Café com Leite" })).toBe("prod1_cafe-com-leite");
  });

  it("produto sem variação usa só o id", () => {
    expect(catalogItemId("prod1", {})).toBe("prod1");
    expect(catalogItemId("prod1", null)).toBe("prod1");
  });

  it("carrinho e pedido antigos (size/color) geram o mesmo id que o formato novo", () => {
    const legacy = itemAttributes({ size: "M", color: "Offwhite" });
    const fromOrder = itemAttributes({ selectedAttributes: JSON.stringify({ Tamanho: "M", Cor: "Offwhite" }) });
    expect(catalogItemId("prod1", legacy)).toBe(catalogItemId("prod1", fromOrder));
  });

  it("eventos levam o id da variação", () => {
    const c = metaContents([
      { productId: "prod1", quantity: 2, price: 104.99, selectedAttributes: { Tamanho: "M", Cor: "Offwhite" } },
      { productId: "prod1", quantity: 1, price: 104.99, selectedAttributes: { Tamanho: "M", Cor: "Offwhite" } },
    ]);
    expect(c.content_ids).toEqual(["prod1_offwhite_m"]);
    expect(c.contents).toHaveLength(2);
  });
});

describe("feed do catálogo", () => {
  it("uma linha por variação, com o mesmo item_group_id e o mesmo id dos eventos", () => {
    const items = buildFeedItems([product()], { brand: "Cottone d'Peo", absoluteUrl: abs });
    expect(items.map((i) => i.id)).toEqual(["prod1_offwhite_p", "prod1_offwhite_m"]);
    expect(items.every((i) => i.item_group_id === "prod1")).toBe(true);
    expect(items[0]).toMatchObject({
      availability: "out of stock",
      price: "129.99 BRL",
      sale_price: "104.99 BRL",
      size: "P",
      color: "Offwhite",
      gender: "unisex",
      condition: "new",
      link: "https://loja.test/produtos/over-camelo-offwhite",
      google_product_category: "Apparel & Accessories > Clothing > Shirts & Tops",
    });
    expect(items[1].availability).toBe("in stock");
  });

  it("imagens só em JPG/PNG, sem as .webp", () => {
    const [item] = buildFeedItems([product()], { brand: "X", absoluteUrl: abs });
    expect(item.image_link).toBe("https://loja.test/api/files/a.jpeg");
    expect(item.additional_image_link).toEqual(["https://loja.test/api/files/c.png"]);
  });

  it("sem preço riscado não manda sale_price; sem variação não manda item_group_id", () => {
    const [item] = buildFeedItems(
      [product({ comparePrice: null, attributes: "[]", variantStock: "[]", price: 109.99 })],
      { brand: "X", absoluteUrl: abs }
    );
    expect(item.id).toBe("prod1");
    expect(item.item_group_id).toBeUndefined();
    expect(item.price).toBe("109.99 BRL");
    expect(item.sale_price).toBeUndefined();
  });

  it("promoção relâmpago tem data de fim", () => {
    const [item] = buildFeedItems(
      [product({ flashSale: { endAt: "2026-12-20T03:00:00.000Z" } })],
      { brand: "X", absoluteUrl: abs, now: new Date("2026-12-15T12:00:00.000Z") }
    );
    expect(item.sale_price_effective_date).toBe("2026-12-15T12:00:00.000Z/2026-12-20T03:00:00.000Z");
  });

  it("pula produto sem imagem utilizável", () => {
    const items = buildFeedItems([product({ images: JSON.stringify(["/api/files/x.webp"]) })], { brand: "X", absoluteUrl: abs });
    expect(items).toHaveLength(0);
  });

  it("XML escapa caracteres especiais", () => {
    const items = buildFeedItems([product()], { brand: "Cottone d'Peo", absoluteUrl: abs });
    const xml = feedXml(items, { title: "Cottone d'Peo", link: "https://loja.test", description: "x" });
    expect(xml).toContain("<g:brand>Cottone d&apos;Peo</g:brand>");
    expect(xml).toContain("100% algodão");
    expect(xml).toContain("&amp; 100%");
    expect(xml).toContain('xmlns:g="http://base.google.com/ns/1.0"');
  });

  it("categoria do Google pelo nome", () => {
    expect(googleCategory("Bermuda Sarja", "Bermudas")).toBe("Apparel & Accessories > Clothing > Shorts");
    expect(googleCategory("Regular Surf Preta", "Regular")).toBe("Apparel & Accessories > Clothing > Shirts & Tops");
    expect(googleCategory("Boné Aba Curva", null)).toBe("Apparel & Accessories > Clothing Accessories > Hats");
  });
});
