# CSA-Infra+ Money — Diagnóstico e Plano de Evolução

**Data:** 2026-08-12
**Autor:** equipe de TI da Inframais
**Base:** auditoria comparativa vs Meu Assessor (10–12/08/2026) + diagnóstico real do repositório e do banco de produção (somente leitura).
**Regra-mãe:** evoluir o produto **em produção**, por fases validadas, **sem regressão**, com migração reversível e prova em número. Nada de reescrever do zero. **Sem Open Finance.**

---

## 1. Estado real (ancorado em evidência, não em achismo)

### 1.1 O que já é forte (e a auditoria não conseguiu medir)
- **Fosso competitivo comprovado.** O pipeline WhatsApp → extração → lançamento + comprovante funciona de ponta a ponta. Prova recente: importação real de **8 extratos CAIXA = 446/446 lançamentos**, saldo batendo ao centavo (R$ 6.984,07), 0 duplicados, 0 correção pós-ledger, tudo pelo extrator **estrutural determinístico** (OCR local, sem depender do Gemini como autoridade). O Meu Assessor, com extrato, "só guarda".
- **Correção financeira sólida.** Saldo do dashboard é **agregado no servidor** (`/api/transactions/summary`) — não soma a página visível. Gate de reconciliação fail-closed, idempotência por `content_sha256`+`idempotency_key`, worker assíncrono com fila Postgres, build gate no deploy.
- **Base visual já existe** (ver 1.3): não partimos do zero.

### 1.2 O problema nº1 é REAL: categorização morta (e em parte foi regressão nossa)
Medição no banco de produção:

| Escopo | Distribuição de categoria |
|---|---|
| Conta de teste (446 CAIXA reais) | **465/465 = `Outros`** |
| Todos os usuários | **467 `Outros`** vs ~10 categorizados (Compras 3, Saúde 3, Transporte/Moradia/Contas/Alimentação 1) |

**Causa raiz (3 camadas):**
1. `server/src/ai/caixaImageStructural.ts:110` **fixa `category: "Outros"`** em toda linha — o extrator estrutural que priorizou correção financeira largou a categorização. (Auto-crítica: fui eu.)
2. `matchCategory` (`server/src/whatsapp/parser.ts`) tem **~5 regras** — vocabulário financeiro BR (PIX p/ pessoa, boleto, tarifa, juros, correção monetária, salário, etc.) não é coberto.
3. `transactions` só tem `category` + `description`. **Não há** `description_normalized`, `category_confidence`, `category_source` nem fila de revisão. Ou seja: hoje é "acertou ou virou Outros mudo" — sem meio-termo auditável.

Consequência: o dashboard vira "extrato bonito", não inteligência financeira. **Este é o maior ganho de percepção por menor esforço e risco.**

### 1.3 Onde a auditoria erra ou subestima
- **"Dashboard soma só a página visível"** → falso. `/api/transactions/summary` já agrega no servidor (o próprio auditor marcou "não confirmado").
- **Nota 2,6 vs 3,8** subvaloriza o CSA-Infra+: o maior diferencial (ler extrato/nota e lançar sozinho + comprovante) **não pôde ser testado** por ser fluxo externo. Nas telas testáveis o CSA-Infra+ parece mais fino; o **motor** é mais forte.
- **"Interface escura/pesada"** → parcialmente datado: os tokens já preveem **tema claro quente + verde da marca** (`src/index.css`: `--background: 42 33% 98%`, `--primary: 123 46% 33%`) e um `.dark` refinado. O trabalho é **tornar o claro o padrão + polir**, não redesenhar do zero.

### 1.4 Stack (para o plano ser executável)
- **Front:** React 18 + Vite + Tailwind 3 + shadcn/ui (92 componentes) + recharts. 18 páginas.
- **Back:** Fastify 5 + zod + PostgreSQL 17; worker daemon (fila `import_jobs`), outbox atômico, storage de documentos local autorizado.
- **Tabelas relevantes já existentes:** `transactions`, `categories` (por usuário), `documents`, `import_jobs`, `recurring_transactions`, `budgets`, `charges`, `credit_cards`, `card_invoices`.

---

## 2. Princípios e não-metas

**Princípios:** dado antes de pixel · cada fase reversível (migração + backup lógico + rollback testado) · nada exibido sem backend real · sem dado falso em produção (seed isolado) · prova em número a cada fase.

**Não-metas (explícitas):**
- ❌ **Open Finance / conexão bancária real / credenciais de banco.** Decisão de produto: responsabilidade, LGPD, suporte e superfície de incidente não compensam. O diferencial não depende disso.
- ❌ Copiar marca, textos, ícones, layout ou fluxos do Meu Assessor. Personalidade própria.
- ❌ Reescrita do zero. Evolução incremental sobre o que funciona.

---

## 3. Plano por fases (priorizado: dado → rastreabilidade → visual → polimento)

> Reordenei em relação ao prompt original: **qualidade de dado e rastreabilidade vêm antes do overhaul visual**, porque é onde está o gap competitivo real e o custo/risco é menor. O visual entra depois que o dado "brilha".

### Fase 0 — Baseline e proteção *(pré-requisito)*
- Mapear rotas/endpoints/jobs/storage (parcialmente feito aqui) e congelar um baseline com screenshots + métricas atuais.
- Smoke tests: login, dashboard, transações, documentos, importação (o daemon-real E2E já cobre parte).
- Migrações com rollback para toda mudança estrutural.
- **Aceite:** nenhum fluxo quebrado; baseline documentado; rollback testado.

### Fase 1 — Qualidade do dado: **categorização** *(prioridade máxima, maior ROI)*
- **Migração aditiva** em `transactions`: `description_normalized`, `category_confidence` (0–1 ou estado lógico), `category_source` (`rule|ai|manual`), `category_status` (`auto|pending_review|confirmed`). Aditivo e reversível.
- Ligar `matchCategory` no **extrator estrutural** e no caminho Vision; **expandir as regras** para o vocabulário BR (PIX p/ pessoa física → PIX; boleto; tarifa bancária; juros/correção; salário/FGTS; mercado/farmácia/transporte etc.).
- **Classificação com confiança:** alta → aplica; baixa → `pending_review` (fila), **nunca `Outros` mudo**.
- **Regras por usuário** (tabela `category_rules`) + aprendizado opcional: correção manual vira regra.
- **Backfill reversível** do histórico existente (recategoriza os 467 `Outros`, com backup lógico e trilha em `legacy_corrections`/auditoria).
- Indicador no dashboard: **% categorizado / nº pendente**.
- **Aceite (número):** `Outros` deixa de ser maioria; alvo ≥85% dos 446 CAIXA em categoria específica ou explicitamente `pending_review`; recategorização reflete no dashboard; 0 regressão de saldo.

### Fase 2 — Rastreabilidade: origem + comprovante visível
O motor já existe; falta **expor** no produto.
- No lançamento: **origem** (WhatsApp / extrato / nota / texto / áudio / manual), **data de recebimento vs data da transação**, versão do parser/regra, e **preview seguro do comprovante** (URL temporária autorizada, sem download forçado).
- **Estados honestos** de processamento: recebido → processando → precisa de revisão → concluído → falhou (com mensagem humana + correção rápida na falha).
- Vínculo reversível documento↔transação; histórico de alterações.
- **Aceite:** todo lançamento importado mostra origem + comprovante; reenvio não duplica (já garantido); falha é recuperável e explicada.

### Fase 3 — Dashboard narrativo + movimentações seguras
- Dashboard com narrativa: "como estou / o que mudou / o que exige atenção / o que fazer agora" — tudo **calculado no servidor sobre o conjunto filtrado completo**.
- Transações: busca/filtros/agrupamento/detalhe; **confirmação antes de excluir** (a auditoria apontou exclusão exposta — AT-002; validar e blindar) — preferir arquivar/restaurar.
- **Aceite:** nenhuma soma por página visível; exclusão com confirmação; detalhe completo com origem/comprovante.

### Fase 4 — Sistema visual (claro premium como padrão)
- Tornar o **tema claro** o padrão; manter dark refinado. Consolidar tokens, padronizar os 92 componentes (botão/input/select/modal/drawer/lista/badge/alerta/skeleton/vazio/toast/gráfico/menu), shell + navegação (lateral desktop / inferior mobile).
- Responsividade real 360/390/768/1024/1440. Microinterações 150–250 ms. Uma única lib de ícones.
- **Aceite:** consistência em todas as rotas; não parece template de IA; teclado + responsivo OK.

### Fase 5 — Polimento, acessibilidade, regressão, telemetria
- Acessibilidade AA (contraste, foco, teclado, alternativa textual em gráficos).
- Telemetria real: importações recebidas/processadas/falhas/duplicadas, tempo de fila/parsing, **taxa de classificação e nº em Outros**, latência p95/p99, falhas de autorização/download.
- Regressão completa (unit + integração + E2E + visual + carga + segurança de acesso cruzado).

---

## 4. Como cada fase será provada
Mesmo rigor dos incidentes CAIXA: nada de "parece bom". Cada fase entrega **números verificáveis** (ex.: distribuição de categorias antes/depois, % pendente de revisão, latência, screenshots antes/depois) e testes permanentes.

## 5. Riscos e mitigação
- **Backfill de categoria** pode reclassificar errado → fazer reversível, com dry-run comparável a amostra conferida, e trilha de auditoria; `Outros`→X só quando a regra tem confiança suficiente.
- **Overhaul visual** pode introduzir regressão → uma tela por vez, sem mudar contrato de dados, com regressão visual por screenshot.
- **Nada** de alterar contrato de API existente sem compatibilidade retroativa.

## 6. Entregáveis
Este `DIAGNOSTICO_E_PLANO.md` · `DESIGN_SYSTEM.md` (Fase 4) · `MAPA_DE_FLUXOS_FINANCEIROS.md` (Fase 2/3) · migrações+rollback documentados · relatório de testes com evidência · comparativo antes/depois · lista honesta do que ainda separa de "5/5".

---

## 7. Recomendação de sequência imediata
1. **Fase 0** (baseline curto — já 60% mapeado aqui).
2. **Fase 1 — categorização** como primeira entrega de valor (mata o achado nº1 da auditoria, seguro e mensurável).
3. Reavaliar prioridade de 2 vs 4 com você após ver o impacto da Fase 1.

> Aguardando aprovação para executar. Sugiro começar por 0+1 num mesmo ciclo.
