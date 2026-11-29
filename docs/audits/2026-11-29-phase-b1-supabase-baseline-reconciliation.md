# Encontre+ — Fase B1: Reconciliação do baseline Supabase

**Data da leitura:** 2026-11-29  
**Project ref:** `dyaiqrhbagxavsjdzaje`  
**Branch de documentação:** `architecture/phase-b-access-orchestrator-2026-11-29`  
**Estado:** inventário remoto e reconciliação de histórico concluídos; baseline DDL integral via Supabase CLI ainda pendente.  
**Mutação de produção:** nenhuma. Todas as consultas efectuadas foram SELECT/catalog reads. Não foram executados DDL, migrations, repairs, resets, alterações de cron, nem operações WhatsApp.

## 1. Resultado executivo

O projecto Supabase está `ACTIVE_HEALTHY`, PostgreSQL `17.11.0.018`, região `eu-west-1`.

A leitura directa do histórico remoto confirma **22 migrations aplicadas**. A branch `main` do GitHub contém actualmente **18 ficheiros de migration**. A reconciliação por versão/nome confirma:
- 10 migrations com versão e nome exactamente iguais;
- 8 migrations com o mesmo nome funcional, mas timestamps diferentes;
- 4 migrations aplicadas remotamente sem ficheiro correspondente no repositório;
- nenhum ficheiro local adicional sem correspondência remota após a remoção do ficheiro divergente na Fase A.

**Conclusão:** o histórico remoto e o repositório não estão reconciliados. Não se deve executar `migration repair`, reset, reordenação, renumeração ou reexecução de migrations. A estrutura real foi inventariada através dos catálogos PostgreSQL, mas isso não substitui um dump/schema pull oficial e completo.

## 2. Reconciliação das migrations

### 2.1 Exactamente correspondentes (10)

| Versão remota | Nome |
|---|---|
| 20261110174539 | whatsapp_confirmation_webhook_and_expiry_cron |
| 20261110174643 | expire_subscriptions_and_requeue_removals |
| 20261110174834 | harden_whatsapp_webhook_database_functions |
| 20261110174957 | activate_subscription_on_whatsapp_join |
| 20261110175100 | expire_trial_at_day_30_and_keep_paid_grace |
| 20261110175123 | reconcile_confirmed_add_operations_from_webhook |
| 20261110175246 | align_trial_expiry_with_legacy_removal_worker |
| 20261112091848 | archive_communities_and_whatsapp_groups |
| 20261112092335 | allow_group_archive_with_existing_subscriptions |
| 20261112092430 | preserve_subscriptions_when_archiving |

### 2.2 Mesmo nome funcional, timestamp diferente (8)

| Versão remota aplicada | Ficheiro GitHub actual | Nome funcional |
|---|---|---|
| 20261107115217 | 20261107120000 | whatsapp_communities_and_profile_images |
| 20261109155535 | 20261109160000 | kursinha_renewal_indexes |
| 20261109155635 | 20261109161000 | remove_duplicate_subscriptions_renewal_index |
| 20261110194635 | 20261110194400 | automatic_whatsapp_registration_queue_and_verified_join_guard |
| 20261110194751 | 20261110195200 | use_uuid_netlify_host_for_access_worker |
| 20261110195549 | 20261110195500 | direct_whatsapp_access_worker_via_railway |
| 20261110200401 | 20261110200500 | reconcile_permanent_whatsapp_add_errors |
| 20261110203428 | 20261110204000 | backoff_whatsapp_access_retries |

Os timestamps diferentes significam que os ficheiros locais não são uma cópia literal do histórico remoto, mesmo quando os nomes coincidem. Não renomear para “corrigir” sem comparar conteúdo e estado aplicado.

### 2.3 Aplicadas no Supabase sem ficheiro equivalente no GitHub (4)

| Versão remota | Nome remoto | Observação |
|---|---|---|
| 20261105174800 | encontre_plus_v1_core_schema | Migration base do schema; conteúdo não existe no repositório actual |
| 20261105174827 | encontre_plus_v1_rls_and_fk_indexes | RLS/índices/FK iniciais; conteúdo não existe no repositório actual |
| 20261107121900 | allow_removed_whatsapp_group_status | Alteração de estado de grupo aplicada; ficheiro não existe no repositório actual |
| 20261112120112 | fix_whatsapp_access_worker_railway_endpoint | Correcção aplicada do endpoint Railway; ficheiro não existe no repositório actual |

A função remota `process_pending_whatsapp_adds` aponta actualmente para o serviço Railway `Encontre-Bailyler-23`. O ficheiro versionado `20261110195500_direct_whatsapp_access_worker_via_railway.sql` contém uma URL antiga. A migration remota `20261112120112_fix_whatsapp_access_worker_railway_endpoint` explica a diferença observada, mas o SQL aplicado ainda tem de ser recuperado por baseline oficial.

## 3. Inventário do schema remoto

O schema `public` contém actualmente 17 tabelas:

1. `access_operations`
2. `audit_logs`
3. `communities`
4. `group_memberships`
5. `interests`
6. `member_interests`
7. `members`
8. `notifications`
9. `payment_events`
10. `payments`
11. `plans`
12. `subscriptions`
13. `users`
14. `webhook_events`
15. `whatsapp_connections`
16. `whatsapp_groups`
17. `whatsapp_webhook_events`

### 3.1 Estruturas centrais reutilizáveis

- `access_operations`: fila durável actual, chave idempotente única, tentativas, status, erro, instante de execução, próxima tentativa e referência `pg_net`.
- `group_memberships`: associação membro/grupo, estado, identidade WhatsApp, datas de entrada/remoção e sincronização.
- `subscriptions`: estado comercial, início, vencimento, tolerância e activação WhatsApp.
- `payments` e `payment_events`: cobrança, estado, tipo, idempotência e eventos.
- `whatsapp_connections` e `whatsapp_groups`: ligação lógica e grupos sincronizados.
- `whatsapp_webhook_events`: deduplicação e confirmação de eventos WhatsApp.
- `audit_logs` e `notifications`: histórico e comunicações.

### 3.2 Estados e constraints observados

`access_operations.operation_type` aceita `add`, `remove`, `verify`. Os estados aceites são `queued`, `processing`, `succeeded`, `failed`, `retry_pending`, `cancelled`.

`group_memberships.status` aceita `pending_invitation`, `invited`, `joined`, `removal_pending`, `removed`, `failed`.

Há unicidade em `access_operations.idempotency_key` e em `group_memberships(member_id, whatsapp_group_id)`. Isto deve ser preservado na implementação futura; não criar uma fila paralela nem associações duplicadas.

## 4. RLS e permissões

- RLS está activo nas tabelas públicas inspeccionadas.
- 16 das 17 tabelas têm uma policy `*_deny_browser_access` para `anon` e `authenticated`, com `USING false` e `WITH CHECK false`.
- `whatsapp_webhook_events` tem RLS activo e nenhuma policy. O advisor confirma este caso. É compatível com uma tabela apenas de `service_role`; não criar policy de browser para “resolver” o aviso.
- Acesso de serviço deve continuar no backend com credenciais privadas; nunca expor `service_role` no frontend.

## 5. Funções e triggers relevantes

Foram encontradas 16 funções no schema `public`:
- `activate_subscription_on_whatsapp_join`
- `archive_whatsapp_community`
- `archive_whatsapp_group`
- `confirm_whatsapp_participant`
- `dispatch_whatsapp_access_for_subscription`
- `dispatch_whatsapp_access_worker`
- `enqueue_expired_whatsapp_removals`
- `enqueue_registration_community_add`
- `finalize_subscription_expiry`
- `get_whatsapp_webhook_secret`
- `keep_add_operation_pending_until_joined`
- `keep_subscription_pending_until_whatsapp_join`
- `process_pending_whatsapp_adds`
- `reconcile_whatsapp_access_errors`
- `require_verified_whatsapp_join`
- `run_whatsapp_access_worker`

Foram encontrados seis triggers funcionais, cada um associado a INSERT/UPDATE:
- `access_operations`: manter adição pendente até confirmação real;
- `group_memberships`: activar subscrição quando a Comunidade é confirmada;
- `group_memberships`: enfileirar entrada na Comunidade;
- `group_memberships`: impedir forjar o estado `joined` sem evento confirmado;
- `subscriptions`: disparar worker quando o estado comercial muda;
- `subscriptions`: manter subscrição pendente até à confirmação WhatsApp.

## 6. Agendamentos remotos

Existem dois cron jobs activos:

| Nome | Agenda | Comando | Responsabilidade |
|---|---|---|---|
| encontre-plus-expired-whatsapp-removals | a cada 5 minutos | `enqueue_expired_whatsapp_removals()` | Enfileirar remoções vencidas |
| encontre-plus-whatsapp-access-worker | a cada 10 segundos | `run_whatsapp_access_worker()` | Reconciliar erros e despachar adições |

O job de 5 minutos enfileira remoções, mas não constitui por si só um executor WhatsApp de remoções. O processamento efectivo de remoções está fora deste cron e deve ser reconciliado com as Netlify Functions antes de se alterar qualquer schedule.

## 7. Defeitos de fluxo confirmados na base remota

### 7.1 Enfileiramento e execução ainda estão acoplados

A função `enqueue_registration_community_add()`:
1. cria a operação `queued` com chave `renewal-add:registration:<membership_id>`;
2. recupera o ID idempotente;
3. chama imediatamente `process_pending_whatsapp_adds(v_operation_id)`.

Isto faz com que o trigger da inscrição também tente despachar imediatamente. O cron de 10 segundos continua activo, portanto há dois caminhos de despacho.

### 7.2 A confirmação da Comunidade também despacha subgrupos

A função `confirm_whatsapp_participant()` confirma a presença principal, cria operações dos subgrupos e, quando há operações novas, chama `dispatch_whatsapp_access_worker()` dentro do fluxo de confirmação.

A dependência principal → subgrupos está implementada, mas o despacho ainda é iniciado directamente pelo processamento do webhook. Na arquitectura nova, a função deve apenas registar as operações dependentes; o executor central retira-as mais tarde.

### 7.3 Alterações de subscrição também chamam o worker

O trigger `dispatch_whatsapp_access_for_subscription()` chama `dispatch_whatsapp_access_worker()` quando a subscrição fica `pending`, `active` ou `grace_period`. Isto é outro caminho de disparo, que tem de ser analisado e removido/convertido em simples sinalização de fila durante a implementação.

### 7.4 O worker actual não é um executor serial global

`process_pending_whatsapp_adds()`:
- selecciona no máximo uma operação por chamada (`LIMIT 1`);
- usa `FOR UPDATE SKIP LOCKED` na linha seleccionada;
- filtra `operation_type = 'add'` e `idempotency_key LIKE 'renewal-add:%'`;
- aplica backoff por operação, incluindo seis horas para `rate-overlimit`;
- chama o endpoint Railway através de `pg_net`.

O lock impede dois workers de reclamarem a mesma linha, mas não impede que duas chamadas concorrentes reclamem linhas diferentes e enviem mutações simultâneas para a mesma sessão WhatsApp. É necessário um mutex/lease global da sessão no desenho futuro.

### 7.5 Remoções

`enqueue_expired_whatsapp_removals()` coloca operações `remove` na fila e actualiza as associações para `removal_pending`. O worker SQL de 10 segundos só selecciona operações `add`. A execução de remoções é feita por outros executores e deve ser centralizada para evitar caminhos paralelos.

## 8. Superadmin: estado actual e requisito

O endpoint `adminResource('access')` já lista operações de `access_operations`, com membro, telefone, grupo, tipo, estado, tentativas, erro e próxima tentativa. A consulta está limitada aos 500 registos mais recentes.

A página `/superadmin/acessos` mostra a lista, mas não tem cartões agregados de:
- entradas em fila;
- entradas em processamento;
- entradas confirmadas;
- entradas ainda por adicionar;
- falhas e pausas;
- remoções pendentes/concluídas/falhadas.

O dashboard geral apresenta remoções pendentes, mas não uma visão operacional completa da fila.

**Requisito confirmado pelo proprietário:** o sistema tem de adicionar automaticamente cada membro depois de cumprir a fila. O Superadmin apenas acompanha, pausa/retoma e diagnostica; não aprova nem adiciona cada inscrição manualmente. Os indicadores devem ser calculados no servidor para o conjunto total de operações, não apenas nos 500 registos apresentados na tabela. Deve distinguir inscrições únicas de operações (uma inscrição pode gerar uma operação principal e várias operações de subgrupos).

## 9. Snapshot de dados observado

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

Estados das operações:
- add/cancelled: 24
- add/failed: 9
- add/succeeded: 13
- remove/succeeded: 1
- não foram observados registos `queued`, `retry_pending` ou `processing` no snapshot.

Estados de associações:
- joined: 13
- pending_invitation: 55
- failed: 6
- removed: 4

Estes valores são um snapshot de 2026-11-29, não contagens permanentes nem prova de que todas as inscrições pendentes ainda devam ser executadas.

## 10. Extensões e advisors

Extensões relevantes:
- `pg_cron` instalado em `pg_catalog`;
- `pg_net` instalado em `public`;
- `pgcrypto` instalado em `extensions`;
- `supabase_vault` disponível no schema `vault`.

Não mover `pg_net` durante esta fase: os cron jobs e funções actuais dependem de `net.http_post`.

Advisors consultados em 2026-11-29:
- INFO: `whatsapp_webhook_events` com RLS activo sem policies; manter service-only se esse for o modelo pretendido.
- WARN: `pg_net` instalado em `public`; não mover sem plano de migração e teste dos jobs.
- WARN: protecção contra passwords comprometidas desactivada no Supabase Auth.
- INFO: nove índices sem utilização observada na janela do advisor; não remover com base apenas neste sinal.
- Health advisor: sem findings.

## 11. Limite desta reconciliação e passo necessário

Foi possível consultar o projecto, histórico de migrations, tabelas, colunas, constraints, índices, policies, triggers, funções, cron jobs, extensões e advisors através da ligação Supabase. Porém, o runtime desta sessão não tem o Supabase CLI instalado nem um checkout local do repositório com contexto de autenticação CLI. Por isso, **não foi possível executar um `supabase db pull --remote --dry-run` nem gerar o dump/baseline DDL completo**.

A documentação actual do Supabase CLI v3 exige `--remote` para direccionar comandos de base de dados ao projecto remoto; por defeito os comandos passam a apontar para a stack local. A próxima verificação deve ser feita num checkout local autenticado, começando por:
1. `supabase --version`
2. `supabase migration list --remote`
3. `supabase db pull --remote --dry-run`

O output do dry-run deve ser revisto antes de escrever qualquer ficheiro. Não executar `migration repair`, `db reset`, `db push` ou qualquer migration neste passo. Só depois de comparar o plano do pull com as 22 versões remotas e os 18 ficheiros locais é que se decide como recuperar os quatro ficheiros remotos em falta e os oito pares com timestamp divergente.

## 12. Critério para declarar B1 concluída

B1 só pode ser marcada como concluída quando:
- [ ] o schema DDL remoto completo foi extraído sem modificar produção;
- [ ] todas as 22 migrations remotas têm conteúdo recuperado ou uma explicação documentada e validada;
- [ ] os oito pares com timestamp divergente foram comparados por conteúdo;
- [ ] funções, triggers, policies, índices, constraints, extensões e cron jobs foram comparados com o baseline versionado;
- [ ] o baseline local foi reconstruído sem renumerar/reexecutar o histórico remoto;
- [ ] o PR de baseline foi revisto e validado.

**Até lá, nenhuma alteração de schema ou de execução WhatsApp deve ser integrada em produção.** A arquitectura da Fase B já foi actualizada com o requisito de adição automática e painel operacional; a implementação runtime começa depois de B1.
