"use client";

import { useEffect, useMemo, useState } from "react";
import { Search, Pencil, X } from "lucide-react";
import { Button } from "@/components/admin/ui/Button";
import { notify } from "@/lib/notify";
import { formatCurrency } from "@/lib/utils";
import { CHANNEL_LABEL, type ManualChannel } from "@/lib/manualOrderCalc";

interface StoreCustomer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  cpfCnpj: string | null;
  street: string | null;
  number: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  notes: string | null;
  source: string;
  createdAt: string;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: string | null;
}

const FIELDS: { key: keyof StoreCustomer; label: string; wide?: boolean; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"] }[] = [
  { key: "name", label: "Nome", wide: true },
  { key: "phone", label: "Telefone / WhatsApp", inputMode: "tel" },
  { key: "email", label: "E-mail", inputMode: "email" },
  { key: "cpfCnpj", label: "CPF / CNPJ", inputMode: "numeric" },
  { key: "zipCode", label: "CEP", inputMode: "numeric" },
  { key: "street", label: "Rua", wide: true },
  { key: "number", label: "Número" },
  { key: "neighborhood", label: "Bairro" },
  { key: "city", label: "Cidade" },
  { key: "state", label: "UF" },
  { key: "notes", label: "Observações", wide: true },
];

export default function StoreCustomersManager({ openId }: { openId: string | null }) {
  const [list, setList] = useState<StoreCustomer[] | null>(null);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<StoreCustomer | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/admin/clientes-loja")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: StoreCustomer[]) => {
        setList(rows);
        if (openId) setEditing(rows.find((r) => r.id === openId) ?? null);
      })
      .catch(() => setList([]));
  }, [openId]);

  const visible = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!list) return [];
    if (!t) return list;
    const digits = t.replace(/\D/g, "");
    return list.filter((c) => c.name.toLowerCase().includes(t) || (c.email || "").includes(t) || (digits.length >= 3 && ((c.phone || "").replace(/\D/g, "").includes(digits) || (c.cpfCnpj || "").includes(digits))));
  }, [list, q]);

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const body = Object.fromEntries(FIELDS.map((f) => [f.key, (editing[f.key] as string | null) ?? ""]));
      const res = await fetch(`/api/admin/clientes-loja/${editing.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { notify.error("Não foi possível salvar", { description: data.error }); return; }
      setList((prev) => prev?.map((c) => (c.id === editing.id ? { ...c, ...data } : c)) ?? prev);
      setEditing(null);
      notify.success("Cadastro atualizado");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <label className="relative block max-w-md">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome, telefone, e-mail ou CPF" className="w-full pl-8 pr-3 py-2 text-[13px] rounded-xl border border-gray-200 bg-white" />
      </label>

      {editing && (
        <section className="bg-white rounded-2xl border border-gray-200/70 p-5">
          <header className="flex items-center justify-between mb-4">
            <h2 className="text-[15px] font-semibold text-gray-900">Editar cliente</h2>
            <Button variant="ghost" size="iconSm" icon={X} onClick={() => setEditing(null)} aria-label="Fechar" />
          </header>
          <div className="grid sm:grid-cols-2 gap-3">
            {FIELDS.map((f) => (
              <label key={f.key} className={f.wide ? "sm:col-span-2" : ""}>
                <span className="block text-xs text-gray-500 mb-1">{f.label}</span>
                {f.key === "notes" ? (
                  <textarea value={(editing[f.key] as string | null) ?? ""} onChange={(e) => setEditing({ ...editing, [f.key]: e.target.value })} rows={2} className="w-full px-3 py-2 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                ) : (
                  <input value={(editing[f.key] as string | null) ?? ""} inputMode={f.inputMode} maxLength={f.key === "state" ? 2 : undefined} onChange={(e) => setEditing({ ...editing, [f.key]: e.target.value })} className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                )}
              </label>
            ))}
          </div>
          <div className="flex gap-2 mt-4">
            <Button variant="primary" onClick={save} loading={saving} loadingText="Salvando…">Salvar</Button>
            <Button onClick={() => setEditing(null)}>Cancelar</Button>
          </div>
        </section>
      )}

      {list === null ? (
        <p className="text-sm text-gray-400">Carregando…</p>
      ) : visible.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-gray-300 py-12 text-center text-sm text-gray-500">
          {list.length === 0 ? "Nenhum cliente ainda. Eles aparecem aqui quando você identifica o cliente num pedido manual." : "Nenhum cliente encontrado."}
        </div>
      ) : (
        <ul className="bg-white rounded-2xl border border-gray-200/70 divide-y divide-gray-100">
          {visible.map((c) => (
            <li key={c.id} className="px-4 py-3 flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900 truncate">{c.name}</p>
                <p className="text-xs text-gray-500 truncate">{[c.phone, c.email, c.city].filter(Boolean).join(" · ") || "Sem contato"} · {CHANNEL_LABEL[c.source as ManualChannel] ?? c.source}</p>
              </div>
              <div className="text-right shrink-0 hidden sm:block">
                <p className="text-sm font-semibold text-gray-900 tabular-nums">{formatCurrency(c.totalSpent)}</p>
                <p className="text-xs text-gray-500">{c.orderCount} {c.orderCount === 1 ? "compra" : "compras"}</p>
              </div>
              <Button variant="ghost" size="iconSm" icon={Pencil} onClick={() => setEditing(c)} aria-label={`Editar ${c.name}`} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
