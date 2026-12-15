# Auditoria — Julho/2026 (contrato de fluxo)

- **Usuário:** Caio (`f2cfcc02-04c5-4994-8ed3-dd905788e73c`)
- **Período:** 2026-07-01 a 2026-07-31 · `status <> 'planned'`
- **Convenção:** `amount` é sempre positivo (magnitude); a **direção** vem de `type` (income=crédito / expense=débito). Verificado: lançamentos com `amount<0` = **0**.
- **Total de lançamentos no mês:** 111

## Saldo inicial e final (saldo bancário real, acumulado do histórico)

| | Valor |
|---|---:|
| **Saldo inicial** (fechamento 30/jun) | R$ 48.707,69 |
| **Saldo final** (fechamento 31/jul) | R$ 13.311,93 |

## Créditos (type = income)

| Classe efetiva | Nome (contrato) | Qtd | Total |
|---|---|---:|---:|
| income | Receita real | 9 | R$ 3.205,74 |
| transfer | Transferência recebida | 3 | R$ 3.473,53 |
| **= Entradas brutas** | **todo crédito** | **12** | **R$ 6.679,27** |

## Débitos (type = expense)

| Classe efetiva | Nome (contrato) | Qtd | Total |
|---|---|---:|---:|
| expense | Consumo real | 97 | R$ 40.779,03 |
| transfer | Transferência enviada | 2 | R$ 1.296,00 |
| **= Saídas brutas** | **todo débito** | **99** | **R$ 42.075,03** |

## Prova da reconciliação (Fluxo de Caixa Real)

```
saldo inicial + entradas brutas - saídas brutas = saldo final
  48.707,69   +   6.679,27    -   42.075,03    =  13.311,93   ✓
```

As transferências (R$ 3.473,53 recebidas + R$ 1.296,00 enviadas) **não** são receita/consumo, mas **entram** nas Entradas/Saídas brutas — por isso Entradas brutas (6.679,27) > Receita real (3.205,74) e Saídas brutas (42.075,03) > Consumo real (40.779,03).

> **Causa da 'barra branca':** o gráfico rotulava a série `income` (movement_class = R$ 3.205,74) como **"Entradas"**, escondendo R$ 3.473,53 de transferências; `fill="hsl(var(--success))"` não resolvia no atributo SVG (barra sem cor) e não havia `<Legend>`. Corrigido no Gate 2.

## Anexo — IDs de todos os lançamentos (por classe)

> **[REDIGIDO — TM-024/LGPD]** A tabela detalhada por lançamento continha **dados
> pessoais de terceiros** (nomes de recebedores/pagadores PIX e fragmentos de
> CPF/CNPJ). Removida do repositório por conformidade LGPD (minimização/necessidade).
> Os IDs de transação e a reconciliação financeira agregada (acima) são suficientes
> para auditoria; o detalhe por lançamento, quando necessário, deve ser consultado
> diretamente no banco por pessoa autorizada, sob controle de acesso — não versionado.
