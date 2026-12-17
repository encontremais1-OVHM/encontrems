# Plataforma de membros Encontre+ — SPA

## Experiência e navegação

- A experiência autenticada vive em `/app`.
- Início, Comunidades, Publicar, Mensagens e Perfil são separadores internos controlados por estado React.
- Trocar de separador ou avançar no onboarding não navega para outra rota e mantém o URL `/app`.
- O marketing público continua em `/`; o painel administrativo existente permanece separado.
- O layout adapta-se a mobile (barra inferior) e desktop (menu lateral).

## Regras de produto

- Só Super Admin Encontre+ cria, edita, arquiva e modera comunidades através do painel administrativo.
- Os membros podem entrar nas comunidades existentes.
- Os membros só publicam em comunidades onde têm associação ativa.
- O mural geral é reservado às publicações oficiais da Encontre+.
- Mensagens iniciais são conversas privadas individuais.
- A associação a uma comunidade da plataforma é independente dos grupos e operações antigas do WhatsApp.

## Identidade e autenticação

- Supabase Auth é a fonte de verdade da identidade.
- O registo usa número de telefone angolano e palavra-passe, com confirmação SMS obrigatória.
- A palavra-passe nunca é escrita na tabela `members`.
- `members.auth_user_id` associa a identidade autenticada ao perfil comercial existente.
- O perfil só é criado/associado depois de o backend confirmar o JWT e o telefone confirmado.
- A conta pode ser completada depois da verificação; a seleção de comunidades acontece no painel.

## Dados da plataforma

- `platform_community_memberships`: associação de membros às comunidades.
- `platform_posts`: publicações de comunidade e mural oficial.
- `platform_post_comments`: comentários.
- `platform_conversations` e `platform_conversation_members`: conversas privadas e participantes.
- `platform_messages`: mensagens individuais.

As tabelas novas têm RLS ativa, não concedem acesso direto a `anon` ou `authenticated` e são acedidas pela Netlify Function usando a service role apenas no servidor.

## API server-side

A função `/.netlify/functions/member-platform` valida o access token através de Supabase Auth, resolve o perfil do membro e aplica as regras de autorização antes de ler ou escrever dados. A publicação no mural geral exige simultaneamente o email oficial e `app_metadata.role = super_admin`.

## Configuração necessária antes de abrir o registo

1. Ativar Phone Auth no Supabase.
2. Ativar confirmação de telefone no registo.
3. Configurar e testar um fornecedor SMS com entrega em Angola.
4. Ativar a proteção contra palavras-passe comprometidas no Supabase Auth.
5. Confirmar no Netlify as variáveis server-side `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `VITE_SUPABASE_ANON_KEY` (ou `SUPABASE_ANON_KEY`).
6. Testar registo, OTP, login, recuperação de sessão, associação a comunidade, publicação, mural oficial e mensagens com contas de teste.

## Segurança e limitações conhecidas

- SPA e URL fixo não são mecanismos de segurança por si só; a segurança depende da validação do JWT, autorização server-side, RLS e segredos apenas no servidor.
- O painel não usa o perfil de utilizador editável no JWT para atribuir privilégios.
- A sessão do membro é guardada no armazenamento local do browser; para uma futura versão reforçada, migrar para cookies HttpOnly/SameSite geridos por servidor.
- As conversas atualizam mensagens a cada 5 segundos enquanto abertas e renovam a lista de conversas a cada 10 segundos; realtime/push, anexos, comentários visíveis no feed e recuperação de palavra-passe ainda precisam de iteração.
- O alerta Supabase para `pg_net` no schema `public` foi mantido por poder estar ligado a tarefas existentes; não mover sem auditar essas dependências.

## Publicação

Esta alteração está em branch e Pull Request para revisão. Não fazer merge nem deploy de produção sem validação do build, configuração de SMS e autorização explícita do proprietário.
