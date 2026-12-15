# Paridade CSA-Infra+ Money × Meu Assessor

**Base:** mapa/auditoria funcional do Meu Assessor (10/08/2026) + estado REAL do código/banco do CSA-Infra+ (comportamento real vence documento). **Fora de escopo por decisão de produto:** Open Finance e qualquer conexão a conta bancária real.

**Legenda de situação:** ✅ pronto · 🟡 parcial · ❌ ausente · ⛔ fora de escopo (Open Finance)

| # | Capacidade (Meu Assessor) | Situação no CSA-Infra+ | Decisão | Entrega real | Rota/API/Banco | Teste de aceite |
|---|---|---|---|---|---|---|
| MF-001 | Painel financeiro por período | ✅ superior (server-side, separa saldo/consumo/receita/transfer/pendências) | mantém | feito Fase 3 | `/dashboard`, `GET /api/dashboard` | dashboard.e2e |
| MF-002 | Criar receita/despesa | ✅ | mantém | existente | `POST /api/transactions` | — |
| MF-003 | Pesquisar/filtrar transações (período, tipo, status, categoria, cartão, conta, natureza, atraso, busca) | ✅ **ENTREGUE** — filtros + resumo + paginação SERVER-SIDE | feito | `/transacoes`, `GET /api/transactions` estendido | filters.e2e 11/11 ✅ |
| MF-004 | Editar/excluir transação com confirmação | 🟡 edição/exclusão existem; confirmação a reforçar | **concluir** confirmação de exclusão | Fase B | `PATCH/DELETE /api/transactions/:id` | E2E |
| MF-005 | **Pessoas/Contatos** com papéis (pagador/recebedor/contato) | ✅ **ENTREGUE** | feito | `/pessoas`, `GET/POST/PATCH/DELETE /api/people`, `people`+`charges.person_id`, mig 034 | people.e2e 12/12 ✅ |
| MF-006 | Cartões e faturas | ✅ | mantém | existente | `/cards` | — |
| MF-007 | Contas bancárias (manual + Open Finance) | ✅ **ENTREGUE** (manuais); ⛔ Open Finance excluído | feito | `/contas`, `GET/POST/PATCH/DELETE/transfer /api/accounts`, `accounts`+`transactions.account_id`, mig 036 | accounts.e2e 18/18 ✅ |
| MF-008 | Categorias do sistema + criar nova | ✅ **ENTREGUE** — gestão real; keywords das categorias alimentam o classify | feito | `/categorias`, `GET/POST/PATCH/DELETE /api/categories`, `lib/categories`, mig 035 | categories.e2e 10/10 ✅ |
| MF-009 | **Recorrências** (contas fixas) | ✅ **ENTREGUE** — ciclo fechado: worker gera lançamento no vencimento, idempotente | feito | `/recorrencias`, `GET/POST/PATCH/DELETE /api/recurring`, worker `runRecurring`, mig 032/033 | recurring.e2e 11/11 ✅ |
| MF-010 | Agenda / compromissos | ✅ **ENTREGUE** — UI + vínculos + lembrete idempotente (disparo único) + tz por usuário | feito | `/agenda`, `/api/commitments`, mig 038 | agenda.e2e 11/11 ✅ |
| MF-011 | Tarefas / Projetos | ✅ | mantém | existente | `/tasks` | — |
| MF-011b | Notas | ✅ **ENTREGUE** — privadas, busca server-side, sanitização XSS, vínculo a documento, arquivamento | feito | `/notas`, `GET/POST/PATCH/DELETE /api/notes`, mig 039 | notes.e2e 13/13 ✅ |
| MF-012 | Operação / equipe (multiusuário / compartilhamento) | ❌ | **implementar — FATIA FINAL** (obrigatória): dono convida; papéis visualizador/editor; revogação imediata; auditoria de convite/acesso/alteração; isolamento absoluto; nada financeiro compartilhado por padrão | Fase B (última) | novas tabelas `account_members`/`account_invites` + API + UI | E2E convite/permissão/revogação/acesso-cruzado |
| MF-013 | Relatórios (catálogo) | ✅ **ENTREGUE** — reusa /api/dashboard com filtros período+conta; transfer/pend fora | feito | `/relatorios`, `GET /api/dashboard` (+account_id, +fluxo) | reports.e2e 9/9 ✅ |
| MF-014 | Lembretes (histórico) | ✅ **ENTREGUE** — histórico agendado/enviado/falhou por compromisso | feito | `/agenda` (drawer), `GET /api/commitments/:id/reminders` | agenda.e2e ✅ |
| MF-015 | Integrações (Google Agenda, Open Finance, WhatsApp) | 🟡 WhatsApp ✅; Google Agenda parcial; ⛔ Open Finance | manter WhatsApp; ⛔ Open Finance | — | — | — |
| MF-016 | Minha conta / preferências | ✅ (perfil, assinatura, exclusão, mascaramento) | mantém | existente | `/profile` | — |
| — | Orçamentos (`budgets`) — diferencial CSA-Infra+ | ❌ tabela órfã | **implementar** (o concorrente não tem; diferencial) | Fase B (após paridade) | `budgets` + API + UI | E2E |

## Diferenciais que o CSA-Infra+ mantém (o concorrente NÃO tem)
- WhatsApp lê extrato/comprovante/nota/texto/áudio → cria lançamento + guarda evidência (extração estrutural CAIXA 446/446).
- Rastreabilidade: origem + comprovante + histórico por lançamento.
- Categorização com confiança + fila de revisão + regra aprendida.
- Dashboard server-side que separa transferências e pendências (o concorrente mistura).

## Ordem de execução da Fase B (fatias verticais completas)
1. **Recorrências** — ✅ ENTREGUE.
2. **Pessoas/Contatos** — ✅ ENTREGUE.
3. **Categorias** (gestão real conectada ao classify) — ✅ ENTREGUE.
4. **Contas manuais** (agrupador, sem Open Finance) — ✅ ENTREGUE.
5. **Filtros avançados de transações** (server-side) — ✅ ENTREGUE.
6. **Relatórios** (catálogo reusando /api/dashboard) — ✅ ENTREGUE.
7. **Lembretes + Agenda/Compromissos** (UI + disparo único) — ✅ ENTREGUE.
8. **Notas** — ✅ ENTREGUE.
9. Orçamentos (diferencial) — próxima.
9. Orçamentos (diferencial CSA-Infra+).
10. **Multiusuário / compartilhamento** (MF-012) — FATIA FINAL obrigatória.

> Este arquivo é atualizado ao fim de cada fatia entregue (situação → ✅, com rota/teste).
