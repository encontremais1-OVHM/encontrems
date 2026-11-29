# Encontre+ — Fase B: Arquitectura do Access Orchestrator

**Data:** 2026-11-29  
**Branch:** `architecture/phase-b-access-orchestrator-2026-11-29`  
**Estado:** proposta arquitectural baseada na leitura do schema remoto, migrations, funções SQL e código actual.  
**Alterações de produção:** nenhuma. Não foram criadas tabelas, colunas, índices, migrations, workers, deploys ou operações WhatsApp.

## 1. Decisão arquitectural

O Encontre+ deve passar de uma execução distribuída de operações WhatsApp para um **modelo de fila durável com um único executor lógico por sessão**.

A inscrição pública deixa de chamar o WhatsApp. A inscrição valida e persiste o pedido; a pessoa fica em espera. Um coordenador selecciona uma operação elegível, e o serviço Railway que já mantém a sessão Baileys executa uma única mutação de cada vez, com confirmação real e reconciliação.

A arquitectura não deve tentar imitar uma pessoa, randomizar acções para ocultar automação, contornar limites ou prometer uma taxa de sucesso de 99,5%. O WhatsApp não publica limites estáveis para uma sessão Baileys não oficial e pode limitar ou suspender a conta independentemente do intervalo escolhido. O objectivo técnico é reduzir rajadas, duplicações, operações sem consentimento, inconsistências e recuperação agressiva após erros. Para escala e longevidade, a integração oficial do WhatsApp deve ser avaliada como caminho futuro.

### Princípios inegociáveis

1. Uma inscrição nunca dispara uma operação WhatsApp síncrona.
2. A entrada é 100% automática após a espera na fila: o Superadmin acompanha e configura, mas não adiciona nem aprova manualmente cada membro.
3. Uma sessão Baileys, um executor lógico e no máximo uma mutação em voo.
4. `access_operations` é a fila durável existente; não criar uma segunda tabela de jobs.
5. Nenhum estado de acesso é considerado concluído sem evidência WhatsApp verificável.
6. A Comunidade principal é confirmada antes de qualquer subgrupo.
7. Adições, remoções, convites e mensagens administrativas passam pelo mesmo controlo de sessão.
8. Uma falha de rede ou timeout não prova que a operação falhou; reconciliar antes de repetir.
9. Uma renovação válida, um pagamento em revisão e um número protegido bloqueiam a remoção.
10. Sem rajadas de recuperação: depois de pausa/restart, retomar uma operação por vez.
11. Nenhuma migration é criada antes de reconciliar integralmente o baseline remoto.

## 2. Arquitectura lógica proposta

```text
SITE / INSCRIÇÃO PÚBLICA
        |
        v
NETLIFY API — validação, consentimento, idempotência
        |
        +--> members
        +--> subscriptions (pending)
        +--> group_memberships (pending)
        +--> access_operations (queued)
        |
        v
SUPABASE — fila durável e estado comercial
        |
        v
COORDENADOR ÚNICO
  - selecciona prioridade
  - valida subscrição/pagamento/protecção
  - reclama uma operação
  - respeita pausa global e cooldown
        |
        v
RAILWAY: Encontre-Bailyler-23
  - mesma sessão /data
  - fila serial no processo existente
  - mutex por sessão
  - circuit breaker
  - validação de contexto
        |
        v
WHATSAPP / BAILEYS
        |
        +--> resposta técnica (não é confirmação final)
        +--> webhook / snapshot real
                    |
                    v
             SUPABASE RECONCILIA
             - joined / removed
             - activa subscrição
             - liberta próximo passo
             - audit_logs
```

O coordenador e a fila serial são responsabilidades lógicas, não um segundo servidor Baileys. O serviço Railway existente mantém a única sessão persistida em `/data`. Não criar outra réplica, outro serviço, outro directório de autenticação ou outra ligação WhatsApp para processar filas.

## 3. Inventário existente — o que reutilizar

Snapshot e leitura efectuados no Supabase remoto em 2026-11-29. As contagens são apenas fotografia daquele momento.

| Necessidade | Estrutura existente | Decisão |
|---|---|---|
| Identidade e contactos | `members` | Reutilizar |
| Comunidades/plano | `communities`, `whatsapp_groups`, `plans` | Reutilizar |
| Ligação e sessão lógica | `whatsapp_connections` | Reutilizar; não guardar credenciais Baileys aqui |
| Estado da presença por grupo | `group_memberships` | Reutilizar |
| Fila e idempotência de operações | `access_operations` | Fila única para add/remove |
| Ciclo comercial | `subscriptions` | Reutilizar |
| Cobrança e prova | `payments`, `payment_events` | Reutilizar |
| Webhooks e eventos | `whatsapp_webhook_events`, `webhook_events` | Reutilizar com responsabilidades separadas |
| Auditoria | `audit_logs` | Reutilizar como histórico, não como configuração activa |
| Mensagens ao membro | `notifications` | Reutilizar |

### Campos relevantes já existentes

- `access_operations`: `operation_type`, `status`, `idempotency_key`, `attempts`, `external_operation_id`, `last_error`, `executed_at`, `next_retry_at`, `dispatch_request_id`.
- `group_memberships`: `status`, `external_participant_id`, `invited_at`, `joined_at`, `removed_at`, `last_synced_at`.
- `subscriptions`: `status`, `starts_at`, `expires_at`, `grace_ends_at`, `activated_at`, `whatsapp_activated_at`, `ended_at`.
- `payments`: `payment_type`, `status`, `idempotency_key`, `paid_at`, `verified_at`, `metadata`.
- `whatsapp_connections`: `connection_status`, `last_connected_at`, `last_disconnected_at`, `last_error`.

### Lacunas reais confirmadas

Não foi encontrada estrutura durável dedicada a:
- estado global do circuit breaker e pausa da sessão;
- parâmetros activos da fila e último instante de mutação;
- números protegidos (com âmbito, validade, motivo e actor);
- inventário/snapshot completo de participantes externos;
- histórico detalhado de cada tentativa para além dos campos agregados em `access_operations`.

Não criar estas estruturas nesta fase documental. Após o baseline, decidir se algumas capacidades podem ser acrescentadas a `whatsapp_connections` e se as duas entidades que realmente exigem histórico relacional próprio justificam tabelas novas. Não usar `audit_logs` como substituto de estado activo: é um registo histórico e não uma fonte transaccional de protecção ou bloqueio.

## 4. Fluxo de inscrição e entrada

### 4.1 No momento da inscrição

A API pública deve:
1. Validar os campos, consentimento, telefone normalizado e comunidade/grupos seleccionados.
2. Resolver duplicados por telefone + comunidade e reutilizar a inscrição existente quando aplicável.
3. Criar/actualizar `members`, criar `subscriptions` em estado pendente e criar as associações em `group_memberships`.
4. Criar a operação de entrada da Comunidade principal em `access_operations` com chave idempotente.
5. Criar operações dos subgrupos como dependentes lógicas da entrada principal; não as despachar ainda.
6. Responder ao utilizador com “Inscrição recebida — entrada em fila”, sem dizer “Com acesso”.
7. Não chamar `process_pending_whatsapp_adds`, Baileys ou qualquer endpoint de mutação no pedido HTTP da inscrição.

O registo da inscrição deve ser rápido e independente da disponibilidade do WhatsApp. Se o serviço estiver desligado, a inscrição continua guardada e fica pendente.

### 4.2 Ordem de entrada

1. Validar que a comunidade e o grupo de avisos estão activos e sincronizados.
2. Verificar que a subscrição ainda é elegível e que não existe associação já confirmada.
3. Adicionar/encaminhar para a Comunidade principal usando a estratégia técnica já implementada.
4. Esperar por evento autenticado ou snapshot real que prove presença.
5. Só após confirmação principal, colocar o primeiro subgrupo na fila.
6. Processar subgrupos sequencialmente, nunca em paralelo.
7. Confirmar cada subgrupo de forma independente.
8. Só então apresentar a adesão completa como concluída.

Se o WhatsApp devolver HTTP 200/202, isso é apenas aceitação técnica do pedido. O estado `joined` depende da confirmação real. **O comportamento normal é a adição directa automática pelo serviço Baileys**, preservando a experiência actual: depois de sair da fila, a operação adiciona o número à Comunidade e, quando o WhatsApp emitir a respectiva notificação nativa, a pessoa verá no WhatsApp que foi adicionada. O sistema não pede ao Superadmin para executar a inclusão, nem envia um link de convite como substituto normal. A aplicação não consegue forçar uma notificação nativa que o próprio WhatsApp não emita. Se a privacidade do membro impedir a adição directa, registar o marcador de convite e aguardar aceitação; não reenviar convites repetidamente. O link individual de continuação retoma a mesma inscrição e a mesma chave idempotente.

### 4.3 Início dos 30 dias

Os 30 dias gratuitos começam no instante da confirmação real de entrada na Comunidade principal, não no instante da inscrição nem quando o pedido entra na fila. O trigger `activate_subscription_on_whatsapp_join` e a salvaguarda `require_verified_whatsapp_join` já existentes devem ser preservados e testados; não criar um segundo motor de activação.

## 5. Fila única, prioridade e serialização

### 5.1 A fila existente

`access_operations` continua a ser o registo durável de trabalho. Não criar `access_jobs` nem outra tabela paralela. Cada operação deve ter:
- uma chave idempotente estável;
- um único alvo (membro + grupo);
- tipo add/remove;
- estado e número de tentativas;
- instante de próxima elegibilidade;
- referência da chamada externa;
- resultado/erro técnico;
- confirmação final reconciliada separadamente.

Uma operação nunca deve ser apagada para “limpar” a fila; deve terminar em estado coerente e auditável.

### 5.2 Prioridades de negócio

Ordem de decisão recomendada:
1. **Interrupção de segurança:** pausa global, sessão desconectada, credenciais inválidas ou rate-limit — nenhuma mutação é enviada.
2. **Protecção e renovação:** cancelar/adiar remoção quando há protecção activa ou pagamento válido.
3. **Reconciliação:** verificar operações em estado incerto antes de criar novas chamadas.
4. **Remoção elegível:** apenas depois de expirar a subscrição e a tolerância, sem pagamento válido nem protecção.
5. **Entrada na Comunidade principal:** FIFO por data de criação, respeitando elegibilidade e cooldown.
6. **Subgrupos:** apenas depois de a entrada principal estar confirmada.
7. **Mensagens administrativas:** sujeitas ao mesmo controlo de sessão; notificações críticas não podem abrir um caminho paralelo de envio.

A prioridade não deve permitir que uma remoção ultrapasse uma protecção ou uma renovação válida. O FIFO deve ser preservado dentro de cada classe de prioridade.

### 5.3 Exclusão mútua

- Uma única fila serial no processo do serviço Railway actual.
- Um mutex global por sessão, não apenas por operação ou grupo.
- Uma mutação WhatsApp em voo no máximo.
- O serviço mantém uma única réplica enquanto usar esta sessão.
- A reclamação de operação no banco deve ser atómica e condicional ao estado actual; o bloqueio de linha `FOR UPDATE SKIP LOCKED` existente é útil, mas não substitui o mutex global da sessão.
- Não iniciar um segundo executor Netlify para as mesmas operações.
- Após restart, o executor lê a fila durável, reconcilia operações `processing` antigas e só depois volta a despachar.

O bloqueio actual protege uma linha de `access_operations`; não impede que duas linhas diferentes sejam enviadas em simultâneo. O novo desenho tem de fechar essa lacuna.

## 6. Ritmo operacional, cooldown e limites

Não existe um intervalo público que garanta que o WhatsApp não limite uma sessão Baileys. Um atraso aleatório ou “ritmo humano” não transforma automação em comportamento humano legítimo e não deve ser usado como mecanismo de evasão.

Política segura proposta:
- concorrência máxima: **1 mutação por sessão**;
- sem rajadas e sem “catch-up” depois de uma pausa;
- uma operação por ciclo de despacho;
- cooldown global configurável entre mutações, não apenas cooldown por membro;
- valor inicial do cooldown a definir após reconciliação do baseline, leitura das regras aplicáveis e teste controlado com consentimento; não inventar um número como se fosse limite oficial;
- quando a operação recebe rate-limit, parar toda a fila de mutações da sessão, não apenas a operação que falhou;
- retomar apenas após o período de arrefecimento e verificação de saúde, com uma única operação de teste/retoma;
- qualquer novo rate-limit reabre imediatamente o circuito;
- não repetir automaticamente uma operação cujo resultado seja incerto sem primeiro consultar a presença real.

O código SQL actual aplica 6 horas de espera quando identifica `rate-overlimit` numa adição. A Fase B deve elevar esta regra de backoff por operação para uma pausa coordenada de toda a sessão, mantendo o valor existente como referência mínima inicial, não como garantia de desbloqueio.

## 7. Circuit breaker da sessão

Estados lógicos:
- **CLOSED:** serviço saudável; a fila pode despachar uma operação elegível.
- **OPEN:** mutações bloqueadas. A fila continua a aceitar inscrições e pedidos, mas não envia chamadas.
- **HALF-OPEN:** após cooldown e validação de ligação/permissões, permite apenas uma operação controlada; qualquer sinal de erro reabre o circuito.

Condições de abertura:
- `rate-overlimit`, HTTP 429 ou resposta explícita de limitação;
- sessão desconectada, stream/ack em erro ou reconexões repetidas;
- 401/assinatura inválida/credencial inválida;
- perda de permissões de administrador/owner;
- falha repetida de leitura do estado real dos participantes;
- divergência entre estado interno e presença WhatsApp.

Tratamento:
- Rate-limit/desconexão/credencial: pausa global.
- Falta de permissão num grupo específico: suspender esse grupo e exigir verificação; se a permissão da conta administradora foi perdida globalmente, abrir o circuito global.
- Erro de telefone/identidade ou alvo inválido: falha terminal daquela operação, sem repetir.
- Timeout/5xx/ack ambíguo: marcar como incerto/retry controlado e reconciliar antes de repetir.
- Circuito OPEN não impede inscrição nem renovação; impede apenas mutações WhatsApp.

A persistência durável do estado OPEN/HALF-OPEN é uma lacuna de schema. Não simular persistência apenas com memória do processo, porque um restart apagaria o estado. Após o baseline, escolher entre acrescentar campos adequados a `whatsapp_connections` ou uma estrutura mínima de configuração operacional, sem duplicar a fila.

## 8. Remoção e protecção comercial

### 8.1 Elegibilidade para remover

Uma remoção por expiração só pode entrar em execução quando:
- a subscrição terminou;
- terminou também a tolerância de 5 dias;
- não existe renovação paga;
- não existe pagamento de renovação pendente/under_review ainda válido;
- o número não está protegido;
- o membro não tem outra subscrição válida para a mesma comunidade;
- o alvo e o grupo continuam activos e correctamente associados.

A regra de 30 dias + 5 dias mantém-se. Uma subscrição renovada cancela todas as remoções pendentes que lhe digam respeito.

### 8.2 Pagamentos pendentes

Os estados existentes incluem `initiated`, `pending`, `under_review`, `paid`, `failed`, `rejected`, `cancelled` e `refunded`.

- `paid`: activar/estender a subscrição de forma idempotente e cancelar remoções pendentes.
- `under_review`: bloquear remoção até decisão.
- `pending`/`initiated`: bloquear enquanto a intenção de pagamento/checkout estiver dentro do prazo de validade definido pelo fornecedor.
- `failed`/`rejected`/`cancelled`/`refunded`: não bloqueiam por si só, salvo disputa ou revisão administrativa activa.

O schema actual de `payments` não apresenta uma coluna própria de expiração do checkout. A validade deve ser confirmada com o contrato do fornecedor e representada de forma explícita antes de implementar a regra; não manter remoções bloqueadas indefinidamente nem assumir uma duração não documentada.

### 8.3 Remoção técnica

1. A operação entra na fila como `queued`.
2. Antes do despacho, revalidar subscrição, pagamentos, protecção e presença.
3. Executar uma única remoção.
4. Consultar a lista real de participantes.
5. Marcar `group_memberships.status = removed` apenas quando a ausência estiver confirmada.
6. Se a resposta for ambígua, manter pendente e reconciliar; nunca declarar removido apenas porque a chamada HTTP foi aceite.
7. Finalizar a subscrição só depois de todas as associações activas elegíveis estarem realmente removidas.

Remoções manuais autorizadas também passam pela mesma fila e pelo mesmo mutex. Não podem contornar a pausa global.

## 9. Números protegidos e participantes externos

### Números protegidos

Requisitos de domínio:
- número normalizado E.164;
- âmbito global ou por comunidade/grupo;
- motivo e actor que criou a protecção;
- protecção temporária ou permanente;
- início/fim e estado activo;
- histórico de alterações;
- precedência absoluta sobre qualquer remoção automática.

A estrutura actual inspeccionada não tem um campo de protecção equivalente. Não inventar um estado dentro de `group_memberships` nem guardar a protecção apenas em `audit_logs`. É uma lacuna que exige decisão de schema depois do baseline.

### Participantes externos

A lista real de participantes WhatsApp pode conter números que não existem em `members`. Esses números devem ser classificados como externos, nunca convertidos automaticamente em membros nem removidos por inferência.

A futura reconciliação deve distinguir:
- participante WhatsApp observado;
- membro Encontre+ associado;
- número desconhecido/externo;
- identidade LID sem resolução segura;
- número protegido.

Se uma identidade não puder ser associada com confiança a um número, não executar remoção por aproximação. A reconciliação deve registar a observação e solicitar revisão.

## 10. Renovação, pagamentos e notificações

- A adesão inicial mantém-se gratuita.
- O acesso inicial é de 30 dias a partir da confirmação real da Comunidade principal.
- A renovação custa 1.000 Kz e acrescenta 30 dias após confirmação de pagamento.
- A tolerância é de 5 dias depois do vencimento.
- Avisos de renovação são idempotentes e não podem ser enviados em duplicado.
- O webhook do fornecedor deve validar assinatura, evento externo e idempotência antes de actualizar `payments`.
- A confirmação de pagamento e a extensão da subscrição devem ocorrer numa transacção/rotina idempotente.
- Pagamento confirmado cancela as operações de remoção ainda não executadas.
- O envio de mensagens de renovação deve passar pelo mesmo gateway serial de sessão, não por uma chamada independente a `/messages/send` em paralelo com a fila.

## 11. Reconciliação, recuperação e idempotência

### Após cada operação

- Guardar resultado técnico.
- Aguardar evento webhook autenticado ou consultar snapshot.
- Actualizar a associação apenas com prova.
- Registar o evento em `audit_logs`.
- Libertar a próxima operação só quando a mutação anterior estiver resolvida ou classificada como incerta e colocada em pausa.

### Após timeout ou restart

1. Não assumir que a operação não aconteceu.
2. Consultar a presença real.
3. Se o participante já estiver presente/ausente conforme o objectivo, reconciliar como concluído.
4. Se a evidência for inconclusiva, manter pendente e não repetir imediatamente.
5. Se for seguro repetir, conservar a mesma chave idempotente.
6. Nunca criar uma segunda operação para contornar uma operação antiga em estado incerto.

## 12. Problemas concretos do código actual a corrigir na implementação

A leitura de `main`, das funções SQL e dos schedules confirmou estes pontos:

1. **Duas rotas agendadas de remoção:** `enforce-access` (5 minutos) chama `processPendingRemovals`; `manual-removals` (1 minuto) também selecciona e executa remoções. Não há lease global comum demonstrado. A implementação deve ter um único despachante.
2. **Concorrência por sessão:** `FOR UPDATE SKIP LOCKED` protege a linha da operação, mas não impede chamadas simultâneas para linhas diferentes.
3. **Despacho directo na continuação pública:** `/public/registrations/continue` chama `rpc/process_pending_whatsapp_adds` no próprio pedido HTTP. Deve apenas reabrir/enfileirar a operação e responder 202.
4. **Filtro de operação na função SQL:** a definição observada de `process_pending_whatsapp_adds` filtra `idempotency_key LIKE 'renewal-add:%'`. A rota de continuação usa a chave `renewal-add:registration:<membership>`, mas a convenção da inscrição inicial precisa de ser confirmada e uniformizada. Não criar uma segunda função concorrente para contornar o filtro.
5. **Mensagens fora do gateway:** `enforce-access` envia lembretes via `/messages/send`; estas mutações também têm de respeitar o mutex da sessão.
6. **Backoff isolado:** o atraso de 6 horas em `rate-overlimit` está associado à operação de adição; falta uma pausa global coordenada para todas as mutações.
7. **Pagamento pendente:** o executor de remoção ainda precisa de uma verificação inequívoca de pagamento de renovação válido antes de chamar WhatsApp.
8. **Estado de protecção/external:** não há persistência dedicada identificada; não implementar com campos improvisados.

## 13. Baseline e disciplina de migrations

O histórico remoto consultado tem 22 migrations. A auditoria da Fase A identificou versões divergentes entre o histórico remoto e os ficheiros no GitHub. Esta Fase B não deve:
- criar uma migration com timestamp presumido;
- renumerar migrations aplicadas;
- reaplicar SQL por nome semelhante;
- fazer reset ao projecto;
- alterar funções remotas directamente;
- usar tabelas novas como forma de evitar compreender o schema actual.

Passo obrigatório antes de DDL:
1. recuperar o schema remoto completo com `supabase db pull`/schema diff num ambiente seguro;
2. recuperar definições de funções, triggers, policies, constraints, índices e cron jobs;
3. comparar com os 22 registos do histórico remoto;
4. criar um baseline versionado fiel e revisto;
5. só depois preparar migrations incrementais e reversíveis para as lacunas confirmadas.

## 14. Plano de implementação após aprovação do desenho

| Etapa | Trabalho | Critério de saída |
|---|---|---|
| B1 | Baseline remoto e mapa de dependências | schema/migrations reconciliados |
| B2 | Contrato único de operação e chaves idempotentes | add/remove/renewal usam o mesmo modelo |
| B3 | Gateway serial no Railway existente | uma sessão, uma mutação em voo |
| B4 | Despacho único e remoção dos executores duplicados | um só ponto de execução |
| B5 | Circuit breaker persistente e backoff global | rate-limit pausa toda a sessão |
| B6 | Fluxo de entrada por etapas | Comunidade confirmada antes de subgrupos |
| B7 | Protecção de pagamentos e renovação | nenhuma remoção com renovação válida |
| B8 | Modelo de números protegidos e externos | sem falsos membros nem remoções inseguras |
| B9 | Superadmin de filas e auditoria | estado, tentativas, pausa e motivo visíveis |
| B10 | Testes e rollout controlado | critérios abaixo aprovados |

## 15. Testes de aceitação obrigatórios

- 20 inscrições simultâneas criam 20 registos de fila, mas não originam 20 chamadas simultâneas.
- Uma sessão só tem uma mutação WhatsApp em voo.
- Uma inscrição nova nunca chama Baileys no request HTTP público.
- A Comunidade principal é confirmada antes de qualquer subgrupo.
- Uma resposta HTTP 200/202 sem evento/snapshot não marca acesso como confirmado.
- Um webhook duplicado não duplica associação nem activação.
- Um restart com operação `processing` não duplica a adição/remoção.
- Um rate-limit pausa adições, remoções e mensagens da mesma sessão.
- A fila não dispara uma rajada quando a pausa termina.
- Uma subscrição dentro dos 30 dias ou dos 5 dias de tolerância não é removida.
- Um pagamento `under_review` ou checkout válido bloqueia a remoção conforme a política documentada.
- Um pagamento `paid` cancela operações de remoção pendentes.
- Um número protegido nunca é removido automaticamente.
- Um participante externo nunca é transformado em membro nem removido por inferência.
- Uma identidade LID não resolvida bloqueia a remoção.
- A remoção só é concluída após confirmação de ausência no snapshot real.
- O histórico de auditoria permite reconstruir quem/que processo fez cada alteração.

## 16. Painel operacional do Superadmin — requisitos obrigatórios

O Superadmin deve conseguir acompanhar a fila sem se tornar executor manual. A operação de entrada continua automática e não depende de clique de aprovação individual.

### Indicadores em tempo real

- **Na fila:** operações elegíveis ainda não despachadas, discriminadas por Comunidade principal e subgrupos.
- **Em processamento:** operação reclamada/enviada cuja confirmação ainda não chegou.
- **Adicionados:** entradas confirmadas por evento/snapshot WhatsApp, nunca apenas por HTTP 200/202.
- **Por adicionar:** inscrições válidas ainda pendentes, incluindo as que aguardam cooldown, ligação, reconciliação ou dependência da Comunidade principal.
- **Com erro:** operações falhadas, com motivo, número de tentativas e próxima acção.
- **Pausados:** fila suspensa por circuito aberto, rate-limit, desconexão ou falta de permissões.
- **Remoções pendentes / concluídas / falhadas:** com as mesmas regras de confirmação real.
- **Última actividade e próxima elegibilidade:** timestamps exactos da fila, sem inventar estimativas.

### Lista operacional

Cada linha deve mostrar membro, telefone parcialmente mascarado conforme permissões, Comunidade/grupo, tipo de operação, estado, posição/prioridade FIFO, tentativas, criado em, última tentativa, próxima elegibilidade, erro e acção recomendada.

### Acções administrativas

- Pausar/retomar a fila global (com confirmação e motivo).
- Reprocessar operação falhada apenas depois de reconciliação e verificação de elegibilidade.
- Abrir detalhes de auditoria.
- Não disponibilizar botão “Adicionar agora” como caminho normal nem permitir bypass do mutex/circuit breaker.
- Não permitir marcar manualmente uma pessoa como `joined`; apenas evento/snapshot verificado pode confirmar.

### Fonte dos indicadores

A fonte de verdade é `access_operations` + `group_memberships` + eventos/snapshots WhatsApp existentes. Os totais devem ser agregados no servidor/banco, sem depender dos primeiros 500 registos da listagem. A UI deve distinguir inscrições únicas de operações (uma inscrição pode gerar uma operação principal e várias de subgrupos).

## 17. Infraestrutura observada e limites

- Railway: serviço actual `Encontre-Bailyler-23`, uma réplica, sessão persistente em `/data`, deploy observado SUCCESS em 2026-11-27.
- O serviço deve continuar a ser o único proprietário da sessão Baileys.
- Netlify de produção ainda não está identificado de forma conclusiva na conta conectada; o proprietário publica manualmente. Não fazer deploy nem alterar variáveis nesta fase.
- Não foram alterados dados do Supabase, migrations, schedules, sessão WhatsApp, volumes, variáveis ou deploys.

## 18. Conclusão

A arquitectura recomendada é **uma fila durável existente (`access_operations`) + um coordenador de elegibilidade + um gateway serial no serviço Railway que já possui a sessão + confirmação por webhook/snapshot + circuit breaker global**.

Não criar uma tabela de fila nova. Não manter executores concorrentes. Não iniciar o relógio dos 30 dias antes da confirmação real. Não remover enquanto pagamento válido ou protecção estiver activo. Não tentar compensar limites do WhatsApp com imitação humana: quando a plataforma limita, o sistema pára e protege a sessão.

A Fase B fica arquitecturalmente definida por este documento. A implementação deve começar pela reconciliação do baseline remoto, não por DDL ou deploy.
