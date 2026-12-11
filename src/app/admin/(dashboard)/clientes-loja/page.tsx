import StoreCustomersManager from "@/components/admin/StoreCustomersManager";

export const metadata = { title: "Clientes da loja" };

export default async function StoreCustomersPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Clientes da loja</h1>
        <p className="text-gray-500 text-sm mt-1">Quem comprou em pedidos manuais. Não precisa ter conta no site. Editar aqui não muda pedidos já feitos.</p>
      </div>
      <StoreCustomersManager openId={id ?? null} />
    </div>
  );
}
