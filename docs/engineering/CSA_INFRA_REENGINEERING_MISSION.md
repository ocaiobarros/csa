# CSA-INFRA+ MONEY — REENGENHARIA (MISSÃO GLOBAL)

> Fonte persistente da missão. O contexto de conversa é descartável; **este
> arquivo + `CSA_INFRA_REENGINEERING_STATE.md` + `git log`/`git diff` bastam para
> uma nova sessão continuar.**

## Princípio inegociável
Os fatos financeiros gravados no ledger têm de ser **verdadeiros e verificáveis
contra o documento real**. Nada de "parece certo". Fail-closed: na dúvida, **não
escreve** no ledger.

## Ondas

### WAVE 1 — Integridade + ingestion core  (EM EXECUÇÃO)
Tornar os fatos financeiros confiáveis. Termina SÓ quando, com evidência:
- CAIXA / ITAÚ / PICPAY / BRADESCO → **REAL GOLDEN PASS**
- adapter não-certificado → **ZERO ledger writes** (gate no write-path real)
- unknown layout → REVIEW_REQUIRED, zero writes
- extração vazia → EXTRACTION_EMPTY, zero writes
- PDFs textuais → extração **determinística text-first** (não Vision)
- reconciliação com **granularidade explícita** (TRANSACTION/DAY/BLOCK/STATEMENT/NONE);
  ausência de saldo = NOT_AVAILABLE (nunca CONFLICT)
- os **119 registros** já gravados (≈85 Itaú + 34 PicPay) → auditados contra os
  documentos reais via diff (dry-run primeiro; sem UPDATE manual improvisado)
- regressão CAIXA **446/446** intacta o tempo todo (HARD GATE)

### WAVE 2 — Runtime escalável + banco + filas + observabilidade
(SÓ depois da WAVE 1) import_jobs state machine, fila/workers/backpressure,
staging, outbox, SSE, métricas p50/p95/p99. **Não** antecipar aqui.

### WAVE 3 — Fault injection + benchmark + tuning + production audit
Injeção de falhas, load test, tuning com evidência. **Não** antecipar.

## Fora de escopo AGORA (proibido nesta wave)
Kafka, Kubernetes, load balancer, cloud, sharding, partitioning especulativo,
admin dashboard, SSE, benchmark de 1000 usuários, features novas, perfumaria.

## Fatos de ambiente (apurados 2026-08-09)
- Ferramentas: `pdftotext`/`pdfinfo`/`pdfimages` (poppler) presentes. SEM
  tesseract/ocrmypdf/qpdf/mutool.
- Documentos reais persistidos em disco: `/var/lib/csa-infra/documents/<userId>/<uuid>.<ext>`
  (tabela `public.documents.storage_path`). **Os PDFs reais do incidente EXISTEM**
  e são recuperáveis → certificação real é fisicamente possível.
- Documentos reais desta wave (usuário `f2cfcc02-…`):
  - Bradesco: `546d520e-…pdf` (filename `94e99528-…pdf`) — 15 pág, "Bradesco Celular",
    colunas `Data | Histórico | Docto. | Crédito (R$) | Débito (R$) | Saldo (R$)`.
  - Itaú: `04896111-…pdf` (`itau_extrato_012026.pdf`) — 4 pág, `data | lançamentos |
    valor (R$) | saldo (R$)`, marcadores `SALDO DO DIA`, **sem hora por lançamento**.
  - PicPay: `637c75fb-…pdf` (`extrato-2026-01-01-2026-06-30.pdf`) — 5 pág, agrupado por
    dia, `Saldo ao final do dia`, hora por lançamento (14:50), valor com sinal (−R$).
  - Todos **textuais** (camada de texto confiável) → NÃO devem ir pra Vision.
- CAIXA é image-based (scan) → permanece no caminho Vision. **Não mexer no CAIXA.**

## Regras de direção (autoridade estrutural, nunca a descrição)
- CAIXA: sufixo `D`/`C` (`dc_suffix`).
- Itaú/PicPay: sinal `+`/`−` do valor (`signed_amount`).
- Bradesco: **coluna** onde o valor aparece (`credit_debit_column`).
- Reconciliação é **validator**, nunca authority: jamais reescreve direção.

## Certificação
`real_golden` = documento real + conferência independente linha a linha + expected
versionado. NUNCA "saída do parser copiada como expected". `unit`/`synthetic` não
certifica. Gate de escrita acompanha o layout certificado.
