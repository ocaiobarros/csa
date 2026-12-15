// Métricas in-process (§40–§42) — counters, gauges e histogramas com p50/p95/p99.
// Sem servidor Prometheus novo: um registry em memória exposto em /api/internal/metrics.
// Regras: labels de BAIXA cardinalidade apenas (class, layout, path, outcome).
// PROIBIDO usar user_id/tenant_id/document_id/CPF/transaction_id como label (§42).

const FORBIDDEN_LABELS = new Set(["user_id", "tenant_id", "document_id", "cpf", "transaction_id", "phone", "filename"]);

function labelKey(name: string, labels?: Record<string, string | number>): string {
  if (!labels) return name;
  const parts = Object.entries(labels)
    .filter(([k]) => !FORBIDDEN_LABELS.has(k))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`);
  return parts.length ? `${name}{${parts.join(",")}}` : name;
}

interface Hist { count: number; sum: number; samples: number[] }
const MAX_SAMPLES = 2048; // janela deslizante p/ quantis (memória limitada)

class Registry {
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private hists = new Map<string, Hist>();

  counter(name: string, inc = 1, labels?: Record<string, string | number>): void {
    const k = labelKey(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + inc);
  }
  gauge(name: string, value: number, labels?: Record<string, string | number>): void {
    this.gauges.set(labelKey(name, labels), value);
  }
  /** Observa uma duração/valor (ms) num histograma para quantis. */
  observe(name: string, value: number, labels?: Record<string, string | number>): void {
    const k = labelKey(name, labels);
    let h = this.hists.get(k);
    if (!h) { h = { count: 0, sum: 0, samples: [] }; this.hists.set(k, h); }
    h.count++; h.sum += value;
    if (h.samples.length < MAX_SAMPLES) h.samples.push(value);
    else h.samples[h.count % MAX_SAMPLES] = value; // reservoir simples
  }

  private static quantile(sorted: number[], q: number): number {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
    return sorted[idx];
  }

  /** Snapshot JSON (para o endpoint /metrics). Histogramas expõem p50/p95/p99. */
  snapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = { counters: {}, gauges: {}, histograms: {} };
    for (const [k, v] of this.counters) (out.counters as Record<string, number>)[k] = v;
    for (const [k, v] of this.gauges) (out.gauges as Record<string, number>)[k] = v;
    for (const [k, h] of this.hists) {
      const s = [...h.samples].sort((a, b) => a - b);
      (out.histograms as Record<string, unknown>)[k] = {
        count: h.count,
        avg: h.count ? Math.round((h.sum / h.count) * 100) / 100 : 0,
        p50: Math.round(Registry.quantile(s, 0.5) * 100) / 100,
        p95: Math.round(Registry.quantile(s, 0.95) * 100) / 100,
        p99: Math.round(Registry.quantile(s, 0.99) * 100) / 100,
      };
    }
    return out;
  }
}

export const metrics = new Registry();
