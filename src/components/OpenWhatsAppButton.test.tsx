import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { OpenWhatsAppButton } from "./OpenWhatsAppButton";
import { WHATSAPP_DEFAULT_MESSAGE } from "@/lib/whatsapp";

describe("OpenWhatsAppButton", () => {
  beforeEach(() => {
    // Estado limpo do Plausible entre os testes.
    (window as unknown as { plausible?: unknown }).plausible = undefined;
  });

  it("renderiza um link visível para o wa.me do número oficial, abrindo em nova aba", () => {
    render(<OpenWhatsAppButton source="test" />);
    const link = screen.getByTestId("open-whatsapp") as HTMLAnchorElement;
    expect(link).toBeInTheDocument();
    expect(link.getAttribute("href")).toBe(
      `https://wa.me/556781462379?text=${encodeURIComponent(WHATSAPP_DEFAULT_MESSAGE)}`,
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.textContent).toContain("Abrir CSA-Infra+ Money no WhatsApp");
  });

  it("usa o rótulo customizado quando fornecido", () => {
    render(<OpenWhatsAppButton source="test" label="Começar pelo WhatsApp" />);
    expect(screen.getByTestId("open-whatsapp").textContent).toContain("Começar pelo WhatsApp");
  });

  it("dispara o evento de analytics com o source no clique (sem PII)", () => {
    const spy = vi.fn();
    (window as unknown as { plausible?: unknown }).plausible = spy;
    render(<OpenWhatsAppButton source="payment_success" />);
    fireEvent.click(screen.getByTestId("open-whatsapp"));
    expect(spy).toHaveBeenCalledWith("whatsapp_cta_clicked", { props: { source: "payment_success" } });
  });
});
