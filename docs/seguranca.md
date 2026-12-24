# Segurança, arquitetura e continuidade (CRM + Intelligence)

Registro da auditoria técnica da Fase 0 (especificação-mestra v1.0) e das
regras que valem para todas as fases. Atualizar a cada fase.

## Arquitetura

| Parte | Como é |
| --- | --- |
| Aplicação | Next.js 16 (App Router), React 19, TypeScript. Um único projeto serve o site, o Intelligence (`/intelligence`) e o CRM (`/crm`). |
| Hospedagem | Vercel. As funções rodam em `gru1` (São Paulo), a mesma região do banco (`regions` no `vercel.json`, dez/2026; antes `iad1`, EUA). Prévias de cada branch/PR são publicadas automaticamente. |
| Banco | Postgres no Neon, acessado com `pg` (sem ORM), sempre com parâmetros (`$1`, `$2`…). CRM e Intelligence compartilham o banco e a tabela de usuários (`internal_users`). |
| Estrutura do banco | `ensureSchema` em `src/lib/db.ts`, em versões (`schema_migrations`). Cada versão só acrescenta; roda uma vez e grava a versão. |
| Integrações | Meta Ads (Intelligence, leitura), WhatsApp Business Platform (CRM; ainda sem número conectado em produção). |

## Autenticação

- Login por usuário e senha, compartilhado entre Intelligence e CRM.
- Senhas com **Argon2id** (`src/lib/password.ts`); hashes antigos (scrypt) são
  convertidos no próximo login correto.
- Sessão assinada (HMAC) em cookie `httpOnly`, `SameSite=Lax`, `Secure` em
  produção, válida por 12h. A cada requisição o servidor relê a conta: conta
  desativada, senha redefinida ou sessão encerrada perdem o acesso na hora
  (`session_version`).
- 2FA (TOTP) obrigatório para o **administrador geral** e, desde a Fase 2,
  para todo **Administrador do CRM**; segredo guardado criptografado
  (`src/lib/secret-crypto.ts`), com códigos de recuperação. Promover alguém
  sem 2FA a Administrador encerra as sessões dessa pessoa.
- Encerramento remoto de sessões: o Administrador do CRM desconecta uma
  pessoa de todos os dispositivos (`session_version`).
- Limite de tentativas de login por IP e por usuário (5/min). Hoje vale por
  instância do servidor (memória), não no conjunto: ver pendências.
- Recuperação de senha: feita pelo administrador (não há e-mail no sistema).

## Autorização

- `src/proxy.ts` só barra quem não tem sessão; a decisão real é feita no
  servidor, em cada rota (`src/lib/auth-context.ts`, `src/lib/crm-auth.ts`).
- **Legado Financeiro** (`/financeiro`, dez/2026): página própria, com entrada
  própria e o mesmo login. Só o **administrador geral** (2FA obrigatório) vê o
  painel e usa `/api/financeiro/` (`src/lib/finance-panel.ts`). Os números
  ficam só no banco (`finance_panel`, um documento com versão; as últimas 300
  versões em `finance_panel_versions`), nunca no código: este repositório é
  público. O servidor confere o formato de tudo que é salvo, e quem salva em
  cima de uma versão antiga recebe a atual em vez de sobrescrever.
- CRM: perfis Administrador, Gestor, Comercial e Marketing
  (`src/lib/crm-permissions.ts`), conferidos em todas as rotas `/api/crm/**`.
  Desde a Fase 2, cada pessoa pode ter exceções por módulo e ação, aplicadas
  no servidor (`effectiveCapabilities`); "Usuários e permissões" só vem pelo
  perfil Administrador, nunca por exceção.
- Logins só do CRM (Analista sem empresas no Intelligence) são criados,
  redefinidos e desativados no CRM pelo Administrador, sempre confirmando a
  própria senha; os demais continuam com o administrador geral.
  Desde a evolução v1.0, o Comercial **vê** todos os leads, oportunidades,
  clientes e históricos, mas só **mexe** nos seus e nos sem responsável:
  toda checagem de registro no servidor (`requireContact`, `requireDeal`,
  `requireTask` em `src/lib/crm-access.ts`) é "interagir" por padrão e só as
  leituras declaram "ver" — uma rota nova que esquecer de dizer fica
  fechada, nunca aberta. Interagir num lead de outra pessoa responde 403
  (com a orientação de pedir transferência). As mensagens de WhatsApp de
  leads de outros não saem do servidor para o Comercial (nem na lista, nem no
  painel, nem a mídia). Quem tiver a exceção "ver todos os leads" retirada
  volta a receber "não encontrado" para registros de outros.
- Logins de clientes (Intelligence) nunca entram no CRM.

## Proteção técnica

- HTTPS (Vercel). Cabeçalhos: `X-Frame-Options: DENY`,
  `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy` (`next.config.ts`).
- SQL sempre parametrizado; nenhum HTML vindo de usuário é renderizado.
- Webhook do WhatsApp aceita só chamadas assinadas pela Meta.
- Segredos só em variáveis de ambiente da Vercel; nunca em código, logs ou
  respostas. Em testes, a URL da Meta pode apontar para um servidor falso
  (`WHATSAPP_GRAPH_BASE_URL` e, para os anúncios, `META_GRAPH_BASE_URL`), o
  que é ignorado na Vercel — a chave nunca vai para outro endereço.
- Indicadores de mídia no CRM (Fase 7): só leitura na Meta, com a mesma
  chave do Intelligence, e ninguém vê pelo CRM contas de anúncio fora do
  próprio acesso no Intelligence.
- Assistente de IA (Fase 7): a chave `ANTHROPIC_API_KEY` fica só nas
  variáveis de ambiente da Vercel; o navegador nunca fala com a Anthropic.
  A IA recebe só os dados que a pessoa já pode ver naquela análise, sem
  telefones nem e-mails; o texto gerado não é salvo; cada pedido é
  auditado sem o conteúdo; limite de 30 pedidos por pessoa por dia. Nos
  testes, `CRM_AI_BASE_URL` aponta para uma API falsa (ignorado na Vercel).
  Enviar dados de leads e clientes para a Anthropic é tratamento de dados
  pessoais por um fornecedor: avalie e registre isso na política de
  privacidade antes de ligar a IA.
- Link público de proposta (evolução v1.0): `/proposta/<código>` com 24
  bytes aleatórios, fora do login (é para o cliente). Mostra só a versão
  enviada daquela proposta, não é indexado (`noindex`) e não repassa o
  endereço (`no-referrer`); o vendedor pode renovar (o antigo para de
  funcionar) ou desativar. As rotas públicas têm limite de tentativas por IP;
  quem está logado como equipe não marca "visualizada" nem responde pelo
  cliente. A aprovação guarda nome, e-mail, documento, IP, navegador, versão
  e a impressão digital (SHA-256) do conteúdo — evidência de aceite, não
  assinatura eletrônica qualificada.
- Documentos e anexos (evolução v1.0): até 4 MB, guardados no banco (com
  `sha256`); só PDF, Office, imagens JPEG/PNG/WebP, texto e CSV, com o tipo
  conferido pelos primeiros bytes do arquivo (um executável renomeado para
  .pdf é recusado; HTML e SVG nunca são aceitos). O download só sai para
  quem vê o registro, sempre como anexo (`Content-Disposition: attachment`,
  `nosniff`, sem cache) — o navegador não abre o arquivo dentro do CRM.
  Arquivar não apaga; os arquivos entram no backup do banco (o que aumenta
  o tamanho dele: acompanhe o plano do Neon). Não há antivírus: quem baixa
  deve tratar documentos de terceiros com o cuidado habitual.
- Mídia do WhatsApp (varredura de 28/11/2026): o tipo do arquivo é
  escolhido por quem manda a mensagem, então só fotos, áudio e vídeo abrem
  no navegador; HTML, SVG, PDF e o resto viram download
  (`application/octet-stream`). Toda resposta de `/api/crm/media` e
  `/api/crm/files` vai com `nosniff` e CSP `sandbox` (sem scripts, sem
  acesso à sessão) — `src/lib/media-headers.ts`.
- Exportações CSV: todas passam por `toCsvCell` (`src/lib/csv.ts`), que
  neutraliza fórmulas de planilha (`= + - @`) com um `'` na frente.
- Ataques automatizados: `tests/suites/pentest.api.mjs` roda em todo PR
  (cookies forjados, troca de perfil, rotas sem login, mídia maliciosa,
  CSV, webhook, cron, propostas). Relatório completo em
  `docs/seguranca-varredura-2026-11-28.md`.
- Dependências: `npm audit` sem falhas em 28/11/2026 (Next.js 16.4.6). A
  verificação automática (CI) roda em todo PR.

## Auditoria (registro de ações)

`audit_log` (visível ao administrador geral no Intelligence): acessos e 2FA,
criação/desativação de usuários (Intelligence e logins só do CRM), troca de
perfil e de permissões do CRM (antes → depois), cargo e departamento,
redefinição de senha, encerramento de sessões, importações, desfazer
importação, exportações, disparo/cancelamento/exclusão de campanhas. O
histórico de cada contato (`crm_events`) guarda quem mudou o quê e quando,
inclusive valores e etapas das oportunidades.

## Como as mudanças vão ao ar

1. Cada fase é um PR. A verificação automática (`.github/workflows/ci.yml`)
   roda tipos, lint, build e os testes de `tests/` (banco local descartável e
   Meta falsa; nunca o banco real nem mensagens reais).
2. A prévia da Vercel **não altera a estrutura do banco de produção**
   (`schemaChangesAllowed` em `src/lib/db.ts`): só a publicação oficial faz
   isso. Uma prévia com banco próprio (branch do Neon) pode liberar com
   `ALLOW_SCHEMA_MIGRATIONS=1`.
3. Publicação só quando o responsável pede ("publica"). Antes de mudanças
   estruturais, backup (abaixo).

## Continuidade

**Hoje**
- Plano Free do Neon: restauração para qualquer momento das últimas ~6 horas.
- Exportação CSV de contatos pela tela; desfazer importação.

**Antes de entrarem dados reais (decisão pendente com a diretoria)**
- Neon pago (Launch: restauração de até 7 dias).
- Backup próprio diário criptografado fora do Neon, retenção de 30 diários e
  12 mensais, teste de restauração trimestral.
- Banco em São Paulo (`gru1`) e funções em `gru1`: feito (dez/2026).
- Cópia do banco por prévia (integração Neon–Vercel) e prévias protegidas por
  login da Vercel.

**Restaurar (procedimento)**
1. No Neon, criar uma branch a partir do momento anterior ao problema.
2. Conferir os dados na branch.
3. Trocar `DATABASE_URL` de produção para a branch restaurada (ou restaurar a
   principal), publicar de novo e registrar o ocorrido.

## Resposta a incidentes

1. Conter: desativar o usuário envolvido / encerrar sessões (Intelligence →
   Acessos); trocar o segredo comprometido na Vercel (sessão, Meta, WhatsApp).
2. Avaliar: `audit_log`, histórico dos contatos e logs da Vercel.
3. Corrigir e publicar; restaurar dados se preciso (acima).
4. Registrar o incidente e, se houver dado pessoal afetado com risco aos
   titulares, avaliar comunicação à ANPD e aos titulares (LGPD art. 48).

## LGPD (rascunho, validar com o jurídico)

| Dado | Finalidade | Base legal provável |
| --- | --- | --- |
| Leads e contatos de empresas (nome, cargo, telefone, e-mail) | Prospecção e relacionamento comercial B2B | Legítimo interesse (art. 7º, IX), com descadastro sempre disponível |
| Mensagens e campanhas de WhatsApp | Comunicação comercial | Consentimento registrado no contato (`consent_status`, origem e data); "SAIR" descadastra na hora. Prospecção fria (contatos sem consentimento): decisão de Administrador/Gestor registrada na auditoria, sempre com o botão "Não quero receber", e nunca para quem pediu para sair |
| Clientes ativos e contratos (Fase 5 nova) | Execução do contrato | Execução de contrato (art. 7º, V) |
| Usuários da equipe | Acesso e auditoria | Execução de contrato / legítimo interesse |

- Retenção: definir prazo para leads inativos (sugestão: anonimizar após 24
  meses sem interação, salvo cliente ativo).
- Direitos dos titulares: corrigir, arquivar, exportar tudo de um contato
  (JSON) e anonimizar sob pedido — painel do contato, Detalhes e histórico,
  só Administrador, com auditoria (evolução v1.0).
- Transferência internacional: banco (Neon) e funções (Vercel) em São Paulo
  (`gru1`) desde dez/2026. Saem do país só as chamadas às APIs da Meta, do
  Google e da Anthropic.

## Achados da auditoria (Fase 0) e situação

| Achado | Gravidade | Situação |
| --- | --- | --- |
| Next.js 16.3.5 com falhas conhecidas (inclusive 3 críticas) | Crítica | **Corrigido**: 16.4.6 |
| Prévias da Vercel podiam alterar o banco de produção | Crítica | **Corrigido**: trava em `db.ts`; falta banco próprio para prévias (decisão de infraestrutura) |
| Outras dependências vulneráveis (`@vercel/functions`, `sharp`, `zod`…) | Alta | **Corrigido** (`npm audit` zerado) |
| Testes fora do repositório, sem verificação automática | Alta | **Corrigido**: `tests/` + CI |
| Sem execução agendada no servidor (automações, filas) | Alta | Em parte: `/api/cron/automations` e `/api/cron/scheduled-messages` prontos, só aceitam `Bearer <CRON_SECRET>` e ficam desligados sem a variável; falta aprovar o agendamento na Vercel e criar `CRON_SECRET`. Mensagens agendadas também saem pela consulta do sino de quem estiver com o CRM aberto |
| Plano Hobby da Vercel é para uso não comercial | Alta | **Resolvido** (30/11/2026): projeto no plano Pro. Com ele dá para ligar o agendamento frequente (falta `CRON_SECRET`) e a Skew Protection |
| 2FA não obrigatório para Administrador/Gestor do CRM | Média | **Corrigido** para Administradores (Fase 2); Gestor fica opcional |
| Código 2FA pode ser reutilizado dentro da mesma janela de 30s | Baixa | **Corrigido** (evolução v1.0): último passo aceito guardado por pessoa (v28) |
| Limite de tentativas por instância, não global | Média | Pendente (exige Redis/Upstash) |
| Recuperação de senha só pelo administrador | Média | Depende do e-mail (Fase 4) |
| Backups dependentes do plano Free do Neon | Média | Pendente: decisão de plano + rotina própria |
| LGPD sem registro formal; sem exportar/anonimizar titular | Média | Em parte (evolução v1.0): exportar e anonimizar o titular no painel do contato (Administrador, auditado); falta validar o registro com o jurídico |
| Apagar contato apaga em cascata seu histórico | Baixa | Só "desfazer importação" apaga, e só contatos não trabalhados |
| Arquivo HTML/SVG enviado por WhatsApp abria no CRM e podia rodar script com a sessão da equipe | Alta | **Corrigido** (varredura 28/11/2026): só foto, áudio e vídeo abrem; o resto é download, com CSP `sandbox` |
| CSV do Financeiro sem proteção contra fórmulas de planilha | Média | **Corrigido** (varredura 28/11/2026): usa o mesmo `toCsvCell` das outras exportações |
| Sem CSP completa nas páginas (só `frame-ancestors`) | Baixa | Pendente: CSP com `nonce` é um projeto à parte, com teste de cada tela |
| HSTS sem `includeSubDomains`/`preload` | Baixa | Pendente: ativar depois de conferir HTTPS em todo subdomínio |
