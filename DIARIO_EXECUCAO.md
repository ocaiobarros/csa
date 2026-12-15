# Diário de Execução — Evolução CSA-Infra+ Money

> Benchmarking usa o termo neutro **REFERENCE_APP** (nunca o nome comercial do concorrente). Nada de credenciais/dados de laboratório neste arquivo.

## Sessão 2026-08-15 — branch `feat/evolucao-visual-bb`

### FASE 0 — Checkpoint & baseline
- Branch de trabalho criada a partir de `2c64feb` (produção intocada).
- Baseline verde: `server` regressão parser Caixa 13/13 (`test/caixa-extrato.regression.ts`).

### FASES 1–5 — Auditoria & mapa
- Mapa interno completo (frontend, backend, pipeline de importação).
- Auditoria REFERENCE_APP: home pública (multi-viewport) + app autenticada (tela-a-tela, sessão de laboratório do próprio usuário).
- Achados: conceito "Mesas"+personas (device de marca — **não copiar**), catálogo amplo de Relatórios, nav por teclado, empty states conversacionais, tela de Conciliação. **Open Finance confirmado e EXCLUÍDO** por requisito.
- Veredito visual: app interno do CSA-Infra+ **já no nível da referência**; gap material está na home pública.

### FASE 6 — Auditoria Codex (independente)
- Confirmados P0 de plataforma. **P0.1 (validado no código):** upload web não calculava hash nem enfileirava → documentos/extratos enviados pela web nunca processavam.
- Demais (P0.2–P0.5: atomicidade job/commit, lease/heartbeat da fila, migration runner) registrados como backlog de hardening.

### FASES 7–8 — Design system + Home pública (ENTREGUE, aguardando ajustes do dono)
- `src/index.css`: tokens `--turquoise`/`--warning` (corrige chart cinza), utilitário `.focus-ring`, `scroll-padding-top` (âncoras sob nav).
- `src/pages/LandingPage.tsx`: reconstruída — hero 2-colunas com `PanelMockup` (prova do produto), banda de prova honesta, showcase do Painel, **bloco de Preços com checklist**, footer 4 colunas. Mantido DNA (quente/claro, capivara, verde/laranja), ChatMockup, pricing via `api.publicPricing`.
- `src/components/landing/PanelMockup.tsx` (novo): mockup CSS do painel (dados ilustrativos, `aria-hidden`).
- Codex review → corrigido: `<a><button>` aninhado (`Button asChild`), contraste do badge dark, foco de teclado, LCP do banner (`loading=lazy`).
- Verificação: `tsc` app = 0; `vite build` = 0; screenshots desktop+mobile OK.
- **Pendência:** dono pediu "ajustar antes" de commitar a home (aguardando notas).

### FASE — P0.1 Ingestão web unificada (ENTREGUE + testado)
- Novo `server/src/ingest/ingestDocument.ts` → `persistAndQueueDocument` (disco → hash → dedup → persistir → enfileirar). `documents.ts` e `whatsapp/media.ts` agora usam o mesmo helper.
- **Regressão P0 encontrada pelo Codex e corrigida:** `documents.source` tem CHECK `('app','whatsapp')`; separei `docSource` (persistido) da `source` operacional (job/log). Sem isso, toda mídia do WhatsApp quebraria.
- Verificação (DB isolado `csa_infra_demo`): `tsc`=0, regressão=0; upload web do fixture Caixa → job COMPLETED, 7 lançamentos vinculados; reenvio → dedup (não duplica). Novo `test/ingest-web-whatsapp.e2e.ts` (WhatsApp source + web + dedup) — todos passam.
- Frontend: `uploadDocument` expõe `processing`/`duplicate`; toast de Documentos reflete.

#### Backlog (P1 do Codex sobre a ingestão — follow-up)
- Índice único parcial `(user_id, content_sha256)` + INSERT concorrência-segura (corrida de dedup).
- Atomicidade arquivo↔(documento+job) com compensação em rollback; reconciliador de doc-sem-job.
- Proveniência: usar `job.document_id` como autoridade (não re-resolver por hash) em `registerStatementItems`.
- Duplicata arquivada (`deleted_at`): definir restaurar/informar/rejeitar.
- Classificar erros reais de storage (ENOSPC/EACCES) além do preflight de disco.
- (Opcional) só enfileirar tipos importáveis (PDF/imagem) vs. apenas armazenar Office/CSV.

### FASE 11 — Banco do Brasil (ENTREGUE + testado + Codex-endurecido)
- NOVO `server/src/ai/parsers/bancoDoBrasil.ts` — parser text-first determinístico (colunas Dia|Lote|Documento|Histórico|Valor, sinal (+)/(-) com precedência; saldos = checkpoints; hora só mesmo-dia; para em "Informações Adicionais"). `ai/adapters.ts`: adapter BANCO_DO_BRASIL (assinatura BB-específica) + REGISTRY; `ai/parsers/index.ts`: dispatcher. Fixture sanitizada + `test/bancodobrasil.regression.ts` (golden linha-a-linha + adversariais); wired em `npm run test`.
- **Validação golden contra PDF BB REAL:** 40 lançamentos; reconciliação abertura 343,82 + créditos 3.872,39 − débitos 3.937,43 = final 278,78; **13/13 checkpoints**. E2E web (DB isolado): upload → job COMPLETED, 40 txns (2 in/38 out), líquido −65,04; reimport → dedup (não dobra).
- **Endurecimento pós-Codex (P0 corrigidos):** (1) sinais de saldo respeitados (cheque especial/negativo); (2) "Saldo do dia" com data / SALDO não vazam como transação; (3) **fail-closed** — sem checkpoint → EXTRACTION_EMPTY (gate bloqueia); (4) **SALDO final vira checkpoint** → equação global entra no gate de produção; (5) detecção apertada p/ markers BB-específicos (extrato genérico não vira BB); (6) golden linha-a-linha + casos saldo-negativo/sem-sinal/sem-checkpoint; (7) hora validada 00–23; (8) `directionEvidence` limpo ("signed_paren").
- **Follow-up documentado:** colunas dedicadas de lote/documento (migration; `docNumber` é dropado na fronteira `StatementItem` p/ TODOS os parsers) e `occurred_time_precision` minute→second no write-path.

### FASE — Budgets / Orçamentos (UI + REST) (ENTREGUE + testado + Codex-endurecido)
- NOVO `server/src/routes/budgets.ts` (registrado no index.ts): GET (metas + gasto do mês + pct/level/remaining), POST (upsert), PATCH (só valor), DELETE — escopados por user_id.
- NOVO `server/src/lib/expenseClass.ts`: definição ÚNICA de "despesa efetiva" (expressão MCLASS do dashboard) — o gasto do orçamento agora BATE com o painel (verificado: Alimentação 144,10, Moradia 1.200).
- NOVO `src/pages/Budgets.tsx` (rota /orcamentos + item no sidebar): form, resumo do mês, cards com barra por nível (ok/atenção/estourado), editar/remover.
- Endurecimento pós-Codex: gasto = critério do dashboard (não `type=expense/status=realized`); POST valida+canonicaliza categoria (rejeita inexistente/receita, 400); valor arredondado a 2 casas; delete/rename de categoria casata no orçamento (sem órfão); aria-labels.
- **Follow-up documentado (escopo produto):** alerta 80/100% independente da origem (hoje só no fluxo WhatsApp; web/import mostram estado visual estourado, mas não push); FK `category_id` (hoje texto); subquery→agregação única se o volume crescer (P2).
- Verificado: tsc server+app=0; categories.e2e (cascade) verde; vite build=0; CRUD (POST/PATCH/DELETE) + isolamento por curl.

### FASE — Hardening da fila/worker (P0.2–P0.5 do Codex) (ENTREGUE + testado + Codex-endurecido)
- **P0.2 (atomicidade):** finalização do job (`finishJobTx`) agora ocorre DENTRO da transação de commit (ledger + outbox + job atômicos); `commitTerminal` idem. Job nunca fica preso em COMMITTING.
- **P0.3 (CAS/lease):** `finishJob`/`finishJobTx`/`transition`/`requeueOrTerminal` fazem compare-and-swap por `status=from` + `locked_by=workerId`; o reroute NEEDS_HEAVY também (novo P0 que o Codex achou — não reabre job terminal). CAS falho → `LEASE_LOST` → rollback + o novo dono reprocessa.
- **P0.4 (heartbeat):** `heartbeatOwned(workerId)` renova em LOTE todos os jobs em processamento do worker (inclui os que aguardam a vez no batch), owner-scoped (worker antigo não renova job de outro). Intervalo 60s (unref) < staleSec 300s.
- **P0.5 (migrations):** advisory lock serializa migradores; cada migration em UMA transação (SQL + registro atômicos); `stripOuterTx` remove só o par externo BEGIN;/COMMIT; e falha alto se sobrar controle transacional interno.
- **Follow-up documentado:** reordenar o deploy (install.sh) p/ migrations antes do cutover do frontend (expand/migrate/contract); `beginDeleteFlow` grava estado interativo antes da tx terminal (P1, sem risco de ledger).
- Verificado: tsc=0; wave2.regression + wave2.e2e (100 jobs reais, 0 presos, idempotência, pool≤10) PASSARAM; ingest e2e PASSOU; migrate num DB LIMPO 40/40; suíte completa TEST_EXIT 0.

### FASE 8 — Home pública no molde premium (ENTREGUE + aprovada + commitada)
- Reconstruída clean-room reproduzindo template/ritmo/animações de referência de mercado (dark hero + seções alternadas + mockups de device + scroll reveal), com marca/conteúdo 100% CSA-Infra+. Sem personas de terceiros, sem Open Finance (import Caixa/BB no lugar), sem métricas/depoimentos inventados. Commit `fd1865c`.

### FASE — Multiusuário MF-012 (fase 1: fundação + Notas) (ENTREGUE + testado)
- Modelo escolhido pelo dono: **granular por recurso**, papéis **Visualizador/Editor**. Abordagem ADITIVA (mantém o `user_id` dono; adiciona `resource_shares`) — menor risco que workspace, como o Codex recomendou (lógica CENTRALIZADA em `lib/sharing.ts`, sem `user_id = me OR member` espalhado).
- `migrations/041_resource_shares.sql`: `resource_shares` (viewer/editor, único ativo por recurso+membro, sem self-share) + `share_audit`.
- `lib/sharing.ts`: whitelist de tipos compartilháveis, `ownsResource`/`sharedResourceIds`/`roleOn`/`canRead`/`canWrite`/`auditShare`.
- `routes/shares.ts`: POST/GET/PATCH/DELETE /api/shares (compartilhar por e-mail, listar membros, mudar papel, revogar) — só o dono gerencia; tudo auditado.
- Aplicado a **Notas**: lista inclui compartilhadas (com papel/dono), edição só para dono/editor (viewer 404).
- UI: `ShareDialog` reutilizável + botão compartilhar + badge "compartilhada por X" + editor read-only para viewer.
- `test/shares.e2e.ts` (app.inject): dono compartilha, viewer vê mas não edita, editor edita, revogação corta acesso, isolamento, não-dono não compartilha, auditoria (3 eventos) — 15/15 PASS. tsc app+server=0; build=0; suíte completa sem regressão.
- **Revisão Codex (sem bypass básico) → corrigido:** PATCH de nota não permite mais trocar `document_id` (evitava vincular a nota a documento de outro tenant); guard `isShareable` nos helpers centrais (`sharedResourceIds`/`roleOn`).
- **Follow-up documentado (P1 do Codex, antes de estender a recursos financeiros):** mutação de share + `auditShare` na MESMA transação; `/shared-with-me` filtrar recursos arquivados/removidos (metadado stale); limpeza de shares no hard-delete de recurso (FK polimórfica não existe); `share_audit.actor_user_id` ON DELETE SET NULL (preservar forense); política por campo ao compartilhar contas (compartilhar conta ≠ conceder import/exclusão).
- **Próximas fases MF-012 (mesmo padrão):** estender a Projetos/Contas/Agenda/etc.; convite por e-mail a quem ainda não tem conta (hoje exige usuário existente); tela "compartilhados comigo".

### FASE — MF-012 fase 2: estende a Projetos, Contas, Agenda (ENTREGUE + testado)
- Consolidação (recomendação do Codex): helpers reutilizáveis `ownedOrSharedSql` (LIST) e `writeAuthSql` (UPDATE atômico dono-ou-editor) em `lib/sharing.ts`; whitelist SHAREABLE ganha project/commitment/account.
- **Projetos:** list inclui compartilhados (papel/dono); edição dono OU editor (writeAuthSql).
- **Contas:** list inclui compartilhadas (só o REGISTRO: nome/saldo — as **transações continuam privadas**, rota própria user_id-only; compartilhar conta ≠ dar acesso a lançamentos/import/exclusão, como o Codex pediu); consolidado só das minhas; edição dono/editor. UI: botão compartilhar + badge no `AccountCard`.
- **Agenda (commitments):** list inclui compartilhados (LEITURA). Edição por editor fica como follow-up (re-sincroniza lembretes escopados ao dono — evita acoplamento cross-user agora).
- Tipos: `SharedFields` + Project/Account/Commitment estendidos. `test/shares.e2e.ts` estendido a Projetos (editor edita, outsider 404) — prova o padrão genérico. tsc app+server=0; build=0; suíte completa + accounts.e2e + agenda.e2e sem regressão.
- **UI de compartilhar fiada nas 4 telas:** Notas, Contas, Projetos (Tarefas) e Agenda — botão compartilhar (dono) + badge "compartilhada por X" (compartilhado comigo) + read-only para viewer/agenda. `ShareDialog` reutilizado. tsc app=0; build=0.
- **Follow-up:** editor-edita-compromisso com resync de lembretes owner-aware.

### FASE — P1s pós-deploy (ENTREGUE + testado)
- **Lote A (MF-012):** editor edita compromisso (resync de lembretes owner-aware); auditoria de share atômica com a mutação; `/shared-with-me` sem stale (filtra arquivado/removido); hard-delete de projeto/compromisso revoga shares. shares.e2e 28/28.
- **Lote B (perf):** lazy-load por rota — bundle inicial **899kB → 245kB** (Dashboard/Transações/Relatórios viram chunks sob demanda).
- **Lote C (fila):** `requeueOrTerminal` sinaliza `applied` — em perda de lease no tratamento de erro, o worker não conta falha nem notifica falsamente (o novo dono cuida). wave2 regression + e2e OK.

### Próximo (backlog restante da missão)
- **Deploy do batch de P1s** (produção roda a05ea77; os P1s A/B/C estão na main, não deployados).
- Alerta de orçamento independente de origem — **precisa de design de produto** (canal/timing da notificação push para transações web/import).
- P2s: `share_audit.actor` ON DELETE SET NULL (forense); reorder do deploy (migrations antes do cutover — o gate já cobre).
