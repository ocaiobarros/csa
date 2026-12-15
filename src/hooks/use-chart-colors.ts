// Resolve tokens de cor do tema (CSS vars) para strings hsl() CONCRETAS.
// Motivo: `fill="hsl(var(--success))"` NÃO resolve em atributo de apresentação SVG
// do recharts (var() só vale em propriedade CSS) → barra renderiza sem cor ("branca").
// Aqui lemos o valor computado e devolvemos `hsl(<triplet>)`, revalidando na troca de tema.
import { useEffect, useState } from "react";

const TOKENS = {
  success: "--success",
  destructive: "--destructive",
  turquoise: "--turquoise",
  muted: "--muted-foreground",
  border: "--border",
  card: "--card",
  foreground: "--foreground",
  warning: "--warning",
} as const;

export type ChartColors = Record<keyof typeof TOKENS, string>;

function readColors(): ChartColors {
  const cs = getComputedStyle(document.documentElement);
  const out = {} as ChartColors;
  for (const [k, v] of Object.entries(TOKENS)) {
    const raw = cs.getPropertyValue(v).trim();
    // token é um triplet "H S% L%"; se vier vazio (SSR/erro), cai num cinza neutro.
    out[k as keyof typeof TOKENS] = raw ? `hsl(${raw})` : "hsl(215 16% 47%)";
  }
  return out;
}

export function useChartColors(): ChartColors {
  const [colors, setColors] = useState<ChartColors>(readColors);
  useEffect(() => {
    const update = () => setColors(readColors());
    update();
    // troca de tema: o app carimba data-theme/class no <html>.
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", update);
    return () => { obs.disconnect(); mq.removeEventListener("change", update); };
  }, []);
  return colors;
}
