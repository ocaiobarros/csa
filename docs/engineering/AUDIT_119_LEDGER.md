# Auditoria dos 119 lançamentos já gravados (Itaú + PicPay)

Data: 2026-08-09 · Método: dry-run **read-only** (nenhuma alteração no ledger).

## Escopo
Os 119 lançamentos gravados ANTES do enforcement do gate de certificação —
identificados no ledger por `direction_evidence = 'signed_amount'` no período
01/01/2026–30/06/2026 do usuário `f2cfcc02-…`. Correspondem exatamente a
**Itaú 85 + PicPay 34 = 119**.

## Procedimento (§26)
```
documento real → parser CERTIFICADO → esperado
                                          ⇅  diff (multiset type|centavos|data)
                                       ledger atual
```
Parsers usados: `parseItau`/`parsePicpay` (real_golden), sobre as fixtures
determinísticas `test/fixtures/{itau,picpay}/real-layout.txt`.

## Resultado
| métrica | valor |
|---|---|
| esperado (parsers certificados) | 119 (Itaú 85 + PicPay 34) |
| atual no ledger (signed_amount) | 119 |
| **same** (type + valor + data) | **119** |
| missing (esperado, ausente) | 0 |
| extra (no ledger, sem par) | 0 |
| direção (income/expense) esperado | 34 / 85 |
| direção (income/expense) ledger | 34 / 85 |

**Conclusão: os 119 estão 100% corretos** — reproduzem exatamente a saída dos
parsers certificados (direção, valor e data). Conforme §27, **não há reescrita**:
apenas registra-se que foram reproduzidos pelo parser certificado.

- corrected: 0
- missing: 0
- extra: 0

## Observação fora do escopo (não tocada)
Há **296** lançamentos no mesmo período com `direction_evidence = NULL`
(importações mais antigas, anteriores à coluna de evidência). **Não são
duplicatas dos 119**: apenas 4 batem por coincidência de (type, valor, data) num
intervalo de 6 meses. Ficam FORA desta auditoria (o escopo é os 119 Itaú/PicPay)
e não foram alterados. Recomenda-se avaliá-los numa próxima wave, se o usuário
quiser, com o mesmo método de diff — mas exigem os documentos-fonte originais
para virar esperado (hoje não identificados).
