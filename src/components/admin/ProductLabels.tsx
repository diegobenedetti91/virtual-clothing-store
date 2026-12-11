"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Printer, Trash2, Plus } from "lucide-react";
import { Button } from "@/components/admin/ui/Button";
import { notify, confirmDialog } from "@/lib/notify";
import { formatCurrency } from "@/lib/utils";

interface CodeRow { id: string; code: string; type: string; variantKey: string; label: string; current: boolean }
interface Data {
  product: { id: string; name: string; slug: string; price: number };
  codes: CodeRow[];
  variants: { key: string; label: string; attributes: Record<string, string> }[];
}

/** QR Code em SVG (gerado no navegador pela mesma biblioteca do leitor). */
function QrSvg({ value, size = 96 }: { value: string; size?: number }) {
  const [svg, setSvg] = useState<string>("");
  useEffect(() => {
    let alive = true;
    import("@zxing/browser").then(({ BrowserQRCodeSvgWriter }) => {
      if (!alive) return;
      const el = new BrowserQRCodeSvgWriter().write(value, size, size);
      setSvg(el.outerHTML);
    });
    return () => { alive = false; };
  }, [value, size]);
  return <div style={{ width: size, height: size }} aria-label={`QR Code ${value}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/**
 * Etiquetas com QR Code por variação. O QR contém só o código interno (ex.: VC7K2M9QXA), que o
 * pedido manual reconhece pela câmera ou por leitor USB. EAN do fornecedor também pode ser ligado.
 */
export default function ProductLabels({ productId }: { productId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [ean, setEan] = useState({ code: "", variantKey: "" });

  const load = () =>
    fetch(`/api/admin/produtos/${productId}/codigos`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Data | null) => { setData(d); if (d) setEan((e) => ({ ...e, variantKey: e.variantKey || d.variants[0]?.key || "" })); });

  useEffect(() => { void load(); }, [productId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <p className="text-sm text-gray-400">Carregando…</p>;

  const internal = data.codes.filter((c) => c.type === "INTERNAL" && c.current);
  const eans = data.codes.filter((c) => c.type === "EAN");
  const labels = internal.flatMap((c) => Array.from({ length: Math.max(0, copies[c.id] ?? 1) }, (_, i) => ({ ...c, n: i })));

  const addEan = async () => {
    const variant = data.variants.find((v) => v.key === ean.variantKey);
    const res = await fetch(`/api/admin/produtos/${productId}/codigos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: ean.code, attributes: variant?.attributes ?? {} }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { notify.error("Código não ligado", { description: body.error }); return; }
    notify.success("Código ligado");
    setEan((e) => ({ ...e, code: "" }));
    void load();
  };

  const removeEan = async (c: CodeRow) => {
    if (!(await confirmDialog({ title: "Remover código?", message: `${c.code} deixa de identificar ${data.product.name}${c.label ? ` (${c.label})` : ""}.`, confirmText: "Remover", tone: "danger" }))) return;
    const res = await fetch(`/api/admin/produtos/${productId}/codigos?codeId=${c.id}`, { method: "DELETE" });
    if (res.ok) void load(); else notify.error("Não foi possível remover");
  };

  return (
    <div className="space-y-5">
      <style>{`@media print {
        body * { visibility: hidden !important; }
        #label-sheet, #label-sheet * { visibility: visible !important; }
        #label-sheet { position: absolute; inset: 0 auto auto 0; padding: 0; gap: 4mm; }
        @page { margin: 6mm; }
      }`}</style>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/admin/produtos/${productId}`} className="inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-900 mb-2"><ArrowLeft size={13} /> Produto</Link>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Etiquetas · {data.product.name}</h1>
          <p className="text-gray-500 text-sm mt-1">Cada variação tem um código próprio. Bipe a etiqueta no pedido manual para lançar a peça certa.</p>
        </div>
        <Button variant="primary" icon={Printer} onClick={() => window.print()} disabled={labels.length === 0}>Imprimir {labels.length} etiqueta{labels.length === 1 ? "" : "s"}</Button>
      </div>

      <section className="bg-white rounded-2xl border border-gray-200/70 p-5">
        <h2 className="text-[15px] font-semibold text-gray-900 mb-3">Quantas de cada</h2>
        <ul className="divide-y divide-gray-100">
          {internal.map((c) => (
            <li key={c.id} className="py-2 flex items-center gap-3">
              <span className="flex-1 text-sm text-gray-800">{c.label || "Único"} <span className="font-mono text-xs text-gray-400 ml-1">{c.code}</span></span>
              <input type="number" min={0} max={200} value={copies[c.id] ?? 1} onChange={(e) => setCopies({ ...copies, [c.id]: Math.min(200, Math.max(0, parseInt(e.target.value || "0", 10))) })} className="w-20 h-9 px-2 text-right rounded-lg ring-1 ring-gray-200 text-sm" aria-label={`Cópias de ${c.label || "Único"}`} />
            </li>
          ))}
        </ul>
      </section>

      <section className="bg-white rounded-2xl border border-gray-200/70 p-5">
        <h2 className="text-[15px] font-semibold text-gray-900">Código de barras do fornecedor (opcional)</h2>
        <p className="text-xs text-gray-500 mt-0.5 mb-3">Se a peça já vem com EAN, ligue-o à variação para bipar sem etiqueta nova.</p>
        <div className="flex flex-wrap gap-2">
          {data.variants.length > 1 && (
            <select value={ean.variantKey} onChange={(e) => setEan({ ...ean, variantKey: e.target.value })} className="h-9 px-2 rounded-lg ring-1 ring-gray-200 text-sm bg-white" aria-label="Variação">
              {data.variants.map((v) => <option key={v.key} value={v.key}>{v.label || "Único"}</option>)}
            </select>
          )}
          <input value={ean.code} onChange={(e) => setEan({ ...ean, code: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addEan(); } }} placeholder="Bipe ou digite o código" className="h-9 px-3 rounded-lg ring-1 ring-gray-200 text-sm flex-1 min-w-[180px]" />
          <Button icon={Plus} onClick={addEan} disabled={!ean.code.trim()}>Ligar</Button>
        </div>
        {eans.length > 0 && (
          <ul className="mt-3 divide-y divide-gray-100">
            {eans.map((c) => (
              <li key={c.id} className="py-2 flex items-center gap-3 text-sm">
                <span className="font-mono text-gray-800">{c.code}</span>
                <span className="text-gray-500 flex-1">{c.label || "Único"}{!c.current && " · variação não existe mais"}</span>
                <Button variant="dangerGhost" size="iconSm" icon={Trash2} onClick={() => removeEan(c)} aria-label={`Remover ${c.code}`} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Folha de etiquetas (é o que sai na impressão) */}
      <div id="label-sheet" className="flex flex-wrap gap-3">
        {labels.map((c) => (
          <div key={`${c.id}-${c.n}`} className="w-[50mm] h-[30mm] bg-white border border-gray-300 rounded-md px-2 py-1.5 flex items-center gap-2 overflow-hidden break-inside-avoid">
            <QrSvg value={c.code} size={84} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="text-[9px] font-semibold text-gray-900 line-clamp-2">{data.product.name}</p>
              {c.label && <p className="text-[10px] font-bold text-gray-900 mt-0.5">{c.label}</p>}
              <p className="text-[9px] text-gray-700 mt-0.5">{formatCurrency(data.product.price)}</p>
              <p className="font-mono text-[8px] text-gray-500 mt-0.5">{c.code}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
