import { ChevronLeft, Video, Phone, MoreVertical, CheckCheck, Smile, Paperclip, Camera, Mic } from "lucide-react";

export interface ChatMsg {
  from: "user" | "bot";
  text?: string;
  time: string;
  /** Renderiza uma "foto" ilustrativa de nota/comprovante no balão. */
  image?: "receipt";
}

// Miniatura ilustrativa de uma nota/comprovante (só CSS, sem asset externo).
function ReceiptThumb() {
  return (
    <div className="mb-1 w-[190px] overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-black/5">
      <div className="space-y-1.5 p-3">
        <div className="mx-auto h-2 w-20 rounded-full bg-neutral-300" />
        <div className="mx-auto mb-1 h-1.5 w-28 rounded-full bg-neutral-200" />
        <div className="flex justify-between"><span className="h-1.5 w-16 rounded-full bg-neutral-200" /><span className="h-1.5 w-8 rounded-full bg-neutral-200" /></div>
        <div className="flex justify-between"><span className="h-1.5 w-20 rounded-full bg-neutral-200" /><span className="h-1.5 w-8 rounded-full bg-neutral-200" /></div>
        <div className="flex justify-between"><span className="h-1.5 w-12 rounded-full bg-neutral-200" /><span className="h-1.5 w-8 rounded-full bg-neutral-200" /></div>
        <div className="my-1 border-t border-dashed border-neutral-300" />
        <div className="flex items-center justify-between">
          <span className="h-2.5 w-14 rounded-full bg-neutral-400" />
          <span className="h-2.5 w-12 rounded-full bg-[#4FAE3A]" />
        </div>
      </div>
      {/* borda serrilhada da base do cupom */}
      <div className="h-2 w-full [background:radial-gradient(circle_at_6px_-2px,transparent_5px,white_5px)] [background-size:12px_8px]" />
    </div>
  );
}

/**
 * ChatMockup — demonstração ilustrativa de uma conversa com o bot no WhatsApp,
 * fiel à interface real do app: barra de contato com ícones de chamada,
 * separador de data, balões com "rabinho", horário e tique duplo azul (lido),
 * e barra de digitação. Assinatura visual da landing — mostra o produto em
 * ação. Puramente decorativa; as mensagens são ilustrativas.
 */
export function ChatMockup({ messages }: { messages: ChatMsg[] }) {
  return (
    <div className="mx-auto w-full max-w-sm">
      <div className="overflow-hidden rounded-[2.25rem] border-[6px] border-neutral-900 bg-neutral-900 shadow-2xl dark:border-neutral-950">
        <div className="overflow-hidden rounded-[1.75rem]">
          {/* Barra de contato (verde WhatsApp) */}
          <div className="flex items-center gap-2 bg-[#008069] px-3 py-2.5 text-white dark:bg-[#202c33]">
            <ChevronLeft className="h-5 w-5 shrink-0 opacity-90" />
            <img src="/brand/capivara-mark.png" alt="" className="h-9 w-9 rounded-full bg-white/95 object-cover p-0.5" aria-hidden />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[15px] font-semibold">CSA-Infra+ Money</p>
              <p className="text-[11px] text-white/80">online</p>
            </div>
            <Video className="h-5 w-5 shrink-0 opacity-90" />
            <Phone className="ml-1 h-[18px] w-[18px] shrink-0 opacity-90" />
            <MoreVertical className="ml-1 h-5 w-5 shrink-0 opacity-90" />
          </div>

          {/* Conversa — fundo bege (claro) / grafite (escuro) com textura sutil */}
          <div className="space-y-1.5 bg-[#efeae2] px-3 py-3 [background-image:radial-gradient(rgba(0,0,0,0.035)_1px,transparent_1px)] [background-size:20px_20px] dark:bg-[#0b141a] dark:[background-image:radial-gradient(rgba(255,255,255,0.03)_1px,transparent_1px)]">
            {/* separador de data */}
            <div className="flex justify-center py-1">
              <span className="rounded-md bg-white/90 px-2.5 py-1 text-[11px] font-medium uppercase text-[#54656f] shadow-xs dark:bg-[#182229] dark:text-[#8696a0]">
                Hoje
              </span>
            </div>

            {messages.map((m, i) => {
              const isUser = m.from === "user";
              return (
                <div key={i} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`relative max-w-[82%] px-2.5 pb-1.5 pt-1.5 text-[14.5px] shadow-xs ${
                      isUser
                        ? "rounded-lg rounded-tr-none bg-[#d9fdd3] text-[#111b21] dark:bg-[#005c4b] dark:text-[#e9edef]"
                        : "rounded-lg rounded-tl-none bg-white text-[#111b21] dark:bg-[#202c33] dark:text-[#e9edef]"
                    }`}
                  >
                    {/* "rabinho" do balão */}
                    <span
                      aria-hidden
                      className={`absolute top-0 h-0 w-0 border-[6px] border-transparent ${
                        isUser
                          ? "right-[-6px] border-l-[#d9fdd3] border-t-[#d9fdd3] dark:border-l-[#005c4b] dark:border-t-[#005c4b]"
                          : "left-[-6px] border-r-white border-t-white dark:border-r-[#202c33] dark:border-t-[#202c33]"
                      }`}
                    />
                    {m.image === "receipt" && <ReceiptThumb />}
                    {m.text && <span className="whitespace-pre-line leading-snug">{m.text}</span>}
                    <span className={`float-right ml-2 mt-1.5 flex translate-y-0.5 items-center gap-1 text-[10.5px] ${isUser ? "text-[#667781] dark:text-[#aebac1]" : "text-[#667781] dark:text-[#8696a0]"}`}>
                      {m.time}
                      {isUser && <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" />}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Barra de digitação */}
          <div className="flex items-center gap-2 bg-[#f0f2f5] px-2.5 py-2 dark:bg-[#202c33]">
            <div className="flex flex-1 items-center gap-2 rounded-full bg-white px-3 py-2 dark:bg-[#2a3942]">
              <Smile className="h-5 w-5 shrink-0 text-[#54656f] dark:text-[#8696a0]" />
              <span className="flex-1 text-[13px] text-[#8696a0]">Mensagem</span>
              <Paperclip className="h-[18px] w-[18px] shrink-0 text-[#54656f] dark:text-[#8696a0]" />
              <Camera className="h-[18px] w-[18px] shrink-0 text-[#54656f] dark:text-[#8696a0]" />
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white dark:bg-[#00a884]">
              <Mic className="h-5 w-5" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
