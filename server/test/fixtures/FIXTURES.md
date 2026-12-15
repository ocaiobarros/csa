# Classificação das fixtures de layout bancário

Distinção obrigatória (não confundir prova unitária com prova end-to-end):

| Layout | Fixture | Tipo | Certificação |
|---|---|---|---|
| `caixa_account_period_v1` | `caixa/golden.tsv` (446 lançamentos) | **real/golden** — conferido linha a linha contra 8 extratos CAIXA reais | **real_golden** |
| `picpay_account_v1` | `picpay/golden.tsv` (34 tx) + `picpay/real-layout.txt` + `picpay/checkpoints.tsv` | **real/golden** — parser text-first validado contra extrato real (5 pág). Reconciliação DAY 20/20 dias PASS, 0 conflito (2 transações "Com cartão" são reais mas não movem saldo) + conferência visual | **real_golden** |
| `itau_account_statement_v1` | `itau/golden.tsv` (85 tx) + `itau/real-layout.txt` + `itau/checkpoints.tsv` | **real/golden** — parser text-first validado contra extrato real (4 pág). Reconciliação DAY fecha 31/31 dias do período (0 conflito); créditos−débitos = +0,91 (saldo final) + conferência visual | **real_golden** |
| `bradesco_mobile_account_v1` | `bradesco/golden.tsv` (226 transações) + `bradesco/real-layout.txt` | **real/golden** — parser text-first validado contra extrato real (15 pág). Totais declarados (66.563,64 / 68.724,91) diff R$0,00 + cadeia de saldo fecha 1 a 1 + conferência visual | **real_golden** |
| `nubank_account_v1` | `nubank/real-layout.txt` (**sintética SANITIZADA**) | **real/golden** — parser validado contra extrato Nubank REAL (3 pág, 12 lançamentos): reconciliação DAY pelos totais diários declarados (0 conflito), abertura 0,00 + entradas 3.289,72 − saídas 3.288,30 = saldo final 1,42 e saldo da conta bate ao centavo. A fixture COMMITADA é sintética (dados fictícios, estrutura fiel) — o extrato real é de TERCEIRO (PII) e NÃO vai ao repo. | **real_golden** |
| `inter_account_v1` | `inter/real-layout.txt` (**sintética SANITIZADA**) | **real/golden** — parser validado contra extrato Banco Inter REAL (6 pág, 143 lançamentos): saldo POR TRANSAÇÃO (cadeia) fecha 1 a 1, saldo final = "Saldo total" R$ 76,85 e saldo da conta bate. Fixture COMMITADA é sintética (PII de terceiro fora do repo). | **real_golden** |

- **real/golden** só nasce de DOCUMENTO REAL + conferência humana/estrutural. Nunca de saída de OCR virando expected.
- **synthetic/unit** prova a função de normalização de direção, NÃO a cadeia `PDF → detect → extract → normalize → reconcile`.
- Para certificar PicPay/Itaú/Bradesco E2E: rodar `npx tsx test/certify.ts <pdf>` (dry-run, não escreve no ledger), conferir os números contra o documento, e só então gerar o golden real aqui.
- `MULTIBANK_PRODUCTION_READY = FALSE` enquanto os três não tiverem golden real.
