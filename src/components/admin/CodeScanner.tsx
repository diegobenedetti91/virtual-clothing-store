"use client";

import { useEffect, useRef, useState } from "react";
import { CameraOff, X } from "lucide-react";
import { Button } from "@/components/admin/ui/Button";

/**
 * Leitor de QR Code / código de barras pela câmera (traseira, quando houver).
 * A biblioteca (@zxing/browser) só é baixada quando o leitor abre — não pesa no resto do admin.
 * Sem câmera ou sem permissão: mostra o motivo; a busca por nome/código continua disponível.
 */
export default function CodeScanner({ onCode, onClose }: { onCode: (value: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const onCodeRef = useRef(onCode);
  useEffect(() => { onCodeRef.current = onCode; }, [onCode]);

  useEffect(() => {
    let stopped = false;
    let controls: { stop: () => void } | null = null;
    // A câmera lê o mesmo código várias vezes por segundo: ignora repetição por 2,5 s
    let last = { value: "", at: 0 };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(window.isSecureContext ? "Este navegador não dá acesso à câmera." : "A câmera só funciona com o site em HTTPS.");
        setStarting(false);
        return;
      }
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (stopped || !videoRef.current) return;
        const reader = new BrowserMultiFormatReader();
        controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: "environment" } }, audio: false },
          videoRef.current,
          (result) => {
            if (!result) return;
            const value = result.getText();
            const now = Date.now();
            if (value === last.value && now - last.at < 2500) return;
            last = { value, at: now };
            if (navigator.vibrate) navigator.vibrate(60);
            onCodeRef.current(value);
          }
        );
        if (stopped) controls.stop();
      } catch (e) {
        const name = (e as { name?: string })?.name;
        setError(
          name === "NotAllowedError" ? "Permissão da câmera negada. Libere nas configurações do navegador ou use a busca."
            : name === "NotFoundError" || name === "OverconstrainedError" ? "Nenhuma câmera encontrada neste aparelho. Use a busca ou um leitor USB."
              : "Não foi possível abrir a câmera. Use a busca por nome ou código."
        );
      } finally {
        if (!stopped) setStarting(false);
      }
    })();

    return () => {
      stopped = true;
      controls?.stop();
    };
  }, []);

  return (
    <div className="rounded-2xl overflow-hidden bg-gray-950 relative">
      {error ? (
        <div className="flex flex-col items-center justify-center text-center gap-2 px-6 py-10 text-gray-200">
          <CameraOff size={28} className="text-gray-400" />
          <p className="text-sm">{error}</p>
          <Button size="sm" variant="secondary" onClick={onClose} className="mt-2">Fechar câmera</Button>
        </div>
      ) : (
        <>
          <video ref={videoRef} className="w-full aspect-[4/3] sm:aspect-video object-cover" muted playsInline />
          {/* Mira */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-3/5 max-w-[280px] aspect-square rounded-2xl ring-2 ring-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
          <p className="absolute bottom-3 inset-x-0 text-center text-xs text-white/90">
            {starting ? "Abrindo a câmera…" : "Aponte para o QR Code ou código de barras"}
          </p>
        </>
      )}
      <button type="button" onClick={onClose} aria-label="Fechar câmera" className="absolute top-2 right-2 h-9 w-9 rounded-full bg-black/50 text-white flex items-center justify-center hover:bg-black/70">
        <X size={18} />
      </button>
    </div>
  );
}
