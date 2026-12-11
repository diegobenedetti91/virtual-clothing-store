import { redirect } from "next/navigation";

/** Lista de pedidos manuais = lista geral filtrada pela origem. */
export default function ManualOrdersPage() {
  redirect("/admin/pedidos?origem=MANUAL");
}
