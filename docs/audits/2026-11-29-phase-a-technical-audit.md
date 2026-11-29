# Encontre+ — Fecho da Fase A: Auditoria Técnica

**Data:** 2026-11-29  
**Branch de trabalho:** `audit/phase-a-closeout-2026-11-29`  
**Escopo:** auditoria somente de leitura dos ambientes conectados e correcções documentais/de repositório, sem alterar dados de produção, sessão WhatsApp, volumes ou deploys.

## 1. Arquitectura observada

- Frontend: repositório `encontremais1-OVHM/encontrems`, branch `main`.
- Backend HTTP e integração de aplicação: Netlify Functions no mesmo repositório.
- Persistência e autenticação: Supabase, projecto `dyaiqrhbagxavsjdzaje`.
- Sessão WhatsApp não oficial: serviço `Encontre-Bailyler-23` em Railway, branch `fix/whatsapp-community-add-diagnostics-2026-11-12`.
- O serviço Baileys é o único proprietário conhecido da sessão persistida em `/data`. Não criar uma segunda sessão/worker Baileys.
- O site Netlify visível na ligação actual é `encontrems12` (deploy publicado com SHA `07a00d77...`), não foi possível confirmar que seja o site de produção actual referido pelo proprietário como `encontrems1.netlify.app` / `encontre.digital`.

## 2. Componentes existentes confirmados

- Tabelas centrais existentes: `members`, `communities`, `subscriptions`, `payments`, `whatsapp_connections`, `whatsapp_groups`, `group_memberships`, `access_operations`, `whatsapp_webhook_events`, `audit_logs`, entre outras.
- Worker SQL `run_whatsapp_access_worker()` e cron de processamento de adições.
- `process_pending_whatsapp_adds(uuid)` usa bloqueio de linha `FOR UPDATE SKIP LOCKED`.
- Funções de enfileiramento de remoções e de reconciliação de operações de entrada.
- Webhook de confirmação WhatsApp e triggers que impedem a confirmação de associação sem evento/estado verificado.
- Endpoint Baileys `/internal/whatsapp/participants/add` existe no código inspeccionado. A hipótese anterior de endpoint ausente fica descartada.
- A estratégia de entrada pelo grupo de avisos e verificação de presença real está implementada no código inspeccionado.
- Plano activo consultado: entrada 0 Kz, renovação 1.000 Kz, 30 dias e 5 dias de tolerância.

## 3. Estado dos dados observado (snapshot de 2026-11-29)

| Recurso | Contagem |
|---|---:|
| members | 11 |
| subscriptions | 16 |
| access_operations | 47 |
| group_memberships | 78 |
| whatsapp_groups | 29 |
| communities | 5 |
| whatsapp_webhook_events | 12 |
| audit_logs | 339 |
| payments | 0 |

Estados de `group_memberships`: 13 `joined`, 55 `pending_invitation`, 6 `failed`, 4 `removed`.

Estados de `access_operations` observados: 24 adições canceladas, 9 adições falhadas, 13 adições concluídas e 1 remoção concluída. Não havia operações nos estados de fila `queued`, `retry_pending` ou `processing` na amostra consultada.

Estes números são um snapshot e não devem ser tratados como valores permanentes.

## 4. Defeitos e riscos técnicos confirmados

### 4.1 Execução concorrente de adições

A função de registo chama directamente `process_pending_whatsapp_adds(v_operation_id)`, além do cron periódico. A fila bloqueia a linha da operação, mas isso não estabelece um limite global de concorrência por sessão WhatsApp entre operações diferentes. Inscrições simultâneas podem, portanto, originar chamadas simultâneas ao serviço.

### 4.2 Remoção com mais de um ponto de entrada

Foram identificados os agendamentos `enforce-access` (5 minutos) e `manual-removals` (1 minuto), ambos capazes de actuar sobre operações de remoção. A auditoria não encontrou uma reivindicação/lease comum que demonstre exclusão mútua entre os dois executores.

### 4.3 Protecção de renovação pendente

O fluxo de remoção valida a subscrição e o período de tolerância, mas não foi encontrada uma salvaguarda explícita que suspenda a remoção enquanto existe um pagamento de renovação pendente e ainda válido. Esta regra precisa de ser definida e testada na Fase B.

### 4.4 Participantes externos e números protegidos

Não foram encontradas tabelas dedicadas para participantes externos, números protegidos, snapshots/eventos de participantes, tentativas por operação ou configuração global das filas. Não criar estruturas paralelas antes da Fase B; primeiro mapear as tabelas e eventos existentes.

### 4.5 Limitação WhatsApp

Os logs consultados contêm ocorrências de `rate-overlimit` e reconexões após `Stream Errored (ack)`. O código actual tem backoff por operação, mas não um circuit breaker global comprovado que pause todas as operações administrativas quando a sessão está sob limitação.

## 5. Divergência de migrations — bloqueador para alterações futuras de schema

O histórico remoto do Supabase contém 22 migrations. O repositório `main` continha 19 ficheiros em `supabase/migrations`.

A comparação exacta identificou:
- 10 ficheiros com versão e nome exactamente iguais entre GitHub e Supabase.
- 8 migrations remotas com o mesmo nome funcional, mas timestamps diferentes dos ficheiros versionados.
- 4 migrations remotas sem ficheiro equivalente identificado no repositório: `encontre_plus_v1_core_schema`, `encontre_plus_v1_rls_and_fk_indexes`, `allow_removed_whatsapp_group_status` e `fix_whatsapp_access_worker_railway_endpoint`.
- 8 ficheiros do repositório correspondem por nome funcional a migrations remotas, mas têm timestamp diferente.
- 1 ficheiro adicional de arquivamento, `20261112103000_archive_communities_and_whatsapp_groups.sql`, não consta do histórico remoto e contém uma versão divergente da função de arquivamento.

**Correcção segura feita nesta branch:** removido o ficheiro adicional não aplicado `20261112103000_archive_communities_and_whatsapp_groups.sql`. Foi preservado o ficheiro `20261112091848_archive_communities_and_whatsapp_groups.sql`, que corresponde ao histórico remoto.

**Não foi feito:** renumerar migrations, inventar o SQL das quatro migrations em falta, executar DDL no Supabase ou reescrever o histórico remoto. O conteúdo aplicado no banco não pode ser inferido apenas pelos nomes/timestamps. Antes de novas migrations, a Fase B deve recuperar/reconstruir uma baseline verificável com `supabase db pull`/schema diff, comparar o schema e funções reais, e só então normalizar o histórico num PR separado.

## 6. Advisors Supabase consultados

### Segurança
- INFO: `public.whatsapp_webhook_events` tem RLS activo sem policies. Isto bloqueia acesso via RLS por defeito e pode ser intencional para uma tabela apenas de serviço. Confirmar o modelo de acesso antes de criar policies.
- WARN: extensão `pg_net` instalada no schema `public`. Não mover automaticamente: cron/jobs podem depender da extensão e a mudança exige validação.
- WARN: protecção contra passwords comprometidas está desactivada no Supabase Auth. Activar no painel/configuração Auth depois de confirmar o impacto no fluxo de autenticação.

### Performance
O advisor marcou nove índices como não utilizados na janela observada. Não foram removidos: tráfego baixo e índices de auditoria/pagamentos podem ser necessários em fases futuras. Rever com estatísticas de utilização suficientes antes de qualquer remoção.

### Health
Nenhum finding de health foi devolvido nesta consulta.

## 7. Infraestrutura e deploy

- Railway actual: serviço `Encontre-Bailyler-23`, uma réplica, volume persistente `/data` de 500 MB, deploy observado como SUCCESS em 2026-11-27.
- Logs Baileys apresentam rate limiting; não foi executado teste real de adicionar/remover participante nesta auditoria.
- Existe um projecto Railway antigo com serviço `encontre-bailyler-ovhm` em estado de eliminação staged. Não foi aceite nem alterado. Confirmar dependências e sessão antes de eliminar.
- Netlify ligado: apenas o site `encontrems12` foi listado. O deploy visível é antigo em relação ao HEAD do GitHub e não pode ser assumido como produção actual. Não alterar variáveis nem fazer deploy até identificar o site/conta correctos.

## 8. Higiene de repositório aplicada nesta branch

- Adicionadas regras ao `.gitignore` para ignorar `.env` e `.env.*`, mantendo exceções explícitas para ficheiros de exemplo.
- Removida a migration duplicada/não aplicada descrita na secção 5.
- Este relatório regista a evidência, as limitações e os itens que devem ser tratados na Fase B.

## 9. Trabalho que pertence à Fase B (não foi implementado nesta auditoria)

1. Arquitectura de filas e contratos de dados sem duplicar `access_operations`.
2. Lease/lock exclusivo da sessão e limite de concorrência global.
3. Unificação dos executores de remoção.
4. Circuit breaker e backoff coordenado para rate-limit, desconexão e permissões insuficientes.
5. Participantes externos, números protegidos, snapshots e histórico de tentativas.
6. Regra de suspensão de remoção quando existe renovação/pagamento pendente válido.
7. Reconciliação completa das migrations e schema baseline.
8. Testes unitários, integração, concorrência, restart e cenários WhatsApp reais.
9. Identificação do Netlify de produção e validação de configuração/deploy.

## 10. Limites desta auditoria

Nenhum dado de produção foi apagado ou actualizado. Nenhuma migration foi executada no Supabase. Nenhum participante foi adicionado/removido. Nenhuma sessão ou volume Railway foi alterado. Nenhum deploy Netlify/Railway foi iniciado. As alterações desta branch são limitadas à higiene do `.gitignore`, remoção de um ficheiro de migration não aplicado e documentação de auditoria.
