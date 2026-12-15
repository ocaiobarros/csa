// Home pública premium (clean-room): reproduz o TEMPLATE/ritmo/animações de uma
// referência de mercado (hero dark → trust strip → seções alternadas com mockups →
// banda de CTA → grid de recursos → prova honesta → pricing → FAQ → footer), mas com
// marca e conteúdo 100% CSA-Infra+. SEM personas de marca alheia, SEM Open Finance (import
// determinístico de extratos no lugar) e SEM métricas/depoimentos inventados.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { openCookiePreferences } from "@/lib/consent";
import { Logo } from "@/components/Logo";
import { ChatMockup } from "@/components/landing/ChatMockup";
import { PanelMockup } from "@/components/landing/PanelMockup";
import { Reveal, PhoneFrame, MiniFlow, MiniCategory, MiniTxn } from "@/components/landing/primitives";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import {
  MessageCircle, Mic, Camera, ScanLine, Bell, LayoutDashboard, Scale, ShieldCheck, Sparkles,
  FileText, Tags, Repeat, ArrowRight, Check, CheckCircle2, Wallet, CalendarClock,
} from "lucide-react";

const DarkEyebrow = ({ children, icon: Icon }: { children: React.ReactNode; icon?: React.ComponentType<{ className?: string }> }) => (
  <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-semibold text-white/80">
    {Icon ? <Icon className="h-3.5 w-3.5 text-brand-green" /> : <span className="h-1.5 w-1.5 rounded-full bg-brand-green" />}
    {children}
  </span>
);
const LightEyebrow = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/5 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-primary">
    <span className="h-1.5 w-1.5 rounded-full bg-primary" /> {children}
  </span>
);
const Grad = ({ children }: { children: React.ReactNode }) => (
  <span className="bg-gradient-to-r from-brand-green via-brand-turquoise to-brand-green bg-clip-text text-transparent">{children}</span>
);
const Chip = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-2 rounded-full border border-primary/15 bg-primary/[0.06] px-3.5 py-2 text-sm font-medium text-[#1c2a31]">
    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-primary"><Check className="h-3 w-3" /></span>
    {children}
  </span>
);

const LandingPage = () => {
  const { data: pricing } = useQuery({ queryKey: ["public-pricing"], queryFn: () => api.publicPricing(), staleTime: 5 * 60_000 });
  const price = pricing?.price ?? 9.99;
  const priceLabel = price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <div className="min-h-screen bg-[#0b1c22] text-white">
      {/* NAV */}
      <nav className="sticky top-0 z-50 border-b border-white/10 bg-[#0b1c22]/85 backdrop-blur-md">
        <div className="container mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Logo variant="inline" size="sm" withMark />
          <div className="hidden items-center gap-7 md:flex">
            {[["Financeiro", "#financeiro"], ["Painel", "#painel"], ["Importar", "#importar"], ["Preços", "#precos"], ["FAQ", "#faq"]].map(([t, h]) => (
              <a key={h} href={h} className="focus-ring text-sm text-white/70 transition-colors hover:text-white">{t}</a>
            ))}
          </div>
          <Button asChild size="sm" className="bg-brand-orange text-[#3a2600] hover:bg-brand-orange/90">
            <Link to="/register">Garanta já <ArrowRight className="ml-1 h-4 w-4" /></Link>
          </Button>
        </div>
      </nav>

      {/* HERO (dark) */}
      <header className="relative overflow-hidden bg-gradient-to-b from-[#0a181e] via-[#0c2029] to-[#0b1c22]">
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
          <div className="absolute -top-24 right-[-8rem] h-[28rem] w-[28rem] rounded-full bg-brand-green/[0.12] blur-3xl" />
          <div className="absolute top-24 -left-24 h-80 w-80 rounded-full bg-brand-turquoise/[0.10] blur-3xl" />
          <div className="absolute inset-0 opacity-60 [background-image:radial-gradient(rgba(255,255,255,0.05)_1px,transparent_1px)] [background-size:26px_26px] [mask-image:radial-gradient(ellipse_at_top,black,transparent_72%)]" />
        </div>
        <div className="container mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:py-20 lg:grid-cols-2 lg:py-24">
          <Reveal className="text-center lg:text-left">
            <DarkEyebrow icon={MessageCircle}>Seu assessor financeiro no WhatsApp</DarkEyebrow>
            <h1 className="mt-5 text-balance font-display text-4xl font-bold leading-[1.06] tracking-tight sm:text-5xl lg:text-[3.5rem]">
              Seu dinheiro sob controle, <Grad>direto no WhatsApp.</Grad>
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-lg leading-relaxed text-white/65 lg:mx-0">
              Fale por texto, áudio ou foto da notinha. O CSA-Infra+ lê, categoriza e organiza tudo num painel
              claro — e ainda lê seus extratos e avisa seus prazos. Sem planilha, sem complicação.
            </p>
            <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row lg:justify-start">
              <Button asChild size="lg" className="h-12 bg-brand-orange px-7 text-base font-semibold text-[#3a2600] hover:bg-brand-orange/90">
                <Link to="/register">Garanta já por {priceLabel}/mês <ArrowRight className="ml-1 h-5 w-5" /></Link>
              </Button>
              <p className="text-sm text-white/50">Pagamento via Pix • Cancele quando quiser</p>
            </div>
            <ul className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-white/60 lg:justify-start">
              <li className="flex items-center gap-1.5"><span className="h-1 w-1 rounded-full bg-brand-green" /> Registre por áudio</li>
              <li className="flex items-center gap-1.5"><span className="h-1 w-1 rounded-full bg-brand-green" /> Consulte em segundos</li>
              <li className="flex items-center gap-1.5"><span className="h-1 w-1 rounded-full bg-brand-green" /> Organize tudo no painel</li>
            </ul>
          </Reveal>
          <Reveal className="[animation-delay:120ms]">
            <PhoneFrame>
              <ChatMockup
                messages={[
                  { from: "user", image: "receipt", time: "09:41" },
                  { from: "bot", text: "📄 Li sua nota! (Supermercado Pague Menos)\nGasto de R$ 87,90 em Alimentação registrado ✅\nComprovante guardado em Documentos 📎", time: "09:41" },
                  { from: "user", text: "quanto gastei hoje?", time: "09:43" },
                  { from: "bot", text: "Hoje você gastou R$ 128,50 em 3 lançamentos. Quer o resumo por categoria? 🧉", time: "09:43" },
                ]}
              />
            </PhoneFrame>
          </Reveal>
        </div>

        {/* TRUST STRIP — capacidades reais (sem métricas inventadas) */}
        <div className="border-t border-white/10 bg-white/[0.02]">
          <div className="container mx-auto max-w-6xl px-4 py-5">
            <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-sm text-white/60">
              {[[Camera, "Foto, áudio, PDF e extrato"], [Scale, "Reconciliação ao centavo"], [ScanLine, "Extratos de 7 bancos"], [ShieldCheck, "Dados isolados · LGPD"], [Repeat, "Cancele quando quiser"]].map(([Icon, t], i) => (
                <span key={i} className="flex items-center gap-2"><Icon className="h-4 w-4 text-brand-green" /> {t as string}</span>
              ))}
            </div>
          </div>
        </div>
      </header>

      {/* "NÃO É PLANILHA" — grid de capacidades (dark) */}
      <section className="bg-[#0b1c22] py-20 sm:py-24">
        <div className="container mx-auto max-w-6xl px-4">
          <Reveal className="mx-auto max-w-2xl text-center">
            <DarkEyebrow>Como funciona</DarkEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">
              Não é planilha. <Grad>É um assistente cuidando do seu dia.</Grad>
            </h2>
            <p className="mt-4 text-white/60">Você fala do seu jeito — por texto, áudio ou foto — e o CSA-Infra+ registra, organiza e te lembra. Direto no WhatsApp.</p>
          </Reveal>
          <Reveal stagger className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: Mic, t: "Registra por você", d: "Texto ou áudio: o CSA-Infra+ entende e lança na hora, com o valor e a categoria certos." },
              { icon: ScanLine, t: "Lê seus extratos", d: "Mande o PDF do extrato de 7 bancos (Caixa, Bradesco, Itaú, Nubank, Inter, BB, PicPay): lê e concilia ao centavo." },
              { icon: LayoutDashboard, t: "Organiza o painel", d: "Tudo vira um painel claro: saldo, fluxo de caixa e consumo por categoria." },
              { icon: Bell, t: "Lembra seus prazos", d: "Contas a pagar, a receber e compromissos — avisos na hora certa, no WhatsApp." },
              { icon: Sparkles, t: "Categoriza com IA", d: "A IA sugere a categoria pelo nome do lançamento — você confere e confirma. Menos revisão, mais automático." },
              { icon: MessageCircle, t: "Com o nome que você quiser", d: "Batize seu assistente (ex.: Valquíria) — no perfil ou pela conversa (“seu nome é Valquíria”) — e chame por ele: “Valquíria, gastei 10 no mercado”." },
            ].map((c) => (
              <div key={c.t} className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 transition-colors hover:border-brand-green/30">
                <span className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-green/15 text-brand-green ring-1 ring-brand-green/20">
                  <c.icon className="h-5 w-5" />
                </span>
                <h3 className="font-display text-lg font-bold">{c.t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/55">{c.d}</p>
              </div>
            ))}
          </Reveal>
        </div>
      </section>

      {/* FINANCEIRO (light) — texto + chat mockup */}
      <section id="financeiro" className="bg-[#faf7f1] py-20 text-[#17262c] sm:py-24">
        <div className="container mx-auto grid max-w-6xl items-center gap-12 px-4 lg:grid-cols-2">
          <Reveal>
            <LightEyebrow>Financeiro</LightEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Anote gastos por áudio, texto ou foto.</h2>
            <p className="mt-4 text-base leading-relaxed text-[#5f6b60] sm:text-lg">
              Registre cada despesa ou receita em segundos. Mande o comprovante e a IA lê o valor, categoriza
              e guarda a evidência em Documentos — com recibo claro do que foi feito.
            </p>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Chip>Registro por texto ou áudio</Chip>
              <Chip>Foto da nota vira gasto</Chip>
              <Chip>Comprovante guardado</Chip>
              <Chip>Resumo na hora</Chip>
            </div>
          </Reveal>
          <Reveal>
            <ChatMockup messages={[
              { from: "user", text: "gastei 45 no uber agora", time: "18:02" },
              { from: "bot", text: "Lancei R$ 45,00 em Transporte ✅\nQuer ver quanto já gastou com Transporte no mês? 🧉", time: "18:02" },
              { from: "user", image: "receipt", time: "18:05" },
              { from: "bot", text: "📄 Farmácia São João — R$ 42,30 em Saúde, registrado. Comprovante guardado 📎", time: "18:05" },
            ]} />
          </Reveal>
        </div>
      </section>

      {/* PAINEL (light, reverso) — panel mockup + texto */}
      <section id="painel" className="bg-[#f3efe6] py-20 text-[#17262c] sm:py-24">
        <div className="container mx-auto grid max-w-6xl items-center gap-12 px-4 lg:grid-cols-2">
          <Reveal className="order-2 lg:order-1"><PanelMockup /></Reveal>
          <Reveal className="order-1 lg:order-2">
            <LightEyebrow>Painel</LightEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Um painel que se organiza sozinho.</h2>
            <p className="mt-4 text-base leading-relaxed text-[#5f6b60] sm:text-lg">
              Tudo o que você registra pelo WhatsApp vira um painel claro: saldo do período, fluxo de caixa,
              consumo por categoria e lançamentos recentes — atualizado na hora, em qualquer dispositivo.
            </p>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Chip>Gastos separados por categoria</Chip>
              <Chip>Metas e orçamentos</Chip>
              <Chip>Exporte quando precisar</Chip>
            </div>
          </Reveal>
        </div>
      </section>

      {/* COMPROMISSOS (light) — texto + chat mockup */}
      <section className="bg-[#faf7f1] py-20 text-[#17262c] sm:py-24">
        <div className="container mx-auto grid max-w-6xl items-center gap-12 px-4 lg:grid-cols-2">
          <Reveal>
            <LightEyebrow>Agenda</LightEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Nunca mais esqueça um compromisso.</h2>
            <p className="mt-4 text-base leading-relaxed text-[#5f6b60] sm:text-lg">
              Crie lembretes, compromissos e contas a pagar e a receber por texto ou áudio. O CSA-Infra+ te avisa
              na hora certa — para você não perder prazo nem deixar de cobrar quem te deve.
            </p>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Chip>Avisos antes do vencimento</Chip>
              <Chip>Contas a pagar e a receber</Chip>
              <Chip>Compromissos e afazeres</Chip>
            </div>
          </Reveal>
          <Reveal>
            <ChatMockup messages={[
              { from: "user", text: "me lembra de pagar o aluguel dia 5", time: "18:03" },
              { from: "bot", text: "Feito! 🔔 Vou te avisar dia 5.\nConta: Aluguel · R$ 1.200,00", time: "18:03" },
              { from: "user", text: "e a consulta amanhã às 15h", time: "18:04" },
              { from: "bot", text: "Anotado! 📅 Consulta amanhã, 15h. Te aviso 1h antes 👍", time: "18:04" },
            ]} />
          </Reveal>
        </div>
      </section>

      {/* CTA BANNER (dark, arredondado) */}
      <section className="bg-[#faf7f1] py-6">
        <div className="container mx-auto max-w-6xl px-4">
          <Reveal className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-[#0c2029] to-[#0a181e] px-8 py-10 sm:px-12">
            <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-brand-green/15 blur-3xl" />
            <div className="relative flex flex-col items-center justify-between gap-5 sm:flex-row">
              <div>
                <h3 className="font-display text-2xl font-bold text-white sm:text-3xl">Suas finanças no piloto automático.</h3>
                <p className="mt-1 text-white/60">Onde quer que você esteja — é só mandar um WhatsApp.</p>
              </div>
              <Button asChild size="lg" className="h-12 shrink-0 bg-brand-orange px-8 text-base font-semibold text-[#3a2600] hover:bg-brand-orange/90">
                <Link to="/register">Começar agora <ArrowRight className="ml-1 h-5 w-5" /></Link>
              </Button>
            </div>
          </Reveal>
        </div>
      </section>

      {/* IMPORTAR EXTRATOS (dark) — substitui "Open Finance" por import determinístico */}
      <section id="importar" className="bg-[#0b1c22] py-20 sm:py-24">
        <div className="container mx-auto grid max-w-6xl items-center gap-12 px-4 lg:grid-cols-2">
          <Reveal>
            <DarkEyebrow icon={ScanLine}>Importar extratos · 7 bancos</DarkEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">
              Mande o extrato — <Grad>a gente lê e concilia.</Grad>
            </h2>
            <p className="mt-4 text-base leading-relaxed text-white/60 sm:text-lg">
              Envie o PDF (ou a foto) do seu extrato. O CSA-Infra+ extrai cada lançamento de forma determinística,
              respeita o sinal de cada valor e <strong className="text-white/85">reconcilia ao centavo</strong> com
              os saldos do documento — o saldo da sua conta bate com o do banco. Sem conectar conta, sem Open Finance.
            </p>
            <div className="mt-6 flex flex-wrap gap-2">
              {["Caixa", "Bradesco", "Itaú", "Banco do Brasil", "Nubank", "Banco Inter", "PicPay"].map((b) => (
                <span key={b} className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-white/85">{b}</span>
              ))}
            </div>
            <ul className="mt-6 space-y-3">
              {["Identifica o banco e cria a conta sozinho — com tudo vinculado", "Reconciliação ao centavo (saldo bate com o banco)", "Categorização inteligente com IA", "Nunca duplica — reenvie à vontade"].map((t) => (
                <li key={t} className="flex items-center gap-2.5 text-sm font-medium text-white/85"><CheckCircle2 className="h-5 w-5 shrink-0 text-brand-green" /> {t}</li>
              ))}
            </ul>
          </Reveal>
          <Reveal><PanelMockup /></Reveal>
        </div>
      </section>

      {/* ROADMAP — o que já entrou e o que vem (honesto, sem inventar) */}
      <section className="bg-[#faf7f1] py-20 text-[#17262c] sm:py-24">
        <div className="container mx-auto max-w-6xl px-4">
          <Reveal>
            <div className="text-center">
              <span className="inline-flex items-center gap-2 rounded-full border border-[#17262c]/10 bg-white px-3 py-1 text-xs font-semibold text-[#17262c]/70"><Sparkles className="h-3.5 w-3.5 text-brand-green" />Em evolução constante</span>
              <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">O produto cresce toda semana.</h2>
            </div>
          </Reveal>
          <Reveal stagger className="mt-12 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-brand-green/25 bg-white p-6 shadow-sm">
              <h3 className="flex items-center gap-2 font-display text-lg font-bold"><CheckCircle2 className="h-5 w-5 text-brand-green" />Acabou de chegar</h3>
              <ul className="mt-4 space-y-2.5 text-sm text-[#17262c]/75">
                {["Import de 7 bancos — cria a conta e concilia ao centavo", "Categorização inteligente com IA", "Assistente com o nome que você escolher", "Nunca duplica ao reenviar o extrato"].map((t) => (
                  <li key={t} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-green" />{t}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-2xl border border-[#17262c]/10 bg-[#f3efe6] p-6">
              <h3 className="flex items-center gap-2 font-display text-lg font-bold"><CalendarClock className="h-5 w-5 text-[#17262c]/60" />Em breve</h3>
              <ul className="mt-4 space-y-2.5 text-sm text-[#17262c]/70">
                {["Mais bancos e carteiras digitais", "IA que pergunta quando tem dúvida (e aprende)", "Metas e orçamentos com acompanhamento", "Compartilhar contas com a família"].map((t) => (
                  <li key={t} className="flex items-start gap-2"><ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-[#17262c]/40" />{t}</li>
                ))}
              </ul>
            </div>
          </Reveal>
        </div>
      </section>

      {/* RECURSOS — cards com mini-mockups (dark) */}
      <section className="bg-[#0a181e] py-20 sm:py-24">
        <div className="container mx-auto max-w-6xl px-4">
          <Reveal className="mx-auto max-w-2xl text-center">
            <DarkEyebrow>Recursos</DarkEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Controle de verdade sobre o seu dinheiro.</h2>
          </Reveal>
          <Reveal stagger className="mt-12 grid gap-5 md:grid-cols-3">
            {[
              { m: <MiniFlow />, t: "Recorrências e projeção", d: "Saiba quanto já comprometeu nos próximos meses e projete seu fluxo de caixa." },
              { m: <MiniCategory />, t: "Categorização automática", d: "A IA aprende seus hábitos e classifica cada lançamento na categoria certa." },
              { m: <MiniTxn />, t: "Rastreabilidade total", d: "Origem, comprovante e histórico de cada lançamento — clareza sobre o extrato." },
            ].map((c) => (
              <div key={c.t} className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
                {c.m}
                <h3 className="mt-4 font-display text-lg font-bold">{c.t}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-white/55">{c.d}</p>
              </div>
            ))}
          </Reveal>
        </div>
      </section>

      {/* PROVA HONESTA (dark) — capacidades reais, sem métricas/depoimentos inventados */}
      <section className="bg-[#0b1c22] py-20 sm:py-24">
        <div className="container mx-auto max-w-5xl px-4">
          <Reveal className="mx-auto max-w-2xl text-center">
            <DarkEyebrow icon={Sparkles}>Feito com rigor</DarkEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Rigor de banco, na simplicidade do WhatsApp.</h2>
            <p className="mt-4 text-white/60">Nada de número mágico: o CSA-Infra+ foi construído para tratar seu dinheiro com precisão contábil.</p>
          </Reveal>
          <Reveal stagger className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: Scale, t: "Ao centavo", d: "Extratos reconciliados linha a linha." },
              { icon: ScanLine, t: "7 bancos aceitos", d: "Caixa, Bradesco, Itaú, Nubank, Inter, BB, PicPay — leitura determinística de PDF." },
              { icon: Tags, t: "Categoriza sozinho", d: "Com fila de revisão quando há dúvida." },
              { icon: ShieldCheck, t: "Seus dados isolados", d: "Sem compartilhar com terceiros." },
            ].map((s) => (
              <div key={s.t} className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-center">
                <span className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-turquoise/15 text-brand-turquoise ring-1 ring-brand-turquoise/20"><s.icon className="h-5 w-5" /></span>
                <p className="font-display text-base font-bold">{s.t}</p>
                <p className="mt-1 text-sm text-white/55">{s.d}</p>
              </div>
            ))}
          </Reveal>
        </div>
      </section>

      {/* PREÇOS (light) — card rico */}
      <section id="precos" className="bg-[#faf7f1] py-20 text-[#17262c] sm:py-24">
        <div className="container mx-auto max-w-6xl px-4">
          <Reveal className="mx-auto max-w-2xl text-center">
            <LightEyebrow>Plano único</LightEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Um plano completo para organizar sua rotina</h2>
            <p className="mt-4 text-[#5f6b60]">Financeiro, agenda, lembretes, documentos e IA no WhatsApp — numa assinatura simples.</p>
          </Reveal>
          <Reveal className="mx-auto mt-12 max-w-lg">
            <div className="relative overflow-hidden rounded-3xl border border-primary/20 bg-white shadow-xl">
              <span className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-brand-green via-brand-turquoise to-brand-orange" />
              <div className="p-8 sm:p-10">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">Plano CSA-Infra+</span>
                  <span className="rounded-full bg-brand-orange px-3 py-1 text-xs font-semibold text-[#3a2600]">Mais popular</span>
                </div>
                <div className="mt-6 flex items-baseline gap-2">
                  <span className="font-display text-5xl font-extrabold tracking-tight tabular-nums">{priceLabel}</span>
                  <span className="text-lg font-semibold text-[#5f6b60]">/mês</span>
                </div>
                <p className="mt-1 text-sm text-[#5f6b60]">Pagamento via Pix • Sem fidelidade</p>
                <Button asChild size="lg" className="mt-6 h-12 w-full bg-brand-orange text-base font-semibold text-[#3a2600] hover:bg-brand-orange/90">
                  <Link to="/register">Garanta já <ArrowRight className="ml-1 h-5 w-5" /></Link>
                </Button>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-xs text-[#5f6b60]">
                  <span className="flex items-center gap-1"><Check className="h-3.5 w-3.5 text-primary" /> Pagamento seguro</span>
                  <span className="flex items-center gap-1"><Check className="h-3.5 w-3.5 text-primary" /> Acesso imediato</span>
                  <span className="flex items-center gap-1"><Check className="h-3.5 w-3.5 text-primary" /> Suporte humano</span>
                </div>
                <div className="mt-7 border-t border-[#eee7da] pt-6">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#5f6b60]">O que está incluído</p>
                  <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                    {[
                      "Registro por texto, áudio e foto", "Leitura de comprovantes e extratos",
                      "Painel com fluxo de caixa", "Categorias e orçamentos ilimitados",
                      "Recorrências e contas a pagar/receber", "Agenda, compromissos e lembretes",
                      "Documentos guardados com evidência", "Extratos de 7 bancos + categorização com IA",
                    ].map((f) => (
                      <span key={f} className="flex items-start gap-2 text-sm text-[#1c2a31]">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Check className="h-3 w-3" /></span>{f}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* FAQ (dark) */}
      <section id="faq" className="bg-[#0b1c22] py-20 sm:py-24">
        <div className="container mx-auto max-w-3xl px-4">
          <Reveal className="text-center">
            <DarkEyebrow>Tire suas dúvidas</DarkEyebrow>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Perguntas frequentes</h2>
          </Reveal>
          <Reveal className="mt-10">
            <Accordion type="single" collapsible className="w-full space-y-3">
              {[
                ["Como funciona o CSA-Infra+ Money?", "Você conversa com o CSA-Infra+ pelo WhatsApp, por texto ou áudio, registrando receitas, despesas, lembretes e compromissos. Tudo é organizado automaticamente e fica no seu painel."],
                ["Preciso conectar minha conta bancária?", "Não. Nada de Open Finance: você manda a foto ou o PDF do extrato (Caixa, Bradesco, Itaú, Nubank, Inter, Banco do Brasil e PicPay) e o CSA-Infra+ lê e concilia — você no controle dos seus dados."],
                ["Meus dados estão seguros?", "Seus dados ficam isolados na sua conta, sem compartilhamento com terceiros, com conexão criptografada e conforme a LGPD."],
                ["Preciso ter conhecimentos técnicos?", "Não. Se você sabe mandar mensagem no WhatsApp, já sabe usar o CSA-Infra+ Money."],
                ["Posso usar para a família?", "Sim. Numa única conta você registra todos os gastos da casa, organizados num só painel."],
                ["E se eu não gostar, posso cancelar?", "Sim, quando quiser — sem fidelidade. Pagamento via Pix e acesso imediato."],
              ].map(([q, a], i) => (
                <AccordionItem key={i} value={`q${i}`} className="rounded-xl border border-white/10 bg-white/[0.03] px-5">
                  <AccordionTrigger className="text-left text-base font-semibold text-white hover:no-underline">{q}</AccordionTrigger>
                  <AccordionContent className="text-white/60">{a}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </Reveal>
        </div>
      </section>

      {/* CTA FINAL (dark) */}
      <section className="bg-[#0a181e] py-20 sm:py-24">
        <Reveal className="container mx-auto max-w-3xl px-4 text-center">
          <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Pronto para colocar suas finanças no piloto automático?</h2>
          <p className="mx-auto mt-4 max-w-xl text-white/60">Faça o pagamento via Pix e libere seu acesso imediato. Em poucos minutos você já estará registrando tudo pelo WhatsApp.</p>
          <div className="mt-8 flex flex-col items-center gap-3">
            <Button asChild size="lg" className="h-12 bg-brand-orange px-10 text-base font-semibold text-[#3a2600] hover:bg-brand-orange/90">
              <Link to="/register">Começar agora por {priceLabel}/mês <ArrowRight className="ml-1 h-5 w-5" /></Link>
            </Button>
          </div>
        </Reveal>
      </section>

      {/* FOOTER (dark, 4 colunas) */}
      <footer className="border-t border-white/10 bg-[#0b1c22]">
        <div className="container mx-auto max-w-6xl px-4 py-14">
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2 lg:col-span-1">
              <Logo variant="inline" size="sm" withMark />
              <p className="mt-3 max-w-xs text-sm leading-relaxed text-white/55">Seu assessor financeiro no WhatsApp: registre gastos, contas e compromissos por texto, áudio ou foto — e acompanhe tudo num painel claro.</p>
            </div>
            <div>
              <p className="text-sm font-semibold text-white">Produto</p>
              <ul className="mt-3 space-y-2 text-sm text-white/55">
                {[["Financeiro", "#financeiro"], ["Painel", "#painel"], ["Importar extratos", "#importar"], ["Preços", "#precos"]].map(([t, h]) => (
                  <li key={h}><a href={h} className="focus-ring transition-colors hover:text-white">{t}</a></li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-sm font-semibold text-white">Conta</p>
              <ul className="mt-3 space-y-2 text-sm text-white/55">
                <li><Link to="/login" className="focus-ring transition-colors hover:text-white">Entrar</Link></li>
                <li><Link to="/register" className="focus-ring transition-colors hover:text-white">Assinar</Link></li>
                <li><Link to="/privacidade" className="focus-ring transition-colors hover:text-white">Privacidade</Link></li>
                <li><Link to="/termos" className="focus-ring transition-colors hover:text-white">Termos</Link></li>
                <li><button type="button" onClick={() => openCookiePreferences()} className="focus-ring transition-colors hover:text-white">Preferências de cookies</button></li>
              </ul>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-brand-green">Suporte humano</p>
              <p className="mt-1 text-sm font-semibold text-white">Fale com a gente</p>
              <p className="mt-1 text-sm text-white/55">Precisa de ajuda? Estamos no WhatsApp, prontos para atender.</p>
              <Button asChild size="sm" className="mt-3 bg-brand-green text-white hover:bg-brand-green/90">
                <Link to="/register"><MessageCircle className="mr-1.5 h-4 w-4" /> Começar no WhatsApp</Link>
              </Button>
            </div>
          </div>
          <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-white/10 pt-6 text-sm text-white/50 sm:flex-row">
            <div className="flex items-center gap-2">
              <img src="/brand/capivara-mark.png" alt="" className="h-5 w-5" />
              <span>© {new Date().getFullYear()} CSA-Infra+ Money · Desenvolvido por CB67 Labs</span>
            </div>
            <span className="text-xs">Feito com 🧉 no Brasil</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
