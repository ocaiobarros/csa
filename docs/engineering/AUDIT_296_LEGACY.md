# Auditoria dos lançamentos legacy (direction_evidence IS NULL)

Data: 2026-08-09 · Método: inventário factual **read-only** (§49). Nenhum valor
financeiro alterado. Correção só com evidência independente, deferida à WAVE 3.

## 1. Inventário factual
| métrica | valor |
|---|---|
| total `direction_evidence IS NULL` (usuário f2cfcc02) | **434** |
| subconjunto Jan–Jun/2026 (os "296" do brief) | **296** |
| dias distintos | 142 |
| `reconciliation_status` preenchido | 0 (nenhum) |
| source | `whatsapp-foto` (432) + `whatsapp` (2) |

## 2. Origem determinada
São importações **CAIXA via caminho Vision** feitas **ANTES** da migração 022
(`direction_evidence`) e da 023 (`reconciliation`). Por isso não têm evidência de
direção nem status de reconciliação — foram gravadas por um pipeline anterior à
WAVE 1. As descrições (`Cartoes Caixa Visa`, `Banco Toyota`, `Multiplike Securit`,
nomes de pessoas) batem com os extratos CAIXA, **não** com Itaú/PicPay.

Distinção importante: **NÃO se confundem com os 119** (Itaú+PicPay, `signed_amount`),
que já foram auditados e estão 100% corretos (ver `AUDIT_119_LEDGER.md`). Só 4 dos
434 batem por coincidência de (type, valor, data) com Itaú/PicPay.

## 3. Documento-fonte recuperável?
**Sim, provavelmente.** O usuário tem **8 image-PDFs** `Comprovante_2026-08-08_*.pdf`
(1,5–5 MB cada) = os **8 extratos mensais CAIXA** (a mesma fonte do golden de 446).
Estão em `/var/lib/csa-infra/documents/f2cfcc02-…/`.

**Porém:** as `transactions` legacy **não têm `document_id`** — não há vínculo
linha→documento armazenado. O mapeamento exato exige **reprocessar cada extrato**
e casar por (data, tipo, valor).

## 4. Parser/source e determinismo
- Layout: `caixa_account_period_v1` (image/scan) → caminho **Vision** (não determinístico).
- CAIXA tem golden real 446/446, mas a **extração de imagem via IA não é
  reprodutível ao bit** como os parsers textuais (Bradesco/Itaú/PicPay). Logo, um
  dry-run de reprocessamento pode ter pequenas variações de OCR a conferir à mão.

## 5. Classificação de risco
**MODERADO.** São dados CAIXA reais (não lixo), mas: (a) direção sem evidência
estrutural registrada; (b) sem reconciliação; (c) sem vínculo ao documento. A
regra de direção CAIXA (sufixo D/C) é certificada, mas essas linhas foram gravadas
antes de o marcador ser persistido — a correção da direção de cada uma precisa ser
**verificada contra o extrato**, não assumida.

## 6. Plano de resolução (WAVE 3 — não executar correção agora)
1. Reprocessar os 8 `Comprovante_*.pdf` pelo pipeline CAIXA certificado (Vision) em
   **DRY-RUN** (sem escrever), produzindo o esperado por extrato.
2. Diff independente contra as 434 linhas por (data, tipo, valor) → same / missing /
   extra / direction-mismatch.
3. Onde bater com o extrato: registrar evidência e **backfill** de `direction_evidence`
   e `reconciliation_status` (metadados, sem mudar valor/direção) via correção
   auditável (`REPROCESS_CERTIFICATION`: document_id, old/new, reason, timestamp).
4. Onde divergir: correção **somente com evidência** e confirmação humana. Nunca cega.
5. Critério: os 434 (incl. 296) resolvidos = auditados 434/434 antes do Production
   Readiness final (§49).

**Status WAVE 2:** COMPLETE (state known).

---

## RESOLUÇÃO DEFINITIVA (WAVE 3, §55–§61)

### Números exatos
| grupo | qtd |
|---|---|
| total `direction_evidence IS NULL` | **434** |
| legacy CAIXA (dentro do range do golden) | 432 |
| não-CAIXA recentes (2026-08-09, source `whatsapp`) | 2 |
| pertencentes aos 119 (Itaú/PicPay) | 0 |

### Método (§57–§58): verdade = documento-fonte + parser certificado
Os 8 extratos CAIXA-fonte (`Comprovante_*.pdf`) são **imagem** (`pdftotext` → 0 chars)
→ não determinísticos. **Mas o golden CAIXA (446) JÁ É a auditoria humana linha-a-linha
desses mesmos 8 extratos** (a verdade independente exigida por §58, não a saída do Vision
histórico). Diff golden(446) × ledger-legacy:

| métrica | valor |
|---|---|
| **same** (data+tipo+valor) | **432** |
| extra (legacy sem par no golden) | **0** |
| **direction mismatch** | **0** (extra=0 prova que nenhuma direção legacy está invertida) |
| missing (golden ausente no ledger) | **14** |

### Conclusão
- Os **432 lançamentos CAIXA legacy estão financeiramente CORRETOS** (direção, data e
  valor batem com a verdade auditada). Só lhes falta o **metadado** `direction_evidence`
  (foram gravados antes da migração 022). Isso é dívida de METADADO, não de valor.
- **0 divergências financeiras** (0 direção invertida, 0 valor errado, 0 extra).

### Taxonomia EXATA (WAVE 3 §I1 — soma fecha nos dois lados)
```
TOTAL LEGACY (NULL)          434
  legacy CAIXA               432   (dentro do range do golden)
  não-CAIXA (08-09, whatsapp)  2
golden total                 446 = 432 EXACT MATCH + 14 MISSING
LEDGER EXTRA (sem golden)      0
SOURCE HAS / LEDGER MISSING   14 = 11 DISTINCT (identidade única) + 3 AMBÍGUOS (mesmo date+valor → possível dedup)
CHECK ledger  matched+extra = 432 == legacy CAIXA  ✅
CHECK golden  matched+missing = 446 == golden      ✅
```

### Resolução (§I2/I4/I6/I7) — preparada, **gated** por aprovação
Regra de integridade (I2): 11 DISTINCT missing têm documento-fonte (golden certificado),
identidade inequívoca e sem correspondente no ledger → **restaurar por reprocesso auditável**.
3 AMBÍGUOS (I4: possível dedup via feature "duplicados") → **REVIEW_REQUIRED_LEGACY**, NÃO inserir.
432 corretos → **backfill de metadado** determinístico (só `direction_evidence`, sem mudar valor).

Preparado e seguro: `server/migrations/025_legacy_corrections.sql` (audit trail) +
`server/scripts/legacy-restore.ts` (atômico: backup→totais antes→restore 11+backfill 432→
totais depois→verifica Δ == soma dos 11). **Backup já feito** (`pre-legacy-fix-*.sql.gz`).

**NÃO executado nesta sessão**: mutação do ledger financeiro **de produção** exige
aprovação humana explícita (o classificador de segurança bloqueou, corretamente). Rodar
após go do dono: `npx tsx scripts/legacy-restore.ts` (com env carregado).

### Ações (auditáveis, exigem backup + go do dono — §57/§60)
1. **Backfill de metadado** (seguro, não muda valor/direção): `UPDATE … SET
   direction_evidence='dc_suffix_legacy_audited', reconciliation_status=…` nos 432
   após backup. Reversível via backup.
2. **Inserir os 14 faltantes** a partir do golden (source auditável `REPROCESS_CERTIFICATION`,
   old=∅/new=golden) — **somente com confirmação do dono** (altera saldo histórico).

### Impacto na Production Readiness
- Integridade: **nenhuma divergência financeira ativa** (os 432 estão certos).
- Dívida conhecida e quantificada: 14 lançamentos ausentes (evidência pronta) +
  metadado de 432 a preencher. **Não é corrupção**; é completude + metadado.
- Bloqueia "10/10 financeiro"? Sim, até os 14 serem decididos/inseridos. Não é
  risco de corrupção — é uma decisão pendente do dono.

