import { describe, it, expect } from "vitest";
import { WHATSAPP_NUMBER, WHATSAPP_DEFAULT_MESSAGE, whatsappUrl } from "./whatsapp";

describe("whatsapp deep link", () => {
  it("usa o número público oficial do bot (default embutido)", () => {
    // Sem VITE_WHATSAPP_NUMBER no ambiente de teste → cai no default oficial.
    expect(WHATSAPP_NUMBER).toBe("556781462379");
  });

  it("número é só dígitos, em formato internacional (DDI+DDD+número)", () => {
    expect(WHATSAPP_NUMBER).toMatch(/^\d{12,13}$/); // 55 + DDD + número
    expect(WHATSAPP_NUMBER.startsWith("55")).toBe(true); // Brasil
  });

  it("monta o wa.me com a mensagem padrão URL-encoded", () => {
    const url = whatsappUrl();
    expect(url).toBe(
      `https://wa.me/556781462379?text=${encodeURIComponent(WHATSAPP_DEFAULT_MESSAGE)}`,
    );
    // Não pode vazar espaço/acento/emoji crus na querystring.
    expect(url).not.toMatch(/\s/);
    // Round-trip preserva o texto original exatamente.
    const encoded = url.split("?text=")[1];
    expect(decodeURIComponent(encoded)).toBe(WHATSAPP_DEFAULT_MESSAGE);
  });

  it("codifica corretamente acentos, cifrão e emoji", () => {
    const msg = "Gastei R$ 32 no almoço 🍽️";
    const url = whatsappUrl(msg);
    expect(url.startsWith("https://wa.me/556781462379?text=")).toBe(true);
    expect(url).not.toContain(" ");
    expect(url).not.toContain("ç");
    expect(decodeURIComponent(url.split("?text=")[1])).toBe(msg);
  });

  it("sem mensagem, abre a conversa sem querystring", () => {
    expect(whatsappUrl("")).toBe("https://wa.me/556781462379");
    expect(whatsappUrl("   ")).toBe("https://wa.me/556781462379");
  });

  it("o link público não contém dados sensíveis (JWT, e-mail, id)", () => {
    const url = whatsappUrl();
    expect(url).not.toMatch(/@/); // sem e-mail
    expect(url).not.toMatch(/eyJ/); // sem JWT
    expect(url).not.toMatch(/token|bearer|user_id/i);
  });
});
