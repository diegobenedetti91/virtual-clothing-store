import ProductLabels from "@/components/admin/ProductLabels";

export const metadata = { title: "Etiquetas do produto" };

export default async function ProductLabelsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProductLabels productId={id} />;
}
