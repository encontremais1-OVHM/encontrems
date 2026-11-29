# Encontre+ — Cutover para o Worker FIFO central no Railway

**Estado em 29-11-2026:** migration `20261129180533_central_whatsapp_access_worker` aplicada e validada na produção; PRs de código ainda aguardam merge/deploy.

## Arquitetura alvo

- **Supabase:** fonte de verdade, fila `access_operations`, estados, leases, auditoria e confirmações.
- **Railway:** um único consumidor da fila, dentro do serviço Baileys já existente.
- **Baileys:** sessão WhatsApp persistente existente em `/data`; nenhuma segunda sessão.
- **Worker:** reclama uma operação por vez usando RPC e lease global.
- **Scheduler:** chama o worker a cada 10 segundos sem sobreposição.
- **Confirmação:** entrada e remoção só terminam após evidência real de participante no WhatsApp.

## O que foi preparado

### Backend Railway (PR #9)

- Reutiliza `SessionMutationCoordinator` do PR #8 para serializar todas as mutações da sessão.
- Adiciona `AccessOperationWorker` e `AccessOperationScheduler`.
- Worker vem desligado por defeito: `ACCESS_WORKER_ENABLED=false`.
- Polling configurável, por defeito 10.000 ms; lease por defeito 180 segundos.
- Endpoint interno de remoção protegido por HMAC.
- Estado operacional em `GET /v1/access/worker`.
- A resposta HTTP de add/remove nunca define `joined`/ `removed`.
- O evento de remoção chama RPC restrito ao papel `service_role`.

### Supabase (PR #56)

- Colunas de lease em `access_operations`.
- Tabela singleton `whatsapp_access_worker_lock` para impedir duas operações simultâneas mesmo com mais de uma réplica Railway.
- RPC `claim_whatsapp_access_operation`: `FOR UPDATE SKIP LOCKED`, FIFO, lease, elegibilidade e comunidade principal antes dos subgrupos.
- RPC `finish_whatsapp_access_operation`: valida worker/token, liberta lease e agenda retry.
- RPC `confirm_whatsapp_participant_removed`: só atualiza para `removed` depois de evento confirmado.
- Trigger limpa metadados de lease quando a operação deixa de estar em processamento.
- Os RPCs internos ficam limitados a `service_role`.

## Fluxo de uma operação

1. Inscrição ou expiração gera uma linha em `access_operations`.
2. O cron de remoções de 5 minutos continua a identificar assinaturas fora da tolerância e apenas enfileira remoções.
3. O scheduler Railway consulta o Supabase a cada 10 segundos.
4. O RPC de claim adquire o bloqueio global e reserva uma única operação com token/lease.
5. O worker chama o endpoint interno de add/remove; o endpoint verifica grupo, membro, telefone e membership.
6. A mutação passa pelo coordenador FIFO da sessão Baileys.
7. O resultado HTTP é tratado apenas como pedido submetido; a operação continua pendente.
8. O evento real `group.participants.update` (ou verificação de snapshot na tentativa seguinte) confirma o estado no Supabase.
9. A confirmação atualiza a membership e a operação; só a entrada confirmada na Comunidade principal activa a assinatura e permite enfileirar subgrupos.
10. O lease global é libertado; a operação seguinte pode ser reclamada.

## Estado da produção observado

- Cron de remoções: job 1, `*/5 * * * *`, ativo.
- Worker SQL antigo: job 4, `10 seconds`, ativo.
- O worker SQL antigo e alguns triggers ainda despacham diretamente; não foram desligados.
- Estado da fila observado na última leitura: 24 add canceladas, 9 add falhadas, 13 add concluídas, 1 remoção concluída; sem operações pendentes na consulta.
- Serviço Railway: uma réplica configurada, volume persistente `/data`, último deploy consultado em SUCCESS.
- Migration de leases/RPCs aplicada na produção e confirmada no histórico remoto.
- O worker Railway ainda não foi ativado; os cron jobs antigos permanecem ativos.

## Sequência segura de rollout

1. Migration aplicada na produção e validada por leitura do histórico, colunas e permissões.
2. Integrar o PR #9 na branch Railway de produção e deixar o worker desligado durante o primeiro deploy.
3. Verificar deploy, `/health`, `/v1/access/orchestrator` e `/v1/access/worker`.
4. Fazer cutover coordenado dos cron/dispatchers antigos, preservando o produtor de remoções de 5 minutos.
5. Ativar o worker Railway e validar que está a reclamar a fila sem concorrência.
6. Testar com número e grupo de teste: add da Comunidade principal, confirmação, add de subgrupo, remoção, falha temporária, rate-limit/circuit breaker, falta de confirmação e recuperação após restart.
7. Só declarar a etapa concluída depois de verificar a lista real de participantes e os estados no Supabase.

## Rollback

- Definir `ACCESS_WORKER_ENABLED=false` e verificar que o worker parou.
- Restaurar o cron SQL de 10 segundos e os dispatchers antigos conforme as definições preservadas.
- Não alterar o cron de 5 minutos.
- Retomar a sessão e verificar a fila antes de aceitar novas inscrições.

## Critérios de aprovação

- Nunca existem duas mutações concorrentes na sessão.
- Um lease expirado pode ser recuperado sem permitir conclusão por worker antigo.
- Retry progressivo e circuit breaker respeitam limites do WhatsApp.
- A assinatura só inicia após confirmação real de entrada na Comunidade principal.
- Subgrupos só são processados depois da confirmação principal.
- Remoção só fica concluída após confirmação real de ausência/remoção.
- O cron de 5 minutos continua apenas como produtor da fila.
