// Ouvido da Helena (30/11/2026): transcreve os áudios do WhatsApp. ElevenLabs (Scribe, a mesma chave da voz) primeiro;
// o Gemini do servidor fica de reserva. Quem está na obra fala mais do que escreve.
import { getSetting } from "../lib/settings";
import { logSystem } from "../lib/syslog";
import { transcribeAudio } from "../ai/client";

async function viaElevenLabs(b64: string, mime: string): Promise<string | null> {
  const k = ((await getSetting<{ elevenlabs?: string }>("executivo_ia_chaves").catch(() => null)) ?? {}).elevenlabs?.trim();
  if (!k) return null;
  try {
    const f = new FormData();
    f.append("model_id", "scribe_v1");
    f.append("language_code", "por");
    f.append("tag_audio_events", "false");
    f.append("file", new Blob([new Uint8Array(Buffer.from(b64, "base64"))], { type: mime.split(";")[0] || "audio/ogg" }), "audio.ogg");
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 45000);
    const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": k }, body: f, signal: ctrl.signal }).finally(() => clearTimeout(t));
    if (!r.ok) {
      await logSystem("executivo", "warn", "Transcrição (ElevenLabs) falhou", { status: r.status, erro: (await r.text().catch(() => "")).slice(0, 200) });
      return null;
    }
    const j = (await r.json()) as { text?: string };
    return j.text?.trim() || null;
  } catch (e) {
    await logSystem("executivo", "warn", "Transcrição (ElevenLabs) falhou", { erro: (e as Error).message });
    return null;
  }
}

export async function transcrever(b64: string, mime: string): Promise<string | null> {
  return (await viaElevenLabs(b64, mime)) ?? (await transcribeAudio(b64, mime))?.text?.trim() ?? null;
}
