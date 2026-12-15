import { prisma } from "@/lib/prisma";
import { applyFlashSales } from "@/lib/flashSales";
import { getCompanySettings } from "@/lib/company";
import { absoluteUrl, siteUrl } from "@/lib/site";
import { buildFeedItems, feedXml } from "@/lib/metaFeed";

// Feed do catálogo da Meta (Commerce Manager busca esta URL sozinho, 1x por dia ou mais).
// Gerado a cada pedido, direto do banco: preço, estoque e promoções sempre atuais.
export const dynamic = "force-dynamic";

export async function GET() {
  const [raw, settings] = await Promise.all([
    prisma.product.findMany({
      where: { active: true },
      select: {
        id: true, name: true, slug: true, description: true, price: true, comparePrice: true,
        images: true, sizes: true, colors: true, attributes: true, stock: true, variantStock: true,
        category: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    getCompanySettings(),
  ]);
  const products = await applyFlashSales(raw);
  const brand = settings?.name?.trim() || "Loja";

  const items = buildFeedItems(products, { brand, absoluteUrl });
  const xml = feedXml(items, {
    title: brand,
    link: siteUrl(),
    description: `Catálogo de produtos ${brand}`,
  });

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=600",
    },
  });
}
