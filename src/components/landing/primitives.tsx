// Primitivos da landing premium (clean-room): reveal on scroll, moldura de device e
// mini-mockups de produto para os cards. Puramente visuais/decorativos.
import { useEffect, useRef, useState, type ElementType, type ReactNode } from "react";
import { ArrowUpRight, Check } from "lucide-react";

/** Revela o conteúdo suavemente quando entra na viewport (uma vez). Respeita
 *  prefers-reduced-motion via CSS (.reveal/.reveal-stagger). */
export function Reveal({
  children, className = "", stagger = false, as: Tag = "div" as ElementType,
}: { children: ReactNode; className?: string; stagger?: boolean; as?: ElementType }) {
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => { for (const e of entries) if (e.isIntersecting) { setVisible(true); obs.disconnect(); } },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  const base = stagger ? "reveal-stagger" : "reveal";
  return (
    <Tag ref={ref} className={`${base}${visible ? " is-visible" : ""} ${className}`}>
      {children}
    </Tag>
  );
}

/** Moldura de celular (bezel) em volta de um mockup — ex.: o ChatMockup no hero. */
export function PhoneFrame({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`relative mx-auto w-full max-w-[310px] ${className}`}>
      <div className="rounded-[2.4rem] border border-white/12 bg-[#0a1a20] p-2.5 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)]">
        <div className="overflow-hidden rounded-[1.9rem] bg-white">{children}</div>
      </div>
    </div>
  );
}

/** Mini gráfico de fluxo (sparkline de área) — topo de card de recurso. */
export function MiniFlow() {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-white/45">Fluxo de caixa</p>
      <p className="font-display text-lg font-bold tabular-nums text-white">R$ 4.250,00</p>
      <svg viewBox="0 0 120 40" className="mt-1 h-10 w-full" preserveAspectRatio="none" aria-hidden>
        <defs>
          <linearGradient id="mf" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="hsl(var(--brand-green))" stopOpacity="0.5" />
            <stop offset="100%" stopColor="hsl(var(--brand-green))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d="M0,30 L20,26 L40,28 L60,16 L80,20 L100,8 L120,12 L120,40 L0,40 Z" fill="url(#mf)" />
        <path d="M0,30 L20,26 L40,28 L60,16 L80,20 L100,8 L120,12" fill="none" stroke="hsl(var(--brand-green))" strokeWidth="1.6" />
      </svg>
    </div>
  );
}

/** Mini seletor de categoria — topo de card "categorização". */
export function MiniCategory() {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-white/45">Categoria</p>
      <div className="mt-2 space-y-1.5">
        {[["Lazer", false], ["Alimentação", true], ["Moradia", false]].map(([n, on]) => (
          <div key={n as string} className={`flex items-center justify-between rounded-md px-2 py-1.5 text-xs ${on ? "bg-primary/20 text-white ring-1 ring-primary/40" : "text-white/60"}`}>
            <span>{n as string}</span>
            {on && <Check className="h-3.5 w-3.5 text-brand-green" />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Mini lançamento identificado — topo de card "identificação/rastreabilidade". */
export function MiniTxn() {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-white/45">Lançamento identificado</p>
      <div className="mt-2 flex items-center gap-2.5 rounded-md bg-white/[0.04] px-2.5 py-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-destructive/20 text-destructive">
          <ArrowUpRight className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-white">Supermercado Pague Menos</p>
          <p className="text-[10px] text-white/45">Alimentação · 05/08</p>
        </div>
        <span className="text-xs font-semibold tabular-nums text-white">− R$ 87,90</span>
      </div>
    </div>
  );
}
