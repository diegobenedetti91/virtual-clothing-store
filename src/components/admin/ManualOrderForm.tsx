"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Camera, Check, ChevronDown, Loader2, Minus, Plus, ScanLine, Search, Trash2, User, UserPlus, X } from "lucide-react";
import OptimizedImg from "@/components/OptimizedImg";
import { Button, ButtonLink } from "@/components/admin/ui/Button";
import { notify } from "@/lib/notify";
import { cn, formatCurrency } from "@/lib/utils";
import {
  attrsKey, attrsLabel, brDate, CHANNEL_LABEL, computeManualTotals, daysBetween, MANUAL_CHANNELS, MANUAL_PAYMENT_METHODS, minManualDate,
  todayBRT, UNIDENTIFIED_CUSTOMER, type ManualChannel, type ManualInitialStatus, type ManualPaymentMethod,
} from "@/lib/manualOrderCalc";
import type { SellableProduct } from "@/lib/manualOrder";

const CodeScanner = dynamic(() => import("@/components/admin/CodeScanner"), { ssr: false });

interface CartLine {
  key: string;
  product: SellableProduct;
  attributes: Record<string, string>;
  quantity: number;
}

interface StoreCustomerHit {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  cpfCnpj: string | null;
  city: string | null;
  _count: { orders: number };
}

type CustomerState =
  | { mode: "none" }
  | { mode: "existing"; customer: StoreCustomerHit }
  | { mode: "new"; name: string; phone: string; email: string; cpfCnpj: string };

const STATUS_OPTIONS: { value: ManualInitialStatus; label: string; hint: string }[] = [
  { value: "RETIRADO", label: "Pago e entregue", hint: "Venda concluída no balcão" },
  { value: "CONFIRMED", label: "Pago", hint: "Falta entregar/enviar" },
  { value: "PENDING", label: "Aguardando pagamento", hint: "Peças ficam reservadas" },
];

const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Estoque disponível da variação (ou do produto sem variação). */
function stockOf(p: SellableProduct, attrs: Record<string, string>): number {
  if (p.variants.length === 0) return p.stock;
  const k = attrsKey(attrs);
  return p.variants.find((v) => attrsKey(v.attributes) === k)?.stock ?? 0;
}

export default function ManualOrderForm() {
  // ── Produtos ──
  const [query, setQuery] = useState("");
  const [rawResults, setResults] = useState<SellableProduct[]>([]);
  const [searching, setSearching] = useState(false);
  const [picking, setPicking] = useState<{ product: SellableProduct; attrs: Record<string, string> } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [lines, setLines] = useState<CartLine[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);

  // ── Cliente ──
  const [customer, setCustomer] = useState<CustomerState>({ mode: "none" });
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [rawCustomerHits, setCustomerHits] = useState<StoreCustomerHit[]>([]);
  const [moreCustomerFields, setMoreCustomerFields] = useState(false);

  // ── Pedido ──
  const [channel, setChannel] = useState<ManualChannel>("BALCAO");
  const [status, setStatus] = useState<ManualInitialStatus>("RETIRADO");
  const [today] = useState(todayBRT);
  const [saleDate, setSaleDate] = useState(today);
  const [payMethod, setPayMethod] = useState<ManualPaymentMethod>("Pix");
  /** "" = mesmo dia da venda */
  const [paidDate, setPaidDate] = useState("");
  const [discountType, setDiscountType] = useState<"VALUE" | "PERCENT">("VALUE");
  const [discountText, setDiscountText] = useState("");
  const [shippingText, setShippingText] = useState("");
  const [notes, setNotes] = useState("");
  const [showExtras, setShowExtras] = useState(false);
  const [saving, setSaving] = useState(false);
  const [requestId, setRequestId] = useState(newRequestId);
  const [done, setDone] = useState<{ id: string; orderNumber: string; total: number } | null>(null);

  const parseMoney = (s: string) => {
    const n = Number(s.replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const discountValue = parseMoney(discountText);
  const shipping = parseMoney(shippingText);

  // Só para mostrar: o servidor recalcula tudo com os preços do cadastro
  const totals = useMemo(
    () => computeManualTotals(lines.map((l) => ({ unitPrice: l.product.price, quantity: l.quantity })), discountValue > 0 ? { type: discountType, value: discountValue } : null, shipping),
    [lines, discountType, discountValue, shipping]
  );
  const itemCount = lines.reduce((s, l) => s + l.quantity, 0);
  const [minDate] = useState(minManualDate);
  // Venda lançada num mês que já passou muda os números daquele mês: avisa
  const dateWarning =
    saleDate !== today
      ? saleDate.slice(0, 7) !== today.slice(0, 7)
        ? `Venda de ${brDate(saleDate)}: entra nos relatórios de um mês anterior (${daysBetween(saleDate, today)} dias atrás).`
        : `Venda registrada com a data de ${brDate(saleDate)}.`
      : null;
  // Busca curta demais = lista vazia (sem zerar estado dentro do efeito)
  const results = query.trim().length >= 2 ? rawResults : [];
  const customerHits = customerQuery.trim().length >= 2 ? rawCustomerHits : [];

  // ── Busca de produtos (com atraso curto enquanto digita) ──
  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/admin/pedidos-manuais/produtos?q=${encodeURIComponent(term)}`, { signal: ctrl.signal });
        if (res.ok) setResults(await res.json());
      } catch { /* cancelada */ } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query]);

  // ── Busca de clientes ──
  useEffect(() => {
    const term = customerQuery.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/clientes-loja?q=${encodeURIComponent(term)}`, { signal: ctrl.signal });
        if (res.ok) setCustomerHits(await res.json());
      } catch { /* cancelada */ }
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [customerQuery]);

  // Leitura sempre do carrinho atual (a câmera chama addLine de dentro de um callback antigo)
  const linesRef = useRef(lines);
  useEffect(() => { linesRef.current = lines; }, [lines]);

  const addLine = (product: SellableProduct, attrs: Record<string, string>, qty = 1) => {
    const available = stockOf(product, attrs);
    const key = `${product.id}|${attrsKey(attrs)}`;
    const label = `${product.name}${attrsLabel(attrs) ? ` (${attrsLabel(attrs)})` : ""}`;
    const current = linesRef.current;
    const inCart = current.find((l) => l.key === key)?.quantity ?? 0;
    if (inCart + qty > available) {
      notify.error(available <= 0 ? "Sem estoque" : "Estoque insuficiente", { description: available <= 0 ? label : `${label}: só ${available} em estoque.` });
      return;
    }
    const next = inCart > 0
      ? current.map((l) => (l.key === key ? { ...l, quantity: l.quantity + qty, product } : l))
      : [...current, { key, product, attributes: attrs, quantity: qty }];
    linesRef.current = next; // duas leituras seguidas da câmera somam certo
    setLines(next);
    notify.success("Adicionado", { description: label, duration: 1500 });
  };

  /** Produto escolhido: sem variação entra direto; com variação abre a escolha (tamanho, cor…). */
  const choose = (product: SellableProduct, attrs: Record<string, string> | null) => {
    if (product.variants.length === 0) { addLine(product, {}); setPicking(null); return; }
    if (attrs && product.variants.some((v) => attrsKey(v.attributes) === attrsKey(attrs))) { addLine(product, attrs); setPicking(null); return; }
    setPicking({ product, attrs: {} });
  };

  /** Valor do leitor (câmera, leitor USB ou Enter na busca). quiet: não avisa quando não acha. */
  const resolveCode = async (value: string, quiet = false): Promise<boolean> => {
    const res = await fetch(`/api/admin/pedidos-manuais/codigo?valor=${encodeURIComponent(value)}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok || !data?.ok) {
      if (!quiet || res?.status !== 404 || (data?.message && !String(data.message).startsWith("Código não encontrado"))) {
        notify.error(res?.status === 404 ? "Código não encontrado" : "Não foi possível ler", { description: data?.message || "Tente de novo ou pesquise pelo nome." });
      }
      return false;
    }
    choose(data.product, data.attributes);
    return true;
  };

  const onSearchKey = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const term = query.trim();
    if (!term) return;
    // Leitor USB/Bluetooth "digita" o código e aperta Enter: tenta como código primeiro.
    // Se não for código e a busca por nome achou algo, fica na lista sem mensagem de erro.
    if (/^\S{3,}$/.test(term)) {
      const ok = await resolveCode(term, results.length > 0);
      if (ok) { setQuery(""); setResults([]); return; }
    }
    if (results.length === 1) { choose(results[0], null); setQuery(""); }
  };

  const setQty = (key: string, qty: number) => {
    setLines((prev) => prev.flatMap((l) => {
      if (l.key !== key) return [l];
      if (qty <= 0) return [];
      const max = stockOf(l.product, l.attributes);
      if (qty > max) { notify.error("Estoque insuficiente", { description: `Só ${max} em estoque.` }); return [l]; }
      return [{ ...l, quantity: qty }];
    }));
  };

  const reset = () => {
    setLines([]); setQuery(""); setResults([]); setPicking(null); setCustomer({ mode: "none" }); setCustomerQuery("");
    setDiscountText(""); setShippingText(""); setNotes(""); setShowExtras(false); setDone(null); setRequestId(newRequestId());
    setSaleDate(todayBRT()); setPaidDate(""); setPayMethod("Pix");
    setTimeout(() => searchRef.current?.focus(), 50);
  };

  const save = async () => {
    if (lines.length === 0) { notify.error("Adicione pelo menos um produto"); return; }
    if (customer.mode === "new" && customer.name.trim().length < 2) { notify.error("Informe o nome do cliente", { description: "Ou deixe a venda sem identificar." }); return; }
    setSaving(true);
    try {
      const res = await fetch("/api/admin/pedidos-manuais", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId,
          channel,
          status,
          saleDate,
          ...(status !== "PENDING" ? { paymentMethod: payMethod, paidDate: paidDate || saleDate } : {}),
          lines: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, attributes: Object.keys(l.attributes).length ? l.attributes : undefined })),
          customer:
            customer.mode === "existing" ? { mode: "existing", id: customer.customer.id }
              : customer.mode === "new" ? { mode: "new", name: customer.name, phone: customer.phone, email: customer.email, cpfCnpj: customer.cpfCnpj }
                : { mode: "none" },
          discount: discountValue > 0 ? { type: discountType, value: discountValue } : null,
          shipping,
          notes: notes.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { notify.error("Pedido não salvo", { description: data.error || "Tente de novo." }); return; }
      setDone({ id: data.id, orderNumber: data.orderNumber, total: data.total });
    } catch {
      notify.error("Sem conexão", { description: "Confira a internet e tente de novo. O pedido não será duplicado." });
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <div className="max-w-md mx-auto text-center py-16">
        <div className="mx-auto h-14 w-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center"><Check size={28} /></div>
        <h1 className="mt-4 text-xl font-semibold text-gray-900">Pedido {done.orderNumber} registrado</h1>
        <p className="text-gray-500 mt-1">Total {formatCurrency(done.total)} · estoque já atualizado</p>
        <div className="mt-6 flex flex-col sm:flex-row gap-2 justify-center">
          <Button variant="primary" size="lg" icon={Plus} onClick={reset} autoFocus>Novo pedido</Button>
          <ButtonLink href={`/admin/pedidos/${done.id}`} size="lg">Ver pedido</ButtonLink>
        </div>
      </div>
    );
  }

  const customerLabel =
    customer.mode === "existing" ? customer.customer.name : customer.mode === "new" ? customer.name || "Novo cliente" : UNIDENTIFIED_CUSTOMER;

  return (
    <div className="pb-28 lg:pb-0">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Novo pedido manual</h1>
          <p className="text-gray-500 text-sm mt-1">Venda feita fora do site. Preços e estoque vêm do cadastro.</p>
        </div>
        <div className="flex gap-1 rounded-xl bg-gray-100 p-1" role="radiogroup" aria-label="Canal da venda">
          {MANUAL_CHANNELS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={channel === c} onClick={() => setChannel(c)}
              className={cn("px-3 h-8 rounded-lg text-xs font-medium transition", channel === c ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-800")}>
              {CHANNEL_LABEL[c].split(" /")[0]}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5 min-w-0">
          {/* ── Produto ── */}
          <section className="rounded-2xl bg-white ring-1 ring-gray-200 p-4">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  ref={searchRef}
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onSearchKey}
                  placeholder="Nome, código ou bipe a etiqueta"
                  inputMode="search"
                  autoComplete="off"
                  className="w-full h-12 pl-10 pr-10 rounded-xl ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-base"
                  aria-label="Buscar produto"
                />
                {searching && <Loader2 size={16} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />}
              </div>
              <Button variant={scannerOpen ? "dark" : "secondary"} size="lg" icon={scannerOpen ? X : Camera} onClick={() => setScannerOpen((o) => !o)} className="h-12" aria-label={scannerOpen ? "Fechar câmera" : "Ler com a câmera"}>
                <span className="hidden sm:inline">{scannerOpen ? "Fechar" : "Câmera"}</span>
              </Button>
            </div>

            {scannerOpen && (
              <div className="mt-3">
                <CodeScanner onCode={(v) => { void resolveCode(v); }} onClose={() => setScannerOpen(false)} />
              </div>
            )}

            {/* Escolha da variação */}
            {picking && (
              <VariantPicker
                product={picking.product}
                inCart={(attrs) => lines.find((l) => l.key === `${picking.product.id}|${attrsKey(attrs)}`)?.quantity ?? 0}
                onCancel={() => setPicking(null)}
                onPick={(attrs) => { addLine(picking.product, attrs); setPicking(null); setQuery(""); setResults([]); searchRef.current?.focus(); }}
              />
            )}

            {!picking && results.length > 0 && (
              <ul className="mt-3 divide-y divide-gray-100 max-h-[360px] overflow-y-auto -mx-1">
                {results.map((p) => {
                  const out = p.variants.length ? p.variants.every((v) => v.stock <= 0) : p.stock <= 0;
                  return (
                    <li key={p.id}>
                      <button type="button" disabled={out} onClick={() => choose(p, null)}
                        className="w-full flex items-center gap-3 px-1 py-2.5 text-left rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed">
                        <OptimizedImg src={p.image} widths={[480]} alt="" className="h-12 w-12 rounded-lg object-cover bg-gray-100 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-gray-900 truncate">{p.name}</span>
                          <span className="block text-xs text-gray-500 truncate">
                            {p.category ? `${p.category} · ` : ""}{out ? "Sem estoque" : `${p.stock} em estoque`}{p.variants.length ? ` · ${p.attributes.map((a) => a.name).join(", ")}` : ""}
                          </span>
                        </span>
                        <span className="text-right shrink-0">
                          <span className="block text-sm font-semibold text-gray-900">{formatCurrency(p.price)}</span>
                          {p.regularPrice && <span className="block text-[11px] text-gray-400 line-through">{formatCurrency(p.regularPrice)}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {!picking && !searching && query.trim().length >= 2 && results.length === 0 && (
              <p className="mt-3 text-sm text-gray-500 px-1">Nenhum produto ativo encontrado. Aperte Enter para procurar como código.</p>
            )}
            {!picking && query.trim().length < 2 && lines.length === 0 && !scannerOpen && (
              <p className="mt-3 text-xs text-gray-400 px-1 flex items-center gap-1.5"><ScanLine size={14} /> Leitor USB/Bluetooth funciona direto neste campo.</p>
            )}
          </section>

          {/* ── Itens ── */}
          <section className="rounded-2xl bg-white ring-1 ring-gray-200">
            <header className="px-4 pt-4 pb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">Itens {itemCount > 0 && <span className="text-gray-400 font-normal">({itemCount})</span>}</h2>
              {lines.length > 0 && <Button variant="ghost" size="xs" onClick={() => setLines([])}>Limpar</Button>}
            </header>
            {lines.length === 0 ? (
              <p className="px-4 pb-5 text-sm text-gray-400">Nenhum produto ainda.</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {lines.map((l, i) => {
                  const max = stockOf(l.product, l.attributes);
                  return (
                    <li key={l.key} className="px-4 py-3 flex items-center gap-3">
                      <OptimizedImg src={l.product.image} widths={[480]} alt="" className="h-12 w-12 rounded-lg object-cover bg-gray-100 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-gray-900 truncate">{l.product.name}</p>
                        <p className="text-xs text-gray-500 truncate">{attrsLabel(l.attributes) || "Único"} · {formatCurrency(l.product.price)}</p>
                      </div>
                      <div className="flex items-center rounded-xl ring-1 ring-gray-200 shrink-0">
                        <button type="button" onClick={() => setQty(l.key, l.quantity - 1)} className="h-10 w-10 flex items-center justify-center text-gray-600 hover:bg-gray-50 rounded-l-xl" aria-label="Diminuir">
                          {l.quantity === 1 ? <Trash2 size={16} /> : <Minus size={16} />}
                        </button>
                        <input
                          value={l.quantity}
                          onChange={(e) => { const n = parseInt(e.target.value.replace(/\D/g, ""), 10); if (n > 0) setQty(l.key, n); }}
                          inputMode="numeric"
                          className="w-10 text-center text-sm font-semibold outline-none bg-transparent"
                          aria-label={`Quantidade de ${l.product.name}`}
                        />
                        <button type="button" onClick={() => setQty(l.key, l.quantity + 1)} disabled={l.quantity >= max} className="h-10 w-10 flex items-center justify-center text-gray-600 hover:bg-gray-50 rounded-r-xl disabled:opacity-30" aria-label="Aumentar">
                          <Plus size={16} />
                        </button>
                      </div>
                      <p className="w-24 text-right text-sm font-semibold text-gray-900 shrink-0 hidden sm:block">{formatCurrency(totals.lineTotals[i] ?? 0)}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* ── Resumo ── */}
        <aside className="space-y-4 lg:sticky lg:top-4 self-start">
          {/* Cliente */}
          <section className="rounded-2xl bg-white ring-1 ring-gray-200 p-4">
            <button type="button" onClick={() => setCustomerOpen((o) => !o)} className="w-full flex items-center gap-3 text-left">
              <span className="h-9 w-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-500 shrink-0"><User size={16} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] uppercase tracking-wide text-gray-400">Cliente (opcional)</span>
                <span className="block text-sm font-medium text-gray-900 truncate">{customerLabel}</span>
              </span>
              <ChevronDown size={16} className={cn("text-gray-400 transition", customerOpen && "rotate-180")} />
            </button>

            {customerOpen && (
              <div className="mt-3 space-y-2">
                {customer.mode === "new" ? (
                  <div className="space-y-2">
                    <input autoFocus value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} placeholder="Nome" className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                    <input value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} placeholder="Telefone / WhatsApp" inputMode="tel" className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                    {moreCustomerFields ? (
                      <>
                        <input value={customer.email} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} placeholder="E-mail" inputMode="email" className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                        <input value={customer.cpfCnpj} onChange={(e) => setCustomer({ ...customer, cpfCnpj: e.target.value })} placeholder="CPF / CNPJ" inputMode="numeric" className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                      </>
                    ) : (
                      <Button variant="ghost" size="xs" onClick={() => setMoreCustomerFields(true)}>+ E-mail e CPF</Button>
                    )}
                    <div className="flex gap-2 pt-1">
                      <Button size="sm" variant="dark" onClick={() => setCustomerOpen(false)} disabled={customer.name.trim().length < 2}>Usar</Button>
                      <Button size="sm" variant="ghost" onClick={() => setCustomer({ mode: "none" })}>Cancelar</Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <input value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} placeholder="Buscar por nome, telefone ou CPF" className="w-full h-10 px-3 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                    {customerHits.length > 0 && (
                      <ul className="max-h-48 overflow-y-auto divide-y divide-gray-100 rounded-lg ring-1 ring-gray-100">
                        {customerHits.map((c) => (
                          <li key={c.id}>
                            <button type="button" onClick={() => { setCustomer({ mode: "existing", customer: c }); setCustomerOpen(false); setCustomerQuery(""); }} className="w-full text-left px-3 py-2 hover:bg-gray-50">
                              <span className="block text-sm text-gray-900">{c.name}</span>
                              <span className="block text-xs text-gray-500">{[c.phone, c.email, c._count.orders ? `${c._count.orders} pedido(s)` : null].filter(Boolean).join(" · ")}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" icon={UserPlus} onClick={() => {
                        const q = customerQuery.trim();
                        const isPhone = /^[\d\s()+-]{8,}$/.test(q);
                        setCustomer({ mode: "new", name: isPhone ? "" : q, phone: isPhone ? q : "", email: "", cpfCnpj: "" });
                      }}>Cadastrar novo</Button>
                      {customer.mode !== "none" && <Button size="sm" variant="ghost" onClick={() => { setCustomer({ mode: "none" }); setCustomerOpen(false); }}>Sem identificar</Button>}
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          {/* Situação */}
          <section className="rounded-2xl bg-white ring-1 ring-gray-200 p-4">
            <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-2">Situação</p>
            <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Situação do pedido">
              {STATUS_OPTIONS.map((o) => (
                <button key={o.value} type="button" role="radio" aria-checked={status === o.value} onClick={() => setStatus(o.value)} title={o.hint}
                  className={cn("rounded-xl px-2 py-2 text-xs font-medium leading-tight ring-1 transition", status === o.value ? "bg-gray-900 text-white ring-gray-900" : "bg-white text-gray-600 ring-gray-200 hover:ring-gray-300")}>
                  {o.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-gray-400">{STATUS_OPTIONS.find((o) => o.value === status)?.hint}. Nenhuma cobrança é gerada.</p>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="block text-[11px] uppercase tracking-wide text-gray-400 mb-1">Data da venda</span>
                <input type="date" value={saleDate} max={today} min={minDate} onChange={(e) => setSaleDate(e.target.value || today)}
                  className="w-full h-9 px-2 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
              </label>
              {status !== "PENDING" && (
                <label className="block">
                  <span className="block text-[11px] uppercase tracking-wide text-gray-400 mb-1">Pago em</span>
                  <input type="date" value={paidDate || saleDate} max={today} min={minDate} onChange={(e) => setPaidDate(e.target.value === saleDate ? "" : e.target.value)}
                    className="w-full h-9 px-2 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm" />
                </label>
              )}
            </div>
            {dateWarning && <p className="mt-2 text-xs text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5">{dateWarning}</p>}

            {status !== "PENDING" && (
              <div className="mt-3">
                <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1.5">Forma de pagamento</p>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Forma de pagamento">
                  {MANUAL_PAYMENT_METHODS.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={payMethod === m} onClick={() => setPayMethod(m)}
                      className={cn("h-8 px-2.5 rounded-lg text-xs font-medium ring-1 transition", payMethod === m ? "bg-gray-900 text-white ring-gray-900" : "bg-white text-gray-600 ring-gray-200 hover:ring-gray-300")}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Totais */}
          <section className="rounded-2xl bg-white ring-1 ring-gray-200 p-4 space-y-2 text-sm">
            <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{formatCurrency(totals.subtotal)}</span></div>
            {showExtras ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-gray-600">Desconto</span>
                  <div className="flex items-center gap-1">
                    <div className="flex rounded-lg bg-gray-100 p-0.5 text-[11px]">
                      {(["VALUE", "PERCENT"] as const).map((t) => (
                        <button key={t} type="button" onClick={() => setDiscountType(t)} className={cn("px-2 h-6 rounded-md", discountType === t ? "bg-white shadow-sm text-gray-900" : "text-gray-500")}>{t === "VALUE" ? "R$" : "%"}</button>
                      ))}
                    </div>
                    <input value={discountText} onChange={(e) => setDiscountText(e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal" placeholder="0" className="w-20 h-8 px-2 text-right rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none" aria-label="Desconto" />
                  </div>
                </div>
                {totals.discount > 0 && <div className="flex justify-between text-emerald-700"><span>Desconto aplicado</span><span>− {formatCurrency(totals.discount)}</span></div>}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-gray-600">Entrega</span>
                  <input value={shippingText} onChange={(e) => setShippingText(e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal" placeholder="0,00" className="w-24 h-8 px-2 text-right rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none" aria-label="Valor da entrega" />
                </div>
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} placeholder="Observações (forma de pagamento, entrega…)" className="w-full px-3 py-2 rounded-lg ring-1 ring-gray-200 focus:ring-2 focus:ring-[var(--brand)] outline-none text-sm resize-none" />
              </>
            ) : (
              <button type="button" onClick={() => setShowExtras(true)} className="text-xs font-medium text-gray-500 hover:text-gray-800">+ Desconto, entrega ou observação</button>
            )}
            <div className="flex items-baseline justify-between pt-2 border-t border-gray-100">
              <span className="font-semibold text-gray-900">Total</span>
              <span className="text-2xl font-bold tracking-tight text-gray-900">{formatCurrency(totals.total)}</span>
            </div>
            <Button variant="primary" size="lg" fullWidth onClick={save} loading={saving} loadingText="Salvando…" disabled={lines.length === 0} className="hidden lg:inline-flex mt-1">
              Salvar pedido
            </Button>
          </section>
          <p className="hidden lg:block text-center text-xs text-gray-400"><Link href="/admin/pedidos?origem=MANUAL" className="hover:text-gray-700">Ver pedidos manuais</Link></p>
        </aside>
      </div>

      {/* Barra fixa no celular/tablet: total sempre visível */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-gray-200 px-4 py-3 flex items-center gap-3" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
        <div className="flex-1 min-w-0">
          <p className="text-[11px] text-gray-500">{itemCount} {itemCount === 1 ? "item" : "itens"}</p>
          <p className="text-xl font-bold text-gray-900 leading-tight">{formatCurrency(totals.total)}</p>
        </div>
        <Button variant="primary" size="lg" onClick={save} loading={saving} loadingText="Salvando…" disabled={lines.length === 0}>Salvar pedido</Button>
      </div>
    </div>
  );
}

/** Escolha da variação: um grupo de botões por atributo; combinações sem estoque ficam apagadas. */
function VariantPicker({ product, inCart, onPick, onCancel }: {
  product: SellableProduct;
  inCart: (attrs: Record<string, string>) => number;
  onPick: (attrs: Record<string, string>) => void;
  onCancel: () => void;
}) {
  // Atributos que existem na grade: primeiro na ordem do cadastro, depois qualquer outro da grade
  const gridNames = [...new Set(product.variants.flatMap((v) => Object.keys(v.attributes)))];
  const names = [...product.attributes.map((a) => a.name).filter((n) => gridNames.includes(n)), ...gridNames.filter((n) => !product.attributes.some((a) => a.name === n))];
  const valuesOf = (name: string) => {
    const inGrid = [...new Set(product.variants.map((v) => v.attributes[name]).filter(Boolean))];
    const order = product.attributes.find((a) => a.name === name)?.values ?? [];
    return [...order.filter((v) => inGrid.includes(v)), ...inGrid.filter((v) => !order.includes(v))];
  };
  // Atributo com uma opção só (ex.: a única cor) já vem marcado: menos um toque
  const [sel, setSel] = useState<Record<string, string>>(() =>
    Object.fromEntries(names.map((n) => [n, valuesOf(n)]).filter(([, v]) => v.length === 1).map(([n, v]) => [n, (v as string[])[0]]))
  );

  const available = (attrs: Record<string, string>) =>
    product.variants.filter((v) => Object.entries(attrs).every(([k, val]) => !val || v.attributes[k] === val)).reduce((s, v) => s + Math.max(0, v.stock - inCart(v.attributes)), 0);

  const complete = names.length > 0 && names.every((n) => sel[n]);
  const exact = complete ? product.variants.find((v) => names.every((n) => (v.attributes[n] ?? "") === sel[n])) : undefined;
  const left = exact ? exact.stock - inCart(exact.attributes) : 0;

  // Uma única variação com estoque possível → seleciona sozinha
  useEffect(() => {
    if (!complete) return;
    if (exact && left > 0) {
      const t = setTimeout(() => onPick(exact.attributes), 120);
      return () => clearTimeout(t);
    }
  }, [complete, exact, left, onPick]);

  return (
    <div className="mt-3 rounded-xl bg-gray-50 ring-1 ring-gray-200 p-3">
      <div className="flex items-center gap-3">
        <OptimizedImg src={product.image} widths={[480]} alt="" className="h-12 w-12 rounded-lg object-cover bg-gray-100" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-gray-900 truncate">{product.name}</p>
          <p className="text-xs text-gray-500">{formatCurrency(product.price)}</p>
        </div>
        <Button variant="ghost" size="iconSm" icon={X} onClick={onCancel} aria-label="Cancelar" />
      </div>
      {names.map((name) => {
        const values = valuesOf(name);
        return (
          <div key={name} className="mt-3">
            <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1.5">{name}</p>
            <div className="flex flex-wrap gap-1.5">
              {values.map((v) => {
                const qty = available({ ...sel, [name]: v });
                const active = sel[name] === v;
                return (
                  <button key={v} type="button" disabled={qty <= 0} onClick={() => setSel((s) => ({ ...s, [name]: active ? "" : v }))}
                    className={cn("min-w-11 h-10 px-3 rounded-lg text-sm font-medium ring-1 transition disabled:opacity-35 disabled:line-through",
                      active ? "bg-gray-900 text-white ring-gray-900" : "bg-white text-gray-800 ring-gray-200 hover:ring-gray-400")}>
                    {v}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {complete && (!exact || left <= 0) && <p className="mt-2 text-xs text-red-600">Esta combinação está sem estoque.</p>}
    </div>
  );
}
