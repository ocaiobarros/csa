// Voz da Helena (30/11/2026): ElevenLabs, ligada pelo painel (chave, voz, liga/desliga).
// O texto que a IA escreveu vira mensagem de voz do WhatsApp (OGG/Opus, a "bolinha" de áudio).
// Falhou (sem crédito, fora do ar)? A Helena manda só o texto, como antes.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSetting, setSetting } from "../lib/settings";
import { logSystem } from "../lib/syslog";

const API = "https://api.elevenlabs.io/v1";
const MODELO = "eleven_multilingual_v2";

interface Ajuste { ativa?: boolean; voz_id?: string; voz_nome?: string }
interface Chaves { elevenlabs?: string; redacao?: string }

export async function ajusteVoz(): Promise<Required<Ajuste>> {
  const a = (await getSetting<Ajuste>("executivo_voz").catch(() => null)) ?? {};
  return { ativa: !!a.ativa, voz_id: a.voz_id ?? "", voz_nome: a.voz_nome ?? "" };
}
export async function salvarAjusteVoz(p: Ajuste): Promise<void> {
  await setSetting("executivo_voz", { ...(await ajusteVoz()), ...p });
}
async function chave(): Promise<string> {
  return ((await getSetting<Chaves>("executivo_ia_chaves").catch(() => null)) ?? {}).elevenlabs?.trim() || process.env.ELEVENLABS_API_KEY || "";
}
export async function salvarChaveVoz(k: string | null): Promise<void> {
  const atual = (await getSetting<Chaves>("executivo_ia_chaves").catch(() => null)) ?? {};
  await setSetting("executivo_ia_chaves", { ...atual, elevenlabs: k ?? undefined });
}
export async function finalChaveVoz(): Promise<string | null> {
  const k = await chave();
  return k ? k.slice(-4) : null;
}

export interface Voz { id: string; nome: string; descricao: string; amostra: string | null; ptbr: boolean; feminina: boolean }

export async function listarVozes(k?: string): Promise<{ ok: true; vozes: Voz[] } | { ok: false; erro: string }> {
  const c = k ?? (await chave());
  if (!c) return { ok: false, erro: "Sem chave." };
  try {
    const r = await fetch(`${API}/voices`, { headers: { "xi-api-key": c } });
    const j = (await r.json().catch(() => null)) as { voices?: { voice_id: string; name: string; labels?: Record<string, string>; preview_url?: string; description?: string }[]; detail?: { message?: string } | string } | null;
    if (!r.ok) return { ok: false, erro: typeof j?.detail === "string" ? j.detail : j?.detail?.message || `HTTP ${r.status}` };
    const vozes = (j?.voices ?? []).map((v) => {
      const l = v.labels ?? {};
      const tudo = `${Object.values(l).join(" ")} ${v.name} ${v.description ?? ""}`.toLowerCase();
      return { id: v.voice_id, nome: v.name, descricao: [l.gender, l.accent, l.age, l.language, l.use_case].filter(Boolean).join(" · "),
        amostra: v.preview_url ?? null, ptbr: /brazil|brasil|portugu|pt-br|\bpt\b/.test(tudo), feminina: /female|feminin|mulher/.test(tudo) };
    });
    vozes.sort((a, b) => Number(b.ptbr && b.feminina) - Number(a.ptbr && a.feminina) || Number(b.ptbr) - Number(a.ptbr) || Number(b.feminina) - Number(a.feminina));
    return { ok: true, vozes };
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
}

/** Texto do WhatsApp → fala: sem marcação, sem emoji, e "R$ 65 mil" dito como "65 mil reais". */
export function paraFala(t: string): string {
  return t
    .replace(/[*_~`]/g, "")
    .replace(/\p{Extended_Pictographic}|️/gu, "")
    .replace(/R\$\s?(\d[\d.]*(?:,\d+)?(?:\s(?:mil|milhão|milhões))?)/g, "$1 reais")
    .replace(/(\d),00 reais/g, "$1 reais")
    // "4 h" → "4 horas" (só depois de número: "há" e palavras com acento não podem ser tocadas)
    .replace(/(\d)\s?h(?![\p{L}\p{N}])/gu, "$1 horas")
    // nomes em maiúsculas (BIOFLEX, IMPORCATE) seriam soletrados: viram "Bioflex"; siglas curtas (MS, CSA) ficam
    .replace(/(?<![\p{L}])[\p{Lu}]{4,}(?![\p{L}])/gu, (w) => w[0] + w.slice(1).toLowerCase())
    .replace(/\bSr\.\s/g, "Senhor ")
    .replace(/\bSra\.\s/g, "Senhora ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((ok, falha) => execFile("ffmpeg", args, { timeout: 30000 }, (e) => (e ? falha(e) : ok())));
}

/** Gera o áudio em MP3 (para o painel ouvir) ou OGG/Opus (mensagem de voz do WhatsApp). null se não deu. */
export async function sintetizar(texto: string, formato: "mp3" | "ogg", vozId?: string): Promise<Buffer | null> {
  const c = await chave();
  const a = await ajusteVoz();
  const voz = vozId || a.voz_id;
  if (!c || !voz) return null;
  try {
    const r = await fetch(`${API}/text-to-speech/${encodeURIComponent(voz)}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": c, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text: paraFala(texto), model_id: MODELO, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true } }),
    });
    if (!r.ok) {
      const e = await r.text().catch(() => "");
      await logSystem("executivo", "warn", "Voz (ElevenLabs) falhou", { status: r.status, erro: e.slice(0, 300) });
      return null;
    }
    const mp3 = Buffer.from(await r.arrayBuffer());
    if (formato === "mp3") return mp3;
    const dir = await mkdtemp(join(tmpdir(), "helena-"));
    try {
      await writeFile(join(dir, "a.mp3"), mp3);
      await ffmpeg(["-y", "-loglevel", "error", "-i", join(dir, "a.mp3"), "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", "-application", "voip", join(dir, "a.ogg")]);
      return await readFile(join(dir, "a.ogg"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } catch (e) {
    await logSystem("executivo", "warn", "Voz (ElevenLabs) falhou", { erro: (e as Error).message });
    return null;
  }
}
