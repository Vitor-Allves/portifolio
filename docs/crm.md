# CRM da Legado (`/crm`)

Ferramenta interna de prospecção e gestão comercial, só para a equipe (o
mesmo login do Intelligence; logins de clientes não entram). A configuração do
WhatsApp está em [`whatsapp-crm-setup.md`](./whatsapp-crm-setup.md).

## Como está montado

| Parte | Onde |
| --- | --- |
| Tela | `src/app/crm/page.tsx`, componentes em `src/components/crm/` |
| Dados (servidor) | `src/lib/crm.ts` (contatos, mensagens), `crm-deals.ts` (oportunidades), `crm-tasks.ts` (tarefas e atividades), `crm-companies.ts`, `crm-import.ts`, `crm-core.ts` (peças comuns) |
| Tipos e regras puras | `src/lib/crm-types.ts` (etapas, consentimento, telefone, chave de empresa, valores em R$) e `src/lib/crm-catalog.ts` (listas e etiquetas: tipos, valores iniciais, cores) |
| Personalização | `src/lib/crm-options.ts` (listas e etiquetas no banco, validação nas gravações) + tela `CrmSettingsView.tsx`; no cliente, `crm-catalog-context.tsx` entrega rótulos e listas a todas as telas |
| APIs | `src/app/api/crm/**` — todas exigem sessão da equipe e conferem o perfil do CRM (`src/lib/crm-auth.ts`, `crm-access.ts`) |
| Perfis | `src/lib/crm-permissions.ts` (tabela do que cada perfil pode) + `crm-access.ts` (checagem por registro e Equipe) |
| WhatsApp | `src/lib/whatsapp.ts` + webhook público assinado em `src/app/api/whatsapp/webhook/` |
| Banco | Postgres; tabelas `crm_*` criadas/migradas por `ensureSchema` em `src/lib/db.ts` (nunca a partir de uma prévia da Vercel) |
| Testes | `tests/` (ver `tests/README.md`), rodam em todo PR pela verificação automática |
| Segurança e continuidade | [`seguranca.md`](./seguranca.md) |

### Tabelas

- `crm_contacts` — o lead/contato: nome, WhatsApp, e-mail, cargo, empresa
  (`company_id`), segmento/cidade próprios (usados só quando não há empresa),
  origem, indicado por, responsável, consentimento (`consent_status`,
  `consent_source`, `consent_at`), descadastro (`opted_out_at`), arquivamento
  (`archived_at`) e de qual importação veio (`import_id`). A coluna `stage`
  acompanha a oportunidade principal do contato (a aberta mais recente).
  `next_action`/`next_action_at` são da versão antiga: ficam guardadas, mas a
  próxima ação agora é uma tarefa. Desde a v10: temperatura (`temperature`:
  frio, morno, quente), serviço de interesse (`service_interest`, da lista
  Serviços), data prevista de retorno (`return_at`) e decisor
  (`is_decision_maker`). Última interação (mensagem, nota ou tarefa
  concluída, a mais recente) e próxima atividade (a tarefa pendente mais
  próxima) são calculadas na leitura, não gravadas. Desde a v15: quem está
  atendendo a conversa do WhatsApp agora (`attendant_id`, `attendant_since`)
  — diferente do responsável pelo lead (carteira).
- `crm_deals` — oportunidades (os cards do funil): título, valor estimado em
  centavos (`value_cents`), etapa, responsável, previsão de fechamento, motivo e
  detalhe da perda, data em que entrou na etapa e em que fechou. Um contato
  pode ter várias. Desde a v10: serviço (`service`), valor negociado
  (`negotiated_cents`, o que vale um negócio ganho), origem própria
  (`source`, começa com a do contato), temperatura própria (vazia = a do
  contato), motivo e detalhe do ganho (`won_reason`, `won_note`). Desde a
  v21: probabilidade própria (`probability`, vazia = a da etapa) e a
  tabulação do encerramento — grupo (`close_group`: positivo, negativo,
  sem_conversao, futuro), resultado da venda (`won_result`), quem encerrou
  (`closed_by`, `closed_by_name`) e, para oportunidade futura, a data de
  retomar (`return_on`).
- `crm_tasks` — tarefas e atividades: tipo (lista de Personalização), título,
  data/hora (`all_day` = sem horário), responsável, oportunidade, conclusão
  com resultado, cancelamento. Desde a v13: descrição, prioridade
  (`priority`, lista de Personalização), situação (`status`: pendente, em
  andamento, concluída, cancelada; `done_at`/`canceled_at` guardam quando e
  quem), lembrete (`remind_minutes` antes, `remind_at`, `reminder_dismissed_at`)
  e empresa (`company_id`). `contact_id` pode ficar vazio: tarefa só de uma
  empresa, ou atividade interna (sem contato nem empresa).
- `crm_task_events` (v13) — o histórico de cada tarefa: criada, editada
  (quais campos), reagendada, responsável trocado, mudança de situação.
- `crm_automations` (v14, v27) — as dezesseis automações (dez da Fase 3,
  seis da evolução v1.0): situação (ativa, pausada, desativada — todas
  começam desativadas, menos "Transferência solicitada" e "Proposta
  aprovada", que só dão os avisos que o CRM já dava), parâmetros
  ajustáveis (`config`: prazo, responsável, tipo de tarefa, prioridade,
  dias, lembrete...; o padrão fica no código, `crm-automation-defs.ts`) e a
  última verificação diária. `crm_automation_runs` — uma linha por execução
  (feita, ignorada ou falha, com o detalhe); `(automação, dedupe_key)` é
  único, então a mesma automação nunca age duas vezes no mesmo lead,
  oportunidade ou tarefa. `crm_notifications` — os avisos no sino (lead
  atribuído, lead parado, interesse em campanha, contrato perto do fim),
  lidos ou não, por pessoa; `client_id` (v18) faz o aviso abrir o cliente.
- `crm_companies` — empresas; `name_key` é o nome normalizado (sem acento,
  caixa, pontuação e sufixos como LTDA/ME/S.A.) e é único, então "Clínica
  Ribeiro" e "clinica ribeiro ltda" são a mesma empresa. Desde a v10: razão
  social (`legal_name`; `name` é o nome fantasia), CNPJ (`cnpj`, 14
  caracteres sem pontuação, único quando preenchido), UF (`state`),
  endereço, responsável pela conta (`owner_id`) e situação comercial
  (`status`: prospecção, em negociação, cliente ativo, ex-cliente, inativa;
  vazia nas empresas que já existiam). `crm_company_tags` — etiquetas da
  empresa, com quem aplicou.
- `crm_messages` — conversa do WhatsApp; `crm_events` — histórico de cada
  contato (criação, etapa e responsável de cada oportunidade, oportunidades
  criadas/editadas, tarefas criadas/reagendadas/concluídas/canceladas,
  atividades registradas, notas, edições de campo, consentimento, descadastro,
  arquivamento).
- `crm_campaigns` — campanhas: nome, situação (rascunho, enviando, pausada,
  concluída, cancelada), modelo do WhatsApp e seu texto, de onde vem cada
  variável (`params`), filtros do público (`audience`), quem criou e quem
  disparou. `crm_campaign_recipients` — uma linha por contato da campanha
  (chave campanha + contato): na fila, enviada, falhou ou ficou de fora (com
  o motivo), id da mensagem no WhatsApp. `crm_messages.campaign_id` liga a
  mensagem enviada à campanha. Desde a v16, o `audience` também guarda o
  período de cadastro (`createdFrom`/`createdTo`, dias de Brasília) e quem
  foi tirado à mão daquela campanha (`exclude`, até 5.000 contatos).
  `crm_campaign_audiences` — públicos salvos: só os filtros, com nome (o
  mesmo nome, sem diferença de maiúsculas e acentos, substitui os filtros).
- `crm_clients` (v17) — clientes ativos: uma linha por empresa
  (`company_id` único), responsável, situação (onboarding, ativo, pausado,
  encerrado, com data e motivo do encerramento), cliente desde,
  observações e a oportunidade ganha de origem. `crm_contracts` — contratos
  do cliente: serviços (ids da lista Serviços), início, fim (vazio = sem
  prazo), valor em centavos, cobrança (mensal ou valor único), situação
  (vigente, encerrado, cancelado) e a oportunidade de origem (uma
  oportunidade vira no máximo um contrato: índice único em `deal_id`).
  `crm_client_events` — histórico de relacionamento do cliente (criação,
  situação, edições, contratos, anotações, acompanhamentos). Contratos e
  clientes nunca são apagados: encerre ou cancele.
  `crm_client_reports` (v18) — acompanhamento mensal: um por cliente por mês
  (`month` = primeiro dia do mês, único com o cliente), serviços realizados,
  atividades executadas, resultados, pontos de atenção, próximas ações,
  responsável pelo acompanhamento, quem atualizou e quando.
- `crm_goals` (v19) — metas do mês: uma por mês (`month` = primeiro dia),
  pessoa (`user_id`; vazio = a equipe) e indicador (`metric`: leads,
  reuniões, propostas, ganhos ou valor vendido), com o alvo (`target`, uma
  contagem ou centavos) e quem mudou por último. Único em (mês, pessoa,
  indicador). O realizado nunca é gravado: é contado na hora, com as mesmas
  definições do Painel.
- `crm_clients.client_access_id` (v20) — o cliente do Legado Intelligence
  (`client_access`) a que o cliente ativo está ligado; no máximo um cliente
  ativo por cliente do Intelligence (índice único).
  `crm_media_syncs` (v20) — cada leitura da mídia do mês de um cliente
  ativo, nunca sobrescrita: cliente, cliente do Intelligence (id e nome na
  hora), mês de referência e dias cobertos, fonte (`ads` = Meta e Google
  desde dez/2026; as antigas, só Meta, `meta_ads`), contas de anúncio lidas
  e as que falharam, totais (investimento, impressões, alcance, cliques,
  conversas, CTR, CPC, CPM, custo por conversa e, desde dez/2026, os
  resultados por objetivo em `objectives`), campanhas (id, nome, objetivo,
  status e números), quem leu ("Automático" quando foi sozinho) e quando.
- `crm_client_month_results` (v32) — o resultado do cliente no mês,
  digitado pela equipe: vendas, faturamento (centavos) e observação, quem
  mudou por último e quando. Um por cliente e mês (chave), editado no lugar;
  cada mudança vai para o histórico do cliente e para a auditoria.
- `crm_options` — as listas editáveis (Personalização): origens, segmentos,
  serviços, motivos de perda e de ganho, tipos de tarefa, departamentos e
  prioridades. Tipos de tarefa e prioridades têm cor (`color`, v13), usada na
  agenda e nos selos. Chave `(kind, id)`;
  o código (`id`) nunca muda depois de usado; arquivar (`archived_at`) tira
  dos formulários sem mexer nos registros. `locked` marca a opção que o
  sistema usa quando nada se aplica ("Outro", "Tarefa", "Média"), que não se arquiva.
  Segmentos ficam como texto nos registros; renomear um segmento renomeia
  nas empresas e contatos que o usam.
- `crm_tags` (categoria Origem/Ação/Classificação, cor, descrição,
  arquivamento) e `crm_contact_tags` (qual contato tem qual etiqueta, quem
  aplicou e por onde: manual, importação, campanha, automação). Etiqueta não
  se apaga, só se arquiva; quem já tem continua com ela.
- `internal_users` (a mesma conta do Intelligence) guarda, para o CRM: o
  perfil (`crm_role`), as exceções individuais de permissão
  (`crm_permissions`, só o que difere do perfil), cargo (`crm_job_title`) e
  departamento (`crm_department`, da lista Departamentos). Desde a v11.
- `crm_imports` — cada importação de planilha (quem, quando, contagens, se foi
  desfeita). `crm_quick_replies` — respostas rápidas.
- `crm_contacts.alt_phone`, `potential` (alto/médio/baixo) e `need`
  (necessidade identificada); `crm_companies.phone` e `email` (v23).
- `crm_diagnostics` (v23) — o diagnóstico comercial do lead: uma linha por
  versão (`version` 1, 2, 3...; nada é sobrescrito), os campos em `data`
  (JSON), a oportunidade a que se refere (opcional), quem fez e quando.
- `crm_proposals` (v24) — propostas: número (`number`, sequência
  `crm_proposal_number_seq`), oportunidade/lead/empresa, situação (em
  elaboração, enviada, visualizada, em negociação, aprovada, recusada,
  expirada, cancelada), versão atual e versão enviada, totais (mensal, único,
  total, % de desconto), desconto autorizado (quem, quanto, quando), emissão
  e validade, link público (`share_token`) e datas de envio, visualização e
  decisão. O responsável comercial é o da oportunidade.
- `crm_proposal_versions` (v24) — o conteúdo de cada versão (JSON: textos,
  serviços, valores, condições, cliente) e a impressão digital (`content_hash`,
  SHA-256 do conteúdo); motivo e diferenças da versão anterior; `sent_at`
  marca a versão enviada, que nunca mais muda.
- `crm_proposal_events` (v24) — a linha do tempo da proposta: criada,
  alterada, nova versão, enviada (canal), aberta pelo cliente (IP e
  navegador), link criado/renovado/desativado, PDF, situação.
- `crm_proposal_approvals` (v24) — aprovações e recusas: versão, nome,
  e-mail, documento, comentário, impressão digital do conteúdo, se veio do
  cliente pelo link (IP, navegador) ou foi registrada pela equipe (quem).
- `crm_contracts` (v25, colunas novas): `number` (sequência
  `crm_contract_number_seq`), `proposal_id`, `one_time_cents` (parte única de
  um contrato mensal vindo de proposta), `payment_terms`, `due_day`,
  `term_months`, `renewal` (automática, negociada, sem renovação),
  `cancellation_rules`, `sales_owner_id`, `ops_owner_id`, `signed_file_id`
  (um documento do cliente em `crm_files`) e `signed_on`.
- `crm_client_onboarding` (v25) — o checklist de onboarding do cliente (um
  item por etapa: reunião inicial, briefing, documentação, acessos,
  materiais, responsáveis, cronograma, início da execução), com responsável,
  prazo, quem concluiu e quando.
- `crm_client_deliverables` (v25) — entregáveis: o quê, serviço, contrato,
  responsável, prazo, situação (pendente, em andamento, entregue, cancelado)
  e data de entrega.
- `crm_client_satisfaction` (v25) — avaliações de satisfação (0 a 10) com
  comentário, quem registrou e quando.
- `crm_scheduled_messages` (v27) — mensagens de WhatsApp agendadas: texto
  livre ou modelo aprovado (nome, idioma, campos), contato, horário, quem
  agendou, situação (`pendente` → `enviando` → `enviada` ou `falhou`, com o
  motivo; ou `cancelada`, com quem cancelou) e o id da mensagem no WhatsApp.
- Contrato por êxito (v29): `crm_contracts.billing = 'exito'` com
  `success_pct` (percentual de cada fechamento do cliente),
  `success_installments` (1–60) e `success_first_offset` (primeira parcela no
  mês do fechamento = 0, no seguinte = 1); a entrada fica em `one_time_cents`.
  `crm_contract_wins` — cada fechamento do cliente: data, valor, e o
  percentual, o êxito calculado, as parcelas e o primeiro mês **como estavam
  ao registrar** (mudar o contrato depois não reescreve o que já foi ganho).
  Nunca é apagado: retirar marca `removed_at`, quem e o motivo.
- `crm_commission_rules` (v26) — regras de comissão: nome, vendedor (ou
  todos), serviço (ou todos), modalidade (mensalidades, valores únicos ou
  ambos), percentual e quantas mensalidades contam. `crm_contracts.status_changed_at`
  (v26) — quando o contrato deixou de ser vigente (os já cancelados ou
  encerrados receberam a data da última atualização).
- `crm_proposal_templates` e `crm_settings` (v24) — modelos de proposta e o
  desconto máximo sem autorização (`proposal_discount_limit`).
- Base de prospecção (v38): `crm_contacts.prospect_since` (desde quando o
  contato está na base) e `lead_at` (quando virou lead, ao responder). Com
  `prospect_since` e sem `lead_at`, o contato ainda não é lead. A data de lead
  é `COALESCE(lead_at, created_at)`. `crm_imports.prospect_at` — quando os
  contatos da importação foram para a base.
- Teste A/B nas campanhas (v39): em `crm_campaigns`:
  - `ab_percent` (fatia de cada modelo; NULL = campanha comum) e `ab_wait_minutes`;
  - o modelo B: `ab_template_name`, `ab_template_language`, `ab_template_body`,
    `ab_params` e `ab_header_image`;
  - o resultado: `ab_winner` (`a`/`b`), `ab_decided_at` e `ab_decision` (os
    números da hora da decisão e o texto).
  - `crm_campaign_recipients.variant` diz que modelo a pessoa recebe: `a`, `b`
    ou `resto` (o vencedor). A situação `aguardando` é de quem espera o
    vencedor.
- `crm_files` (v23) — documentos e anexos: o arquivo (`content`, até 4 MB,
  conferido no banco), nome, tipo, tamanho, `sha256`, quem enviou e quando;
  pertence a exatamente um lead, empresa ou cliente ativo (e, no lead,
  opcionalmente a uma oportunidade). Arquivar marca `archived_at` e quem
  arquivou; nada é apagado.

### Regras que o sistema garante

- **Perfis do CRM** (coluna `internal_users.crm_role`, separada do perfil do
  Intelligence): Administrador, Gestor, Comercial, Marketing, Atendente ou
  Sem acesso. O servidor confere o perfil em toda rota; a tela só esconde o
  que não pode.
- **Base de prospecção (v38): só é lead quem respondeu.** Um contato com
  `prospect_since` e sem `lead_at` fica fora de toda contagem de leads
  (Painel, relatórios, metas) e da lista de Contatos, mas continua no público
  das campanhas. Ele vira lead quando chega uma resposta no WhatsApp (que não
  seja "SAIR" ou "Não quero") ou quando alguém abre uma oportunidade para ele.
  Leads contam pela data em que viraram lead (`COALESCE(lead_at, created_at)`).
- **Central e Atendimento (dez/2026).**
  - **Central:** Painel, funil, contatos, conversas, campanhas, clientes,
    relatórios. Lá as conversas só são acompanhadas.
  - **Atendimento:** onde se responde. Tem "Meus" (o que a pessoa atende ou é
    responsável) e a "Fila" (quem escreveu, sem responsável e sem ninguém
    atendendo).
  - **Permissão "Entrar na Central"** (`useCentral`):
    - todos os perfis têm, menos o Atendente;
    - o Administrador sempre tem;
    - vira exceção nos dois sentidos.
  - **Sem a Central, o servidor recusa (403) toda rota que não for do
    Atendimento.** A lista fica em `isAtendimentoRoute`, em
    `crm-permissions.ts`, e é conferida em `crmActorFromRequest`, antes de
    qualquer outra checagem.
  - **Atendente:**
    - pode: conversar, assumir da fila, etiquetar, escrever notas e tarefas,
      editar os dados do contato e encerrar com tabulação (inclusive fechando
      a oportunidade aberta pelo "Encerrar atendimento");
    - não pode: arquivar, importar, exportar, campanhas, clientes, IA ou
      relatórios;
    - vê só os próprios leads e os sem responsável.

  | | Administrador | Gestor | Comercial | Marketing |
  |---|---|---|---|---|
  | O que vê | tudo | tudo | tudo (desde a evolução v1.0), menos as conversas de WhatsApp de leads de outros | tudo |
  | Interagir em leads de outras pessoas | sim | sim | não: pede a transferência | sim (dentro do que o perfil faz) |
  | Funil, oportunidades e tarefas | edita | edita | edita os seus | só vê |
  | WhatsApp e respostas rápidas | envia | envia | envia (nos seus) | só vê |
  | Aprovar transferências | sim | sim | não | não |
  | Produtividade, metas e relatórios por pessoa | todos | todos | só os seus (e os números gerais da equipe) | todos |
  | Trocar responsável | qualquer um | qualquer um | só assumir sem dono / soltar o seu | não |
  | Contatos, empresas, notas, consentimento, arquivar | sim | sim | nos seus | sim |
  | Importar / desfazer importação | sim | sim | não | sim |
  | Exportar CSV | sim | sim | não | sim |
  | Campanhas: montar rascunho e ver resultados | sim | sim | não | sim |
  | Campanhas: disparar, pausar, cancelar | sim | sim | não | não |
  | Etiquetas nos contatos | sim | sim | nos seus | sim |
  | Empresas: dados, CNPJ, situação, etiquetas | sim | sim | sim | sim |
  | Empresas: responsável pela conta | qualquer um | qualquer um | só assumir sem dono / soltar a sua | não |
  | Automações: ligar, ajustar, rodar, histórico | sim | não | não | não |
  | Personalização (listas e etiquetas) | sim | não | não | não |
  | Arquivar e restaurar contatos | sim | sim | nos seus | sim |
  | Usuários e permissões (perfis, exceções, cargos, logins só CRM) | sim | não | não | não |
  | Trocar responsável em lote (Contatos) | sim | sim | não | não |
  | Transferir a carteira de uma pessoa, encerrar sessões, Auditoria | sim | não | não | não |

  Lead de outra pessoa, para o Comercial, abre em modo consulta (dados,
  oportunidades, histórico; sem a conversa); qualquer alteração responde 403
  e o painel oferece "Pedir transferência para mim".
  O Administrador geral do Intelligence é sempre Administrador do CRM; ninguém
  muda o próprio perfil. Quem nunca teve perfil definido segue o do
  Intelligence (administrador geral/administrador → Administrador, gestor →
  Gestor, analista → Comercial). Toda troca de perfil vai para a auditoria
  (`crm.role_change`, com de → para).

  **Permissões por módulo e ação (Fase 2):** a tabela acima é o padrão de
  cada perfil. O Administrador pode abrir exceções para uma pessoa (liberar
  ou tirar uma permissão), em Usuários e permissões. Valem no servidor, na
  próxima ação da pessoa, e vão para a auditoria (`crm.permission_change`,
  com antes → depois). "Usuários e permissões" nunca vira exceção: só o
  perfil Administrador dá esse poder. Ninguém muda as próprias permissões; o
  Administrador geral tem todas. Dependências: disparar campanhas exige ver
  campanhas; arquivar e importar exigem editar contatos; editar clientes e
  ver valores de contrato exigem ver os clientes ativos.

  **Exportar relatórios (Fase 6):** Administrador, Gestor e Marketing (o
  Comercial vê o próprio Painel, sem exportar). Vale para o Painel, as listas
  dos indicadores, as metas e a produtividade.

  **Definir metas (Fase 6):** Administrador e Gestor. Quem vê todos os leads
  vê as metas e a produtividade de todos; o Comercial vê só a própria linha.

  **Clientes ativos (Fase 5):** ver — Administrador, Gestor, Marketing e
  Comercial (este só os clientes de que é responsável e os sem
  responsável); criar e editar — Administrador, Gestor e Comercial (nos
  seus); ver valores dos contratos — todos menos Marketing. Sem essa
  permissão o servidor não manda os valores (nem na lista, nem no
  histórico).

  **Legado Intelligence (Fase 7):** ligar um cliente ativo ao cliente do
  Intelligence — Administrador e Gestor ("Ligar clientes ativos ao Legado
  Intelligence"). Sincronizar os indicadores de mídia — quem edita o
  cliente. Em tudo isso vale também o acesso da pessoa no Intelligence: só
  liga, sincroniza ou vê os números quem lá vê todas as contas de anúncio do
  cliente. Investimento e custos seguem "ver valores".

  **Espelhamento automático** (dez/2026): todo cliente do Intelligence
  (não revogado) aparece sozinho em Clientes ativos, já ligado — ao abrir
  Clientes ativos ou o Acompanhamento de clientes, no máximo uma vez a cada
  5 minutos para o sistema todo (`crm_settings.intelligence_mirror`), feito
  pelo "Sistema (Legado Intelligence)". Mesmas regras do "Trazer" abaixo
  (empresa com o mesmo nome reaproveitada, cliente que já existia só ganha a
  ligação, empresa arquivada fica de fora); o responsável é o consultor do
  Intelligence quando o nome bate com alguém da equipe, senão fica sem
  responsável. Cliente revogado no Intelligence continua no CRM, marcado
  "Desativado no Intelligence" (os números param de atualizar) — nunca é
  encerrado sozinho. Quem vê os números continua sendo só quem vê aquelas
  contas no Intelligence.

  **Trazer do Intelligence** (Clientes ativos, Administrador e Gestor): os
  clientes do Intelligence que ainda não estão no CRM viram clientes ativos
  já ligados, num clique (com o espelhamento automático, sobra para ele só o
  que o espelhamento não conseguiu trazer). Uma empresa com o mesmo nome é reaproveitada; um
  cliente que já existia só ganha a ligação; cliente revogado no
  Intelligence, fora do acesso da pessoa ou com a empresa arquivada fica de
  fora, com o motivo. A data de início fica em branco (preencha no cadastro)
  e os contratos são registrados depois. Pedir de novo não cria nada
  repetido. Fica no histórico do cliente e na auditoria
  (`crm.intelligence_import` e `crm.client_create` com `via: intelligence`).

  **Assistente de IA (Fase 7):** "Pedir resumos e análises ao assistente de
  IA" — Administrador e Gestor por padrão; outros perfis por exceção. Só
  funciona com a IA configurada no servidor (`ANTHROPIC_API_KEY`).

  **Logins só do CRM:** o Administrador do CRM cria o acesso de quem só usa o
  CRM (perfil "Analista" no Intelligence, sem nenhuma empresa: lá não vê
  nada; ao entrar, vai direto para o CRM). A senha temporária aparece uma vez
  e a pessoa cria a própria no primeiro acesso. Criar, gerar senha nova e
  desativar pedem a senha de quem está administrando e vão para a auditoria
  (`crm.user_create`, `crm.user_password_reset`, `crm.user_deactivate`; a
  senha nunca é gravada no registro). Quem também usa o Intelligence continua
  sendo gerenciado lá, pelo administrador geral. Desativar não apaga nada:
  leads, tarefas e histórico continuam com o nome da pessoa.

  **2FA para Administradores do CRM:** desde a Fase 2, entrar como
  Administrador do CRM pede o código do aplicativo autenticador (como já era
  para o administrador geral); quem ainda não tem cadastra no próximo login.
  Promover alguém sem 2FA a Administrador encerra as sessões dessa pessoa,
  para o cadastro acontecer na hora. Um Administrador com sessão antiga e
  sem 2FA vê um aviso para sair e cadastrar.

  **Carteiras:** quem pode trocar o responsável de qualquer lead (Gestor,
  Administrador) seleciona contatos na lista (ou usa todos os do filtro, até
  5.000) e escolhe o novo responsável; dá para levar junto as oportunidades
  abertas e as tarefas pendentes. Antes de confirmar, a tela mostra quanto
  vai mudar. O Administrador transfere a carteira inteira de uma pessoa
  (contatos, oportunidades abertas em qualquer contato, tarefas pendentes e
  contas de empresa) no painel dela. Cada contato e oportunidade movidos
  ganham uma linha no histórico ("carteira"), e a operação vai para a
  auditoria (`crm.portfolio_assign`, `crm.portfolio_transfer`). Filtro
  "Responsável desativado" acha leads de quem saiu.

  **Auditoria** (Administrador): ações administrativas do CRM (perfis,
  permissões, acessos, sessões, importações, exportações, campanhas,
  Personalização, carteiras), com antes → depois, e mudanças comerciais nos
  registros (etapas, valores, responsáveis, edições, arquivamentos,
  descadastros), por pessoa e período. No painel de cada pessoa: atividade
  (mensagens enviadas, notas, tarefas concluídas, mudanças de etapa, ganhos)
  e as últimas ações. **Encerrar sessões** desconecta a pessoa de todos os
  dispositivos (`crm.session_end`).

- **Sem duplicidade:** telefone (as duas grafias de celular BR, com e sem o 9)
  e e-mail (sem diferenciar maiúsculas) são únicos — no cadastro, na edição e
  na importação. Empresa é única pelo nome normalizado e pelo CNPJ. O CNPJ é
  validado pelos dígitos verificadores, inclusive o CNPJ alfanumérico (a
  partir de julho de 2026). Na importação, um CNPJ já cadastrado liga o
  contato àquela empresa, seja qual for o nome na planilha; nome de empresa
  já cadastrada com outro CNPJ vira erro na linha.
  Ao recusar, o servidor diz qual é o registro, quem é o responsável e a
  situação (409); a tela avisa antes de salvar e abre o cadastro existente.
- **Uma negociação por lead e por empresa:** uma oportunidade nova num lead
  (ou empresa) que já tem oportunidade aberta de outra pessoa só é criada
  com autorização explícita do Gestor ou do Administrador, registrada no
  histórico.
- **Nada se apaga pela tela:** contato sai do funil por *arquivamento*
  (reversível em Contatos → Arquivados). Um lead arquivado que escreve no
  WhatsApp volta sozinho.
- **Histórico:** toda alteração relevante entra no histórico do contato com
  quem fez e quando. Importações, desfazer importação e exportações também vão
  para o registro de auditoria (`audit_log`, visível ao administrador geral).
- **Consentimento e descadastro:** quem escreve primeiro no WhatsApp fica com
  consentimento "sim" (iniciou a conversa). Quem responde só "SAIR" (ou
  "parar", "stop", "cancelar", "descadastrar", "não quero receber"…, como
  mensagem inteira) é descadastrado na hora e recebe uma confirmação; fica no
  histórico como automático. Descadastrados não recebem campanhas.
- **Campanhas só para quem pode receber:** recebe quem aceitou contato, não se
  descadastrou, não está arquivado e tem WhatsApp. Numa campanha marcada como
  **prospecção fria** (só Administrador e Gestor marcam, e o modelo precisa do
  botão "Não quero receber") cai apenas a exigência de consentimento; o resto
  vale igual. A regra é aplicada quando o
  envio começa **e de novo antes de cada mensagem** (quem pediu para sair no
  meio do envio é pulado). Cada contato recebe a mesma campanha no máximo uma
  vez, mesmo com dois envios ao mesmo tempo. Um envio interrompido no meio
  (queda da função) é marcado como "falhou — confira na conversa", nunca
  reenviado às cegas. Se a Meta limitar o número, a campanha pausa sozinha.
  Quem foi tirado à mão não entra na campanha (nem como "ficou de fora").
- **Painel (indicadores):** cada número é definido uma vez (`crm-dashboard.ts`,
  `SETS`) e a lista que abre ao clicar nele usa a mesma definição, então
  número e lista sempre batem. Origem e segmento filtram leads,
  oportunidades e tarefas (a oportunidade usa a própria origem, senão a do
  contato; o segmento é o da empresa, senão o do contato); a etapa filtra só
  o que está aberto agora (funil, abertas, paradas). "Paradas" = abertas, na
  mesma etapa há 7 dias, sem mensagem nem tarefa concluída nesse tempo.
  "Valor vendido" = negociado nas oportunidades ganhas; "receita recorrente
  contratada" = soma mensal dos contratos vigentes dos clientes ativos; o CRM
  não controla faturamento emitido nem valor recebido e diz isso na tela e no
  CSV. Campanhas entram pelo início do envio e não se dividem por pessoa,
  origem ou segmento (só para quem vê campanhas). Exportar (CSV) exige a
  permissão "Exportar relatórios" e vai para a auditoria
  (`crm.report_export`).
- **Metas e produtividade (Gestão):** metas mensais da equipe e de cada
  pessoa em leads cadastrados, reuniões, propostas, negócios ganhos e valor
  vendido. O realizado de uma pessoa é o do Painel filtrado por ela; o da
  equipe é o do Painel sem filtro (inclui o que não tem responsável), então
  as linhas sempre somam o Painel. Em branco ou 0 = sem meta. A tela mostra
  o ritmo esperado (parte do mês já decorrida) e diz se cada meta está no
  ritmo, abaixo, batida ou não batida; dá para copiar as metas do mês
  anterior antes de salvar. Cada alteração vai para a auditoria
  (`crm.goals_change`, com quantas metas mudaram). Produtividade por pessoa
  num período: os números do Painel por responsável, tarefas concluídas e
  atrasadas agora, conversas atendidas no WhatsApp e tempo médio de
  resposta (de quem respondeu; campanhas não contam; horas corridas) e
  última atividade, com a linha da equipe. Contatos arquivados ficam de
  fora, como no Painel. O Painel mostra as metas do mês corrente de quem ele
  está mostrando (equipe, a pessoa escolhida ou o próprio Comercial).
- **Mídia do mês (Legado Intelligence):** o CRM e o Intelligence são
  o mesmo sistema (mesmo banco e login); o cliente do Intelligence é o
  `client_access` com as contas de anúncio da Meta e do Google. No topo da
  aba Cliente (e no Acompanhamento), a mídia do mês aparece já preenchida:
  resultados por objetivo (ex.: "96 conversas iniciadas", com o custo por
  resultado), investimento, alcance, impressões, cliques, CTR, CPC e CPM,
  lidos do mesmo jeito que a Visão geral do Intelligence
  (`getAdsDashboardData` + `objective-groups.ts` + `metrics.ts`; alcance = o
  alcance deduplicado de cada conta, somado). Ninguém precisa apertar botão:
  abrir o cliente lê o mês corrente de novo quando a leitura tem mais de 15
  minutos, e um mês passado só uma vez depois de terminado; abrir Clientes
  ativos lê, depois de responder (`after()`), o mês corrente de até 4
  clientes lidos há mais de 6 horas. "Atualizar agora" (quem edita o
  cliente) continua lá; uma segunda leitura em menos de 1 minuto devolve a
  anterior. Cada leitura é guardada (histórico do mês). O mês corrente vai
  até hoje; mês que não começou é recusado. Conta que falha fica de fora e
  é nomeada (leitura parcial); Google fora do ar deixa a Meta valer; se
  nenhuma conta pode ser lida, nada é gravado e a tela mostra os últimos
  números lidos. A lista de Clientes ativos mostra "Investimento no mês" e
  "Resultado" (o objetivo com mais investimento).
- **Resultado do cliente no mês** (v32): ao lado da mídia, a equipe digita
  as vendas e o faturamento do cliente no mês (quem edita o cliente; o
  faturamento só com "ver valores"). A tela mostra o faturamento ÷
  investimento, o custo por venda (investimento ÷ vendas) e o retorno para a
  Legado quando há contrato por êxito (os fechamentos registrados no mês,
  com o valor vendido e o êxito). Entra no relatório mensal da IA. Só leitura na
  Meta, com a mesma chave do Intelligence; o Intelligence continua sendo a
  fonte oficial e a tela diz isso. Ligar, trocar ou desfazer a ligação fica
  no histórico do cliente e na auditoria (`crm.intelligence_link`); desfazer
  mantém as sincronizações já feitas.
- **Assistente de IA:** três análises — resumo do lead (botão "Resumo" no
  painel do contato), resumo executivo do Painel (com a comparação com o
  período anterior, oportunidades paradas e produtividade) e relatório
  mensal do cliente (aba Acompanhamento). Cada uma mostra três partes
  separadas: **Dados do CRM** (lidos com as mesmas regras das telas: o
  Comercial só o que é seu, Marketing sem valores, mídia só com acesso no
  Intelligence), **Cálculos do sistema** (com a fórmula) e, só quando a
  pessoa pede, a **Leitura da IA**, marcada como gerada por IA. Os dados e
  cálculos funcionam sem IA. A IA (Claude Opus 5.5, da Anthropic, com
  fallback do próprio servidor da Anthropic se o pedido for recusado)
  recebe só os dados e cálculos daquela análise, sem telefones nem e-mails,
  com a instrução de não inventar nem recalcular números e de tratar
  mensagens de leads como dado, nunca como instrução. O texto da IA não é
  salvo. Limite: 30 pedidos por pessoa a cada 24 horas. Cada pedido vai
  para a auditoria (`crm.ai_request`: tipo, resultado e tokens, nunca o
  conteúdo). Recusa ou falha da IA aparecem como aviso e os dados ficam.
  Para ligar: criar `ANTHROPIC_API_KEY` nas variáveis de ambiente da
  Vercel (nunca no código nem no chat); cada pedido tem custo na conta da
  Anthropic.
- **Acompanhamento mensal:** um por cliente por mês, só de mês que já
  começou; precisa de pelo menos um campo. Salvar por cima do que outra
  pessoa salvou enquanto você editava é recusado (409) em vez de apagar o
  trabalho dela. Mês novo começa com os serviços dos contratos vigentes.
  "Acompanhamento de clientes" mostra quem era cliente no mês (já tinha
  começado e não estava encerrado antes dele), os pendentes primeiro.
- **Clientes ativos:** nada vira cliente sozinho — só pelo botão Tornar
  cliente (na oportunidade ganha, na empresa ou em "Prontos para virar
  cliente") ou pela automação 7, se o Administrador ligá-la. Uma empresa tem no máximo um cliente, e uma oportunidade vira
  no máximo um contrato, mesmo com dois cliques ao mesmo tempo. De uma
  oportunidade ganha vêm a empresa, o responsável, a data, o serviço e o
  valor negociado (primeiro contrato); se a empresa já é cliente, vira um
  contrato novo dela. Virar cliente põe a empresa em "Cliente ativo";
  encerrar pede o motivo, encerra os contratos vigentes e põe a empresa em
  "Ex-cliente"; reativar volta para "Cliente ativo". "Vence em" conta dias
  de Brasília até o fim do contrato vigente.
  **Interessado** = respondeu e a automação "Resposta de campanha" registrou
  a resposta, ou respondeu e está "quente"; quem pediu para sair depois de
  receber nunca conta.
- **Etapas do funil (v21):** lista da Personalização (`crm_options`,
  `kind = 'stage'`), com nome, cor, ordem e probabilidade de fechamento
  (`meta.probability`). Padrão: Novo lead 5%, Primeiro contato 10%, Em
  qualificação 20%, Diagnóstico realizado 35%, Proposta em elaboração 45%,
  Proposta enviada 55%, Em negociação 70%, Aguardando aprovação 85%, Venda
  fechada 100%, Venda perdida 0%. Os códigos antigos foram mantidos
  (`novo`, `conversa`, `reuniao`, `proposta`, `ganho`, `perdido`): só o nome
  mudou, nenhum registro foi regravado. Novo lead, Venda fechada e Venda
  perdida são fixas (não arquivam; Novo lead fica sempre primeiro e as duas
  de encerramento, por último); uma etapa só é arquivada sem oportunidades
  nela. Só o Administrador mexe nas etapas; tudo vai para a auditoria.
- **Exigência que cresce com a etapa:** o cadastro inicial continua rápido
  (nada é obrigatório até a proposta). *Proposta em elaboração* pede o
  serviço; *Proposta enviada*, *Em negociação* e *Aguardando aprovação*,
  serviço e valor estimado; *Venda fechada*, serviço, valor negociado e
  motivo. Etapas criadas pelo Administrador não pedem nada a mais. O
  servidor recusa o movimento sem esses dados (a tela pergunta antes de
  mover) e não deixa apagar um campo que a etapa atual exige. Oportunidades
  que já estavam nessas etapas antes da v10 continuam como estão. Movimentos
  automáticos (o lead respondeu → *Primeiro contato*) não passam pela
  exigência. No Painel, negócio ganho vale o valor negociado (ou o estimado).
- **Tabulação obrigatória (v21):** encerrar sempre registra quem encerrou e
  quando. *Venda fechada* pede o resultado (venda realizada ou proposta
  aprovada), o motivo e uma observação. *Venda perdida* pede o tipo de
  encerramento — perda comercial, sem conversão (não chegou a negociar) ou
  oportunidade futura —, o motivo daquele grupo (cada motivo tem o seu
  grupo, na Personalização) e uma observação; a oportunidade futura pede
  também a data para retomar e cria a tarefa "Retomar: …" na agenda do
  responsável. No Painel e nas metas, "perdidos" são as perdas comerciais e
  os sem conversão (a oportunidade futura não conta como perda); conversão =
  ganhos ÷ (ganhos + perdidos).
- **Reabertura com justificativa:** tirar uma oportunidade de Venda fechada
  ou Venda perdida (inclusive trocar uma pela outra) exige a justificativa,
  que fica no histórico junto com o encerramento anterior. Reabrir limpa a
  tabulação da oportunidade.
- **Horários em Brasília:** tarefas são gravadas no fuso de Brasília (-03:00);
  tarefa "dia todo" fica ao meio-dia para não mudar de dia em nenhum fuso.
- **Quem vê cada tarefa:** a tarefa segue o registro a que pertence — o
  responsável do contato; sem contato, o da empresa; atividade interna, o
  responsável da própria tarefa. O Comercial vê as dos seus registros e as
  de registros sem responsável; não cria tarefa em empresa da carteira de
  outra pessoa.
- **Lembretes:** só dentro do CRM (o sino no topo, que confere a cada minuto
  com o CRM aberto); nada vai por WhatsApp ou e-mail. Escolhas: na hora,
  15 min, 1 h ou 1 dia antes; tarefa de dia todo: no dia ou na véspera, às
  8h. Reagendar faz o lembrete valer de novo; concluir ou cancelar tira do
  sino. Dispensar o próprio lembrete não exige poder editar o funil.
- **Atendimento das conversas** (`crm-conversations.ts`): responder uma
  conversa sem atendimento faz a pessoa assumir; responder uma que outra
  pessoa atende é recusado (409, nada é enviado) até a pessoa clicar em
  "Assumir e responder". A tomada é atômica (trava do contato), então duas
  pessoas respondendo ao mesmo tempo uma conversa livre não conseguem as
  duas. Transferir só para quem envia WhatsApp e vê o lead; quem recebe é
  avisado no sino. Encerrar/transferir: quem atende ou quem pode trocar
  responsáveis (Gestor, Administrador). Quem foi desativado não segura
  conversa. Campanhas não assumem atendimento. Tudo fica no histórico do
  contato.
- **Tempo de resposta**: da primeira mensagem do contato depois do nosso
  silêncio até a nossa primeira resposta que não é de campanha, em horas
  corridas (não horário comercial), 7 ou 30 dias; o Comercial vê os números
  dos leads que enxerga. "Aguardando" = a mensagem mais recente é do contato.
  Mensagem recebida na hora é gravada com o horário de chegada (o WhatsApp
  manda o horário só em segundos); reentregas atrasadas mantêm o horário do
  WhatsApp.
- **Automações** (`crm-automations.ts`): nenhuma envia mensagem — criam
  tarefas, lembretes, linhas no histórico ("Automação") e avisos no sino. As
  de evento (1 novo lead, 2 lead atribuído, 4 reunião agendada, 5 proposta
  enviada, 10 resposta de campanha) rodam logo depois que a ação de quem
  disparou é gravada; se a automação falhar, a ação da pessoa continua
  valendo e a falha aparece no histórico de execuções (e pode acontecer de
  novo no próximo evento). As de tempo (3 lead sem movimentação, 6 lead sem
  resposta) rodam na verificação diária: `GET /api/cron/automations`, que só
  aceita o cabeçalho `Authorization: Bearer <CRON_SECRET>` (sem a variável,
  fica desligada), ou no botão "Rodar agora" do Administrador; cada
  verificação trata até 100 registros por automação. Importações de
  planilha não criam tarefa de primeiro contato; troca de responsável em
  lote gera um aviso só por pessoa; uma resposta "SAIR" não conta como
  interesse; mensagem de campanha não conta como "nossa última mensagem"
  na automação 6. Clientes ativos (Fase 5): a 7 (oportunidade ganha) cadastra
  o cliente em Onboarding com a oportunidade como contrato e cria a tarefa de
  onboarding na empresa para o responsável pelo cliente (empresa que já é
  cliente ganha só o contrato novo; contato sem empresa: nada é criado e a
  execução diz por quê); a 8 avisa no sino o responsável pelo cliente
  quando um contrato vigente termina nos próximos X dias (uma vez por data
  de fim); a 9, a partir do dia X do mês, cria a tarefa de atualização para
  cliente em Onboarding ou Ativo sem o acompanhamento do mês (uma por mês).
  As 8 e 9 rodam na verificação diária, como a 3 e a 6. Evolução v1.0: as
  11 (proposta perto do vencimento), 12 (retorno agendado) e 14
  (oportunidade sem responsável) também rodam na verificação diária; a 13
  (diagnóstico salvo), a 15 (transferência pedida) e a 16 (proposta
  aprovada, pelo link ou registrada pela equipe) rodam no evento.
- **Mensagens agendadas** (`crm-scheduled-messages.ts`): são um envio de
  quem agendou, só que mais tarde — no horário as regras de envio são
  conferidas de novo (perfil, responsável, descadastro, janela de 24h para
  texto livre, atendimento de outra pessoa) e, se alguma falhar, a mensagem
  não sai e fica "não enviada" com o motivo. Cada uma é reservada antes de
  sair, então nunca vai duas vezes, e uma interrompida no meio do envio
  nunca é repetida sozinha.
- **Situação da tarefa:** cancelada só volta reativada (pendente); concluir
  pede o resultado (opcional). Tudo entra no histórico da tarefa e, quando
  há contato, no histórico do contato.

## Backups e recuperação

1. **Antes de cada fase ir ao ar**, criar uma cópia do banco no provedor
   (Neon → *Branches* → *Create branch* a partir de `main`, ou um snapshot no
   painel). Se algo der errado, a cópia é o ponto de restauração.
2. **Atualização do banco em etapas:** cada nova versão (v5, v6, v7…) roda só
   se o banco ainda não a tem e grava a versão assim que termina. Assim o
   primeiro acesso depois de publicar faz só os comandos novos (antes refazia
   a cadeia inteira, ~80 comandos, e passava do limite de 10s da Vercel), e
   uma atualização interrompida continua de onde parou.
3. **Migrações só acrescentam:** nenhuma coluna ou tabela existente é
   removida; dados antigos continuam onde estavam (ex.: o texto antigo de
   empresa em `crm_contacts.company` foi mantido).
4. **Exportar CSV** (aba Contatos) gera uma cópia legível da base a qualquer
   momento, respeitando os filtros da tela.
5. **Importação errada:** em Importar planilha → Importações recentes →
   *Desfazer*. Remove só os contatos que aquela importação criou **e que
   ninguém mexeu depois** (sem mensagem, sem mudança de etapa/campo, sem
   tarefa), junto com as oportunidades criadas pela importação; os
   trabalhados ficam e são informados.

## Registro de alterações

### Envio mais rápido e funil com a barra lateral sempre à vista

Pedido do Vitor (dez/2026): "tá levando um tempo considerável para enviar a
mensagem depois que eu clico no Enter" e "no funil de vendas não tem a barra
de scroll na horizontal".

- **O que foi medido em produção (16–18/dez):**
  - o envio (`POST …/messages/`) levava ~2,7 s;
  - depois disso, a tela ainda esperava a conversa inteira recarregar
    (`GET /api/crm/contacts/<id>/`, ~2,3 s) para tirar o relógio;
  - até a rota mais simples (`/api/crm/version/`, duas consultas) levava
    ~0,9 s, e o WhatsApp responde em ~0,25 s. Ou seja, o tempo está nas idas
    e voltas ao banco: as funções rodam em `iad1` (EUA) e cada consulta
    custa ~130 ms.
- **Tela:** o relógio vira o tique de enviada assim que o WhatsApp aceita a
  mensagem. A conversa recarrega por trás, e a próxima mensagem da fila não
  espera essa recarga.
- **Servidor (menos idas ao banco):**
  - **Todo pedido do CRM:** o login e o perfil do CRM vêm na mesma consulta
    (`sessionScopeWithCrmFromRequest` + `crmSessionFromProfile`). Antes eram
    duas.
  - **Envio:** quem pode enviar e o que o envio precisa (dono, telefone,
    janela de 24h, quem atende) saem de uma consulta só
    (`requireContactForSending`).
  - **Abrir/recarregar a conversa:** o cartão, as mensagens, o histórico, as
    oportunidades, as tarefas, as etiquetas, a transferência pendente e o
    "lida" vão ao banco ao mesmo tempo. Antes eram 8 etapas em sequência;
    agora são 3.
- **Servidor em São Paulo (aprovado pelo Vitor):** a ficha do banco na Vercel
  confirma que o banco (Neon) fica em `gru1`. As funções passam de `iad1` para
  `gru1` (`"regions": ["gru1"]` no `vercel.json`), e cada consulta deixa de
  atravessar o continente.
- **Funil (computador, tela de 1024 px ou mais):**
  - O quadro passa a caber na altura da janela, e cada coluna rola por dentro.
    Antes a barra horizontal ficava debaixo da coluna mais comprida, fora da
    tela.
  - A barra ganhou estilo próprio (`.crm-scrollbar`), que também aparece no
    Mac, onde o sistema esconde a barra até você rolar.
  - No celular, a página continua rolando como antes.
- **Testes:**
  - `conversations-e2e`: o tique aparece com a recarga ainda segurada.
  - `funnel-e2e`: o quadro cabe na janela, rola de lado até a última coluna
    e não tem altura fixa no celular.

### Atendimento → Equipe: acompanhar os atendimentos dos outros

Pedido do Vitor (dez/2026): "como admin geral eu quero ter visão de todos os
atendimentos que estão sendo realizados pelos outros usuários".

- **Onde:** nova aba **Equipe** no Atendimento, ao lado de Meus e Fila. Aparece
  para quem pode ver as conversas de todo mundo: Administrador e Gestor por
  padrão. A permissão é ajustável em Usuários e permissões.
- **O que mostra:**
  - as conversas que outra pessoa está atendendo, ou que são da carteira de
    alguém e ninguém está atendendo;
  - no topo, um botão por pessoa com o total de conversas e quantas esperam
    resposta (no título, há quanto tempo espera a mais antiga). Clicar filtra
    a lista por aquela pessoa.
- **Abrir uma conversa da Equipe só acompanha:** ela continua não lida para
  quem atende (o mesmo `?peek=1` da Central).
- **Responder:** entra na conversa. Enviar uma mensagem assume o atendimento,
  como em qualquer conversa que outra pessoa atende.
- **Servidor:** `GET /api/crm/conversations/?scope=team[&person=<id>]` (e
  `&counts=1` traz `team`, os números por pessoa). Quem vê só as próprias
  conversas recebe 403.
- **Testes:** `atendimento-api` e `atendimento-e2e`.

### Resposta de campanha chega sem responsável; o responsável é quem puxa

Pedido do Vitor (dez/2026): "toda a ação que teve resposta chega sem
responsável, o responsável é quem puxa o cliente". Vale daqui para frente; as
respostas que já tinham chegado ficam como estão (decisão dele).

- **Importar como base de prospecção:** os contatos ficam sem responsável. O
  campo some do diálogo, e o servidor ignora um responsável enviado.
- **Quando o contato da base responde e vira lead:** fica sem responsável, a
  oportunidade em Novo lead também, e a conversa cai na **Fila**. Se a base
  era de antes da regra (com responsável), o histórico registra a saída.
- **Assumir, ou responder uma conversa livre:** quem puxa vira responsável
  pelo lead, pelas oportunidades abertas sem responsável e pelas tarefas
  abertas sem dono (a "Primeiro contato" da automação 1). Lead que já tem
  responsável continua com ele.
- **Transferir uma conversa de um lead que é seu e que você está atendendo:**
  o lead vai junto (contato, oportunidades abertas e tarefas abertas), para
  quem triou poder passar ao vendedor. Lead da carteira de outra pessoa
  continua exigindo trocar o responsável antes, como já era.
- **Testes:** `prospects-api`, `atendimento-api`, `conversations-e2e` e
  `auto-reply-api` (respostas de campanha na Fila).

### Respostas automáticas e quem só pediu para sair (schema v41)

Pedido do Vitor (dez/2026), depois da campanha de prospecção, com 350 envios e
99 "respostas": "é muita resposta automática… lotou a tela de atendimento". E
depois: "fazer isso já com as mensagens de hoje, para dar um número real de
respostas".

- **O que é resposta automática** (`src/lib/crm-auto-reply.ts`):
  - só vale para a resposta a um modelo nosso (campanha, ou modelo enviado da
    conversa), e só até a pessoa responder de verdade;
  - chega até 20 s depois de uma **campanha** (só campanha: um modelo
    mandado da conversa pode ser respondido rápido por quem o esperava). O
    tempo conta a partir da entrega no celular, quando o WhatsApp avisa
    (`delivered_at`; o aparelho podia estar desligado);
  - ou tem texto de saudação, ausência ou robô: "agradece seu contato", "em
    breve retornaremos", "horário de atendimento", "mensagem automática",
    "seja bem-vindo", menu "1 - … 2 - …", "digite 1";
  - ou chega até 10 s depois de outra automática (o robô manda várias de uma
    vez).
- **O que nunca é automático:**
  - um botão tocado ("Quero receber", "Não quero");
  - "SAIR";
  - quem escreveu primeiro;
  - uma conversa já em andamento (a última mensagem da equipe foi texto);
  - o que vem depois de a pessoa ter respondido.
- **O que acontece com ela:** fica na conversa, marcada com "🤖 Resposta
  automática do WhatsApp dele", e não conta para mais nada:
  - não fica como não lida;
  - não abre a janela de 24h no CRM;
  - não entra em Meus, na Fila, nem no aviso de mensagem nova;
  - não vira lead e não cria oportunidade;
  - não conta como resposta da campanha nem no vencedor do teste A/B (a
    campanha mostra "fora N respostas automáticas", e cada envio mostra
    "Resposta automática");
  - não aciona as automações 10 (Resposta de campanha) e 18 (aviso no
    WhatsApp);
  - não entra no tempo de resposta.
- **"É de uma pessoa":** botão na própria mensagem, para quem atende o
  WhatsApp. A mensagem passa a contar como resposta da pessoa: entra no
  Atendimento, vira lead, conta na campanha. Fica no histórico.
- **Quem só pediu para sair:** o CRM já respondeu, então não fica como não
  lido e sai de Meus, da Fila e da Central. A busca ainda acha. Se a pessoa
  escrever de novo, ou se alguém estiver atendendo, volta.
- **Banco v41:** colunas `crm_messages.auto_reply` e `delivered_at`, mais uma
  limpeza única das mensagens dos últimos 3 dias
  (`src/lib/crm-auto-reply-cleanup.ts`):
  - marca as automáticas pela mesma regra;
  - refaz não lidas, janela de 24h e última mensagem;
  - o contato da base de prospecção que só teve resposta automática volta
    para a base: deixa de ser lead, sai a oportunidade intocada em Novo lead e
    a tarefa e o registro da automação 1 (voltam quando a pessoa responder de
    verdade);
  - desfaz a automação 10 onde só o celular respondeu;
  - quem a equipe já trabalhou (nota, mensagem, tarefa, mudança de etapa)
    fica como está;
  - rodar de novo não muda nada.
- **A imagem do topo na conversa:** a mensagem da campanha enviada com a
  imagem de cada contato passa a mostrar essa imagem na conversa (antes
  ficava só o texto, e não dava para ver que ela tinha ido). As de hoje
  também, pela limpeza do v41.
- **Testes:** `auto-reply-api` e `schema` (v40 → v41).

### Automação 18: aviso no WhatsApp quando um contato responde (schema v40)

Pedido do Vitor (dez/2026): "quando um cliente responder eu seja avisado no
meu WhatsApp profissional".

- **Quando avisa:**
  - na primeira mensagem de cada resposta: o contato escreve depois da última
    mensagem da equipe, ou pela primeira vez (contato novo também);
  - mensagens seguidas do mesmo contato não repetem o aviso;
  - "SAIR" e "Não quero" não avisam.
- **Para onde vai:** o WhatsApp de avisos da automação 17 (Lead novo de
  cliente), com a mesma regra da janela de 24h. Com a janela fechada, vai
  antes o modelo de abertura; os avisos ficam na fila e seguem quando o Vitor
  responde. Funciona mesmo com a automação 17 pausada; sem número salvo nela,
  o histórico da automação 18 diz o porquê.
- **O que diz:** uma linha, *"💬 Nome respondeu: “começo da mensagem” ·
  telefone"*, cortada em 140 caracteres.
- **Banco v40:** a linha da regra, ligada (pedido dele). Quem a desligar
  mantém a escolha.
- **Testes:** `reply-notice-api` e `schema` (v39 → v40). As contagens de
  `automations-api` e `automations-ev-api` passaram para 18.

### Teste A/B nas campanhas (schema v39)

Pedido do Vitor (dez/2026): "10% da base em cada teste e, após uma hora, o que
tiver melhor interação disparamos para toda a base restante".

- **Na campanha** (etapa Mensagem), a caixa **Teste A/B** pede:
  - o **modelo B**, com os campos e a imagem do topo dele;
  - a **% do público para cada modelo** (padrão 10%, de 1% a 45%);
  - a **espera depois do teste** (padrão 60 min, de 15 min a 24 h).
  - O modelo da campanha é o A.
  - Agendar e "Enviar agora" funcionam como numa campanha comum.
- **Ao começar**, o servidor:
  - confere os dois modelos (aprovados; na prospecção fria, os dois com botão
    de saída; B diferente do A);
  - congela o público e sorteia a mesma quantidade para A e para B;
  - deixa o resto **aguardando**.
- **Envio do teste:** os dois modelos saem juntos, cada pessoa com o seu.
  Quem não tem imagem enviada só fica de fora se o modelo dela pedir imagem.
- **O vencedor**, depois da espera (contada do último envio do teste), sai do
  agendador do servidor (`/api/cron/campaigns`, a cada minuto), sem
  precisar do CRM aberto:
  - ganha o modelo com **mais respostas que seguiram a conversa**, em
    proporção às enviadas (os grupos têm o mesmo tamanho, então na prática é
    o maior número);
  - quem pediu para sair ("SAIR", "Não quero") não conta como resposta;
  - **empate:** ganha o que teve menos pedidos para sair; persistindo, o A;
  - os que aguardavam passam a receber o vencedor na hora;
  - quem começou a campanha recebe um aviso no sino com o motivo, e a decisão
    fica na auditoria (`crm.campaign_ab_winner`);
  - se nenhum dos dois modelos chegou a ser enviado, a campanha é pausada com
    o motivo, em vez de mandar para o resto.
- **Na tela da campanha:**
  - o quadro "Teste A/B" mostra A × B lado a lado (enviadas, lidas,
    responderam e seguiram a conversa, pediram para sair), quando o vencedor
    será escolhido, quem venceu e por quê, e como foi o resto da base;
  - a lista de envios ganha a coluna Modelo.
  - Pausar adia a decisão; cancelar tira também quem aguardava.
- **Testes:**
  - `campaign-ab-api`: a regra, o rascunho, o sorteio, o envio por modelo, a
    espera, a decisão, o envio do resto e o cancelamento;
  - `campaign-ab-e2e`: tela, vencedor e celular;
  - `schema`: v38 → v39.

### Base de prospecção e menos dados baixados pelo CRM (schema v38)

Pedido do Vitor (dez/2026). Uma planilha de 2.000 contatos importada para uma
campanha aparecia no Painel como 2.000 leads novos. Contato importado para
prospecção não é lead: só vira lead quando responde.

- **Quem está na base** (importado para campanha e sem resposta):
  - fica fora do Painel (leads novos, conversão, por origem, por pessoa, a
    lista atrás do número), do relatório Origens, de Metas e produtividade e do
    Funil (não tem oportunidade);
  - não aparece na lista de Contatos: fica no filtro **Base de prospecção**, e
    o contato mostra a etiqueta "Base de prospecção";
  - continua no público das **Campanhas**;
  - não aparece em Conversas só por ter recebido a campanha (já era assim).
- **Quando responde no WhatsApp**, vira lead nesse dia:
  - `lead_at` recebe a data da resposta;
  - conta como lead novo no Painel nesse dia;
  - ganha uma oportunidade em Novo lead, se não tiver uma aberta;
  - roda a automação "Novo lead" e entra uma linha no histórico.
  - "SAIR" e o botão "Não quero" descadastram o contato, mas não o tornam lead.
    A resposta aparece em Conversas.
- **Oportunidade aberta pela equipe:** abrir uma oportunidade à mão para um
  contato da base também o torna lead (está sendo trabalhado).
- **Importar planilha:** opção **Base de prospecção (só vira lead quando
  responder)**. Ela:
  - não cria oportunidade;
  - não manda o aviso "leads atribuídos";
  - marca a importação como base no histórico.
- **Importações anteriores:** botão **Transformar em base de prospecção** em
  cada importação recente (pede confirmação; quem pode importar pode usar;
  rota `POST /api/crm/import/[id]/prospect/`, com registro na auditoria).
  - Quem já respondeu continua lead, contado no dia da primeira resposta.
  - Quem já foi trabalhado continua como está: oportunidade movida ou que não
    é da importação, tarefa, nota, mensagem digitada pela equipe, ou empresa
    cliente.
  - Os demais vão para a base e perdem a oportunidade em Novo lead que a
    importação abriu, se ninguém mexeu nela.
  - Desfazer a importação continua funcionando.
- **Menos dados baixados** (a cota mensal de transferência do banco estourou
  na madrugada de 17/12):
  - o CRM aberto atualiza a cada 15 s e só com a aba visível; ao voltar para
    a aba, atualiza na hora;
  - o funil inteiro só é baixado no Funil (a cada atualização) e no Painel (no
    máximo uma vez por minuto);
  - a conversa aberta, o sino e o acompanhamento de campanha também param com
    a aba escondida;
  - os avisos de mensagem nova e de lead (pop-up e notificação) continuam
    checando em segundo plano, como antes.
  - Nada mudou nas automações do servidor nem no aviso "Chegou lead — cliente".
- **Testes:**
  - `prospects-api`: importação, resposta, "Não quero", oportunidade à mão,
    botão na importação antiga, Painel, relatório, campanhas, permissões e
    desfazer;
  - `prospects-e2e`: telas, e a aba escondida sem baixar o funil;
  - `schema`: v37 → v38.

### Central e Atendimento, e o perfil Atendente

Pedido do Vitor (dez/2026): separar o CRM em duas telas, e ter pessoas com
acesso só à de conversar. Nenhuma mudança no banco: `crm_role` ganhou o
valor `atendente` (a coluna é texto livre) e as exceções de permissão ganharam
`useCentral`.

- **Central:** tudo o que já existia.
  - Em Conversas, no Funil e em Contatos a conversa é só acompanhada: não tem
    caixa de mensagem.
  - Abrir a conversa ali não zera o "não lida" (`GET
    /api/crm/contacts/[id]/?peek=1`), porque quem atende ainda não leu.
  - O botão **Responder no Atendimento** abre a mesma conversa na outra tela.
- **Atendimento** (menu e chave "Central | Atendimento" no topo):
  - lista à esquerda com **Meus** (quem a pessoa atende ou de quem é
    responsável) e a **Fila** (sem responsável e sem ninguém atendendo);
  - conversa completa no meio, com o painel do contato no ícone;
  - a linha abaixo do cabeçalho tem **Assumir**: a conversa sai da fila e vai
    para Meus;
  - os contadores das abas vêm de `GET /api/crm/conversations/?scope=mine|queue&counts=1`;
  - o menu fica só com ícones, para a conversa ter espaço.
- **Para onde vão os avisos:**
  - os pop-ups de mensagem nova abrem a conversa no Atendimento;
  - quem só tem o Atendimento abre todo contato lá (sino, avisos).
- **Perfil Atendente** (Usuários e permissões):
  - entra direto no Atendimento, sem a Central, sem "+ Novo contato" e sem o
    Resumo (IA);
  - o servidor recusa as rotas da Central com "Seu acesso é só ao
    Atendimento.";
  - as permissões estão em "Regras que o sistema garante".
- **Exceções:**
  - dá para liberar a Central para um Atendente;
  - dá para tirar a Central de um Gestor ou Comercial: ele passa a ver só o
    Atendimento e perde as ferramentas da Central (exportar, campanhas,
    clientes, relatórios...);
  - o Administrador nunca perde a Central.
- **Testes:** `atendimento-api` e `atendimento-e2e`. Também foram ajustados
  `conversations-e2e`, `whatsapp-web-e2e`, `scheduled-messages-e2e`, `ending`,
  `security-e2e` e `payments`.

### Atendimento: painel em abas, fila ordenada, etiquetas automáticas, regras e envio na hora

Pedidos do Vitor (dez/2026). Banco v42 sem mudança de estrutura: só a nova
tabulação e a etiqueta de origem dos contatos que já estavam na base de
prospecção.

- **Painel do contato em abas:** Geral · Etiquetas · Tarefas · Dados ·
  Encerrar · Histórico.
  - No topo, sempre visíveis: nome, telefone, empresa, **Responsável** e
    **Atendendo** (com o horário).
  - Geral tem o atendimento (assumir, transferir, liberar, janela de 24h), as
    informações do contato e a oportunidade no funil.
  - As setas do teclado trocam de aba.
- **Lista do Atendimento:**
  - sem conversa aberta, a lista ocupa a tela toda;
  - **Ordenar:** mais recentes; esperando há mais tempo / há menos tempo; sem
    resposta do contato há mais tempo; nome de A a Z / de Z a A;
  - **Mostrar:** todas; esperando nossa resposta; esperando há mais de 10 min,
    1 hora ou 24 horas; aguardando o contato responder; não lidas;
  - na rota: `&sort=`, `&waiting_min=`, `&awaiting=1` (veja
    `src/app/api/crm/conversations/route.ts`).
- **Etiquetas automáticas** (`AUTO_TAGS` em `crm-catalog.ts`):
  - **Aguardando cliente:** entra quando alguém da equipe envia uma mensagem
    (não campanha) e sai quando o contato escreve. Não vai para o histórico:
    é o estado da conversa.
  - **Origem "Prospecção manual":** todo contato importado para a base de
    prospecção, ou que entra nela pelo botão da importação. A v42 marcou os
    que já estavam na base, com uma linha no histórico de cada um.
  - Etiqueta arquivada em Personalização deixa de ser aplicada.
- **Conversa de outra pessoa:** só muda de mão por transferência.
  - Administrador e Gestor ainda assumem qualquer conversa.
  - Os outros veem "Peça para X transferir" no lugar de Assumir e de
    "Assumir e responder". O servidor recusa com 403.
- **10 minutos sem resposta, volta para a Fila** (`returnWaitingToQueue`):
  - conta da primeira mensagem do contato sem resposta nossa (respostas
    automáticas não contam);
  - quem atendia deixa de atender e recebe um aviso no sino;
  - se o lead veio para essa pessoa por ela ter puxado a conversa (Assumir,
    ou junto com uma transferência), ele também sai dela, com as
    oportunidades e tarefas abertas: volta para a Fila, para qualquer um;
  - um lead que já era dela antes (carteira, atribuído à mão) continua dela:
    fica em Meus, sem ninguém atendendo;
  - tudo no histórico do contato;
  - roda a cada minuto junto com o envio das mensagens agendadas
    (`/api/cron/scheduled-messages/`) e pela consulta do sino das telas
    abertas, no máximo a cada 20 segundos.
- **Envio na hora:**
  - o Enter mostra a mensagem na conversa no mesmo instante, com um relógio
    ("Enviando"), e limpa a caixa;
  - as mensagens saem em ordem, uma depois da outra;
  - se o WhatsApp recusar, o texto volta para a caixa com o motivo;
  - no servidor, as duas consultas do contato saem juntas, quem já atende não
    passa pela trava de atendimento, e gravar a mensagem é uma ida só ao
    banco (`recordOutbound` devolve o id).
- **Lida:** os tracinhos azuis ficam com cor cheia, maiores e com a palavra
  "Lida".
- **Contadores de não lidas = o que as listas mostram** (`LISTED` em
  `crm.ts`): a bolinha do menu e do topo, a aba "Não lidas" e "Meus · N" não
  contam quem só pediu para sair (escreveu e depois mandou SAIR / "Não quero"),
  que não aparece nas listas. A busca continua achando o contato.
- **"Aguardando resposta agora"** (Conversas) conta as mesmas conversas da aba
  Aguardando, e clicar no número abre essa aba. Antes contava também quem só
  pediu para sair e atendimentos encerrados.
- **"Negócios em aberto"** (Resumo do dia) conta as oportunidades abertas
  **com conversa** (o contato aparece nas listas: `inConversation` no card do
  funil, métrica `openTalking` na lista ao clicar). As do funil sem conversa
  (ex.: "Novo lead" de quem só recebeu campanha) aparecem à parte na nota:
  "+N no funil sem conversa". O Funil de vendas continua mostrando todas.
- **Primeiro contato só com conversa:** SAIR / "Não quero" não move mais a
  oportunidade de "Novo lead" para "Primeiro contato". A v43 devolveu para
  "Novo lead" as que o CRM tinha movido sozinho sem haver conversa (resposta
  automática antes da v41, ou só o pedido para sair), com uma linha no
  histórico (`revertEmptyFirstContacts` em `crm-deals.ts`).
- **Mensagem automática:**
  - nova tabulação "Só mensagem automática", no grupo
    Sem contato;
  - no relatório da campanha, um quadro próprio "Só mensagem automática",
    com a parte das enviadas.
- **Testes:** `atendimento-api` (ordem, filtros, etiqueta, transferência
  obrigatória, volta para a Fila), `prospects-api` (origem),
  `conversations-e2e` (abas, envio na hora), `schema` (v42).

### Atendimento em aba própria, menu ampliável, descadastro e atalhos do Resumo

Pedido do Vitor (dez/2026). Nenhuma mudança no banco.

- **Endereço próprio:** `/crm/atendimento/` abre direto no Atendimento.
  - Ao lado da chave "Central | Atendimento" há um ícone que abre o
    Atendimento em outra aba do navegador.
  - O endereço acompanha a tela: no Atendimento fica `/crm/atendimento/`; ao
    escolher outra tela, volta para `/crm/`.
  - A página está em `src/app/crm/atendimento/page.tsx` e usa a mesma função
    de `src/app/crm/crm-page.tsx` que a página `/crm/`.
- **Menu ampliável:** no Atendimento o menu fica só com ícones. O botão
  "Expandir menu" abre o menu completo por cima da tela; escolher uma tela
  fecha o menu e vai para ela.
- **Descadastrado:**
  - o selo no painel do contato tem **remover** (quem pode editar contatos);
  - quando quem pediu para sair escreve de novo (mais de 1 minuto depois),
    aparece acima da caixa de mensagem o aviso "Pediu para sair e escreveu de
    novo", com o botão **Remover descadastro**.
- **Resumo do dia (página inicial):** os números viram botões e abrem a lista
  por trás deles:
  - Negócios em aberto, Tarefas para hoje (e as atrasadas), Reuniões de hoje e
    Ganhos no mês;
  - o Administrador vê os de todos; os outros, os seus;
  - clicar numa linha abre a conversa, a tarefa ou o cliente.
  - "Reuniões hoje" conta as tarefas do tipo Reunião com prazo hoje. Antes
    contava os negócios na etapa de id `reuniao`, que hoje se chama "Em
    qualificação".
  - Métricas novas em `crm-dashboard.ts`: `due` e `meetingsToday`.
- **Testes:** `dashboard-e2e` e `atendimento-e2e`.

### Conversas: painel lateral do contato

Pedido do Vitor (dez/2026): etiquetas, tabulação, ações e dados do contato
ficavam cada um num canto da tela da conversa. Agora tudo isso fica num
painel lateral, que abre pelo ícone no canto direito do cabeçalho da conversa.
Nenhuma mudança no banco nem nas rotas.

- **A conversa fica limpa:** no cabeçalho ficam o nome, o telefone e a
  empresa. Em telas largas aparecem também os selos (Encerrado, Voltou,
  Descadastrado) e a janela de 24h. Depois vêm o ícone do painel e o ×, que
  fecha a conversa.
  - Uma linha fina logo abaixo avisa quando ninguém atende ou quando outra
    pessoa está atendendo, com o atalho "Assumir ou transferir".
  - As abas Conversa / Tarefas / Detalhes e histórico e a barra de atendimento
    saíram da tela de Conversas.
- **O painel do contato tem tudo, nesta ordem:**
  1. **Identificação:** nome, telefone, e-mail, empresa, temperatura, decisor
     e retorno, mais o botão **Resumo** (IA) e o pedido de transferência de
     lead.
  2. **Atendimento:** quem atende, **Assumir**, **Transferir para…**,
     **Liberar** e a janela de 24h.
  3. **Encerrar atendimento (tabulação):** abre o mesmo "Como terminou?" de
     antes. Quando o atendimento já está encerrado, mostra como terminou, com
     **Reabrir**.
  4. **Etiquetas:** todas as etiquetas, num lugar só, com o grupo Atendimento
     no começo da lista.
  5. **Oportunidade no funil:** etapa, responsável, valor e como fechou.
  6. **Tarefas:** com **+ Tarefa**, que abre o formulário completo.
  7. **Dados do contato** e **Consentimento e situação**.
  8. **Anexos**, **LGPD** (só Administrador) e o anúncio de origem.
  9. **Notas e histórico.**
- **Atalhos:** os botões no topo do painel (Atendimento, Encerrar,
  Etiquetas, Funil, Tarefas, Dados, Histórico) levam direto à seção.
- **Onde o painel abre:**
  - Quando a área da conversa tem 46rem ou mais (tela de 1440 px ou maior), o
    painel abre ao lado da conversa.
  - Em telas menores, abre por cima da conversa; no celular, ocupa a tela
    toda.
- **Como fechar:** pelo × do painel, pelo ícone ou com Esc.
- **Continua aberto na próxima conversa** (no computador), para etiquetar ou
  encerrar várias seguidas.
- **Fora de Conversas nada mudou:** aberto pelo Funil, por Contatos ou por
  Clientes, o painel do contato continua com as abas. Os blocos de dados,
  consentimento, anúncio e notas agora vêm de `CrmContactInfo.tsx`, e os dois
  layouts usam o mesmo código.
- **Erros:** o que é feito no painel lateral mostra o erro no próprio painel.
  O que é feito na conversa (enviar, reagir, arquivo) mostra o erro acima das
  mensagens.

### Campanhas agendadas e enviadas pelo servidor (schema v37)

Pedido do Vitor (dez/2026): "quando eu pedir disparo de ação quero que isso
aconteça, e com agendamento". Antes, o envio só andava com a página da
campanha aberta.

- **Agendar envio** (Administrador e Gestor), na etapa 3: data e hora,
  sugerindo as próximas 8h, até 60 dias à frente. Na hora de agendar, o CRM
  confere tudo o que um disparo confere (modelo aprovado, imagem do topo,
  botão de saída na prospecção fria, os campos, alguém no público) e recusa
  na hora o que não daria certo.
- A campanha continua **rascunho**, com o selo **"Agendada · data"** na lista
  e um quadro na campanha dizendo quando e por quem. Dá para **Mudar
  agendamento** e **Cancelar agendamento**. Se alguém sem permissão de
  disparo (Marketing) mudar a campanha, o agendamento sai, porque quem agendou
  aprovou a versão anterior.
- **No horário**, o agendador do servidor (`GET /api/cron/campaigns/`, a cada
  minuto pela Vercel, com `CRON_SECRET`) começa a campanha **como quem
  agendou**. Nesse momento, confere de novo se a pessoa continua ativa e pode
  disparar, e repete todas as conferências do disparo. O público é o dos
  filtros naquele momento. Fica na auditoria como disparo, marcado como
  agendado.
- **Sem página aberta**: a cada minuto, o servidor envia uns 40 segundos de
  mensagens de **toda campanha em envio**, seja agendada, seja começada em
  "Enviar agora" e com a página fechada. Com a página aberta, ela também
  envia; cada pessoa é reservada antes do envio, então ninguém recebe duas
  vezes. Uma campanha pausada espera; ao clicar em Continuar, o servidor
  retoma.
- **Avisos no sino** de quem disparou: "Campanha começou", "Campanha
  concluída" (enviadas, falhas, quem ficou de fora), "Campanha pausada"
  (limite da Meta) e "Campanha não começou", com o motivo. Nesse último caso o
  agendamento sai e o motivo aparece na campanha. Uma falha passageira (Meta
  fora do ar) é tentada de novo a cada minuto por até 30 minutos.
- **Mensagens agendadas** (as de um contato só) também passam a sair pelo
  agendador do servidor a cada minuto (`/api/cron/scheduled-messages/`), sem
  depender de alguém com o CRM aberto.
- **Banco (v37):** `crm_campaigns` ganha `scheduled_for`, `scheduled_by`,
  `scheduled_by_name`, `schedule_error` e `started_by`. Só acrescenta.
- **Testes:** `campaign-schedule-api` e `campaign-schedule-e2e`.

### Imagens de cada contato: pasta sem numeração, nomes longos e cópias do Windows

A pasta real das 2.000 imagens deixou 22 arquivos sem contato. O que mudou na
ligação arquivo → contato:

- **Nome que começa com número** ("360 Estética Automotiva", "2i
  Esquadrias"): o nome inteiro é tentado antes de tirar um "0001 - " do
  começo. Só conta como numeração um número seguido de separador.
- **Nome maior que 120 caracteres**: o CRM guarda 120. Agora um arquivo com o
  nome completo acha o contato cujo nome cortado é o começo do nome do
  arquivo, desde que esse começo tenha pelo menos 60 letras e números.
- **Cópias do Windows** ("Nome (2).png", "Nome (3).png"): o número da cópia
  diz qual contato com aquele nome recebe a imagem, na ordem da planilha. Isso
  vale mesmo quando só parte dos arquivos é enviada de novo. A ordem da
  planilha vem dos eventos "criado" da importação.
- **Mesmo nome com maiúsculas diferentes** ("EKO ESQUADRIAS" / "Eko
  Esquadrias"): a imagem vai para o contato escrito do mesmo jeito.

### Botão "Não quero" como saída na prospecção fria

O modelo aprovado pela Meta para a prospecção (`prospeccao_15_12_imagem`) tem
os botões **"Quero receber"** e **"Não quero"**. Agora:

- Um modelo com botão de resposta rápida **"Não quero"** (ou "Não tenho
  interesse") vale como botão de saída para a prospecção fria, além de "Não
  quero receber", "Sair" e os demais.
- Tocar no botão **"Não quero"** de um modelo descadastra o contato das
  campanhas, com a mesma confirmação do "SAIR". **Digitar** "não quero" numa
  conversa continua sendo só uma resposta: não descadastra ninguém.
- Também passam a valer como saída, digitados ou tocados: "Parar de receber",
  "Parar promoções" (o botão pronto da Meta) e "Sair da lista".

### Conversas como no WhatsApp Web (schema v36)

Pedido do Vitor (dez/2026): "as funcionalidades do WhatsApp normal, do
WhatsApp Web, ali no CRM". Tudo só com a janela de 24h aberta (regra da Meta
para qualquer mensagem que não seja modelo) e só para quem envia mensagens.

- **Gravar áudio** (🎤, quando a caixa de texto está vazia): grava pelo
  microfone com o tempo correndo; **Enviar áudio** manda na hora, **Parar e
  ouvir** deixa ouvir antes, **Descartar** joga fora. Chega no celular do
  contato como **mensagem de voz** do WhatsApp (com o player de voz e a
  transcrição). O navegador grava em Opus mono (Chrome e Edge em WebM, Firefox
  em Ogg); o servidor passa os mesmos pacotes para Ogg, o formato que o
  WhatsApp exige (`src/lib/audio-ogg.ts`, sem recodificar nem biblioteca
  externa). Até 10 minutos. No Safari antigo, que grava em MP4, chega como
  arquivo de áudio.
- **Foto, vídeo e documento** (📎, colar com Ctrl+V ou arrastar para a
  conversa), até 10 de uma vez, com o texto como legenda do primeiro. Foto
  grande é reduzida antes (JPG de até 2048 px, como o WhatsApp faz); vídeo em
  MP4; documentos PDF, Word, Excel, PowerPoint, TXT e CSV. Até 4 MB cada (o
  que uma requisição ao servidor aguenta). Foto e documento ficam também em
  **Anexos** do contato; o vídeo fica só na conversa. Um arquivo que já está
  em Anexos tem **Enviar no WhatsApp**.
- **Responder** uma mensagem específica (↩ ao passar o mouse; no celular,
  abaixo da mensagem): a citação aparece acima da caixa de texto e vai junto
  (texto, foto, áudio…). Quando o contato responde citando, a citação aparece
  na bolha; clicar nela leva à mensagem citada.
- **Reagir** (☺): a barra de reações do WhatsApp (👍 ❤️ 😂 😮 😢 🙏); clicar de
  novo tira. A reação do contato aparece na mensagem dele — não vira mensagem
  nova, não conta como não lida e não abre a janela de 24h.
- **Emojis** (🙂) entram onde está o cursor.
- **Vistos azuis:** abrir a conversa (com a aba do CRM à vista) marca as
  mensagens do contato como lidas no WhatsApp dele. Enquanto alguém escreve,
  o contato vê "digitando…" (no máximo a cada 20 s). Se a Meta recusar, nada
  aparece de erro na tela.
- **Nas bolhas:** ✓ enviada, ✓✓ entregue, ✓✓ azul lida (e ouvida, no áudio);
  links clicáveis; *negrito*, _itálico_ e ~riscado~ como no WhatsApp; "↪
  Encaminhada"; localização com link do mapa; contato compartilhado com o
  telefone; figurinha como imagem; botão de velocidade no áudio (1×, 1,5×,
  2×); copiar o texto.
- **O que a API do WhatsApp não permite:** apagar ou editar mensagem enviada,
  ligações, status, ver "online" ou "digitando" do contato, enquete. Mensagem
  de visualização única ou enquete do contato aparece como "não entregue para
  o CRM".
- **Banco (v36):** `crm_messages` ganha `file_id`/`file_name` (a cópia em
  Anexos), `reply_to_wa_id` (a mensagem citada), `forwarded`, `reaction_in` e
  `reaction_out`. Só acrescenta colunas.
- **Rotas:** `POST /api/crm/contacts/[id]/messages/file/` (foto, vídeo,
  documento ou `voice`), `.../messages/react/` e `.../messages/read/`
  (vistos e "digitando…"); `.../messages/` aceita `replyTo`. Todas com a
  permissão de enviar WhatsApp, o contato visível e a regra de atendimento.
- **Testes:** `audio-ogg-unit` (gravação real do Chrome → Ogg válido, pacote
  por pacote), `whatsapp-web-api` e `whatsapp-web-e2e` (microfone simulado do
  Chromium).

### Imagem de cada contato nas campanhas (schema v35)

Pedido do Vitor (dez/2026): mandar, junto com o modelo, o estudo que o time já
preparou para cada empresa (uma pasta com 2.000 imagens "0001 - Nome da
Empresa.png").

- **Na campanha**, com um modelo que tem imagem no topo, **Imagem do topo →
  Imagem de cada contato (enviada por você)** (a opção que já vem escolhida;
  o "Estudo exclusivo gerado pelo CRM" continua como alternativa).
- **Escolher a pasta** (ou as imagens): o navegador manda só os nomes dos
  arquivos e o CRM diz a qual contato cada um pertence, pelo nome da empresa
  (sem o número do começo, a extensão, acentos, maiúsculas e símbolos; nome
  cortado acha o único contato que começa com ele; nomes repetidos recebem as
  imagens na ordem dos números). Mostra quantas acharam o contato e lista as
  que sobraram, antes de enviar.
- **Enviar N imagens**: quatro por vez, com a página aberta. Cada imagem vai
  direto para a Meta (JPG ou PNG, até 4 MB, conferida pelo conteúdo), e o CRM
  guarda só o id que a Meta devolve (`crm_contact_images`). A Meta guarda a
  imagem por 30 dias; o CRM deixa de usar no 29º.
- **No disparo**, cada mensagem leva a imagem do seu contato (pelo id da
  Meta). Quem não tem imagem fica de fora como **"Sem imagem enviada"**, na
  prévia, no início e de novo antes de cada mensagem.
- **"Como chega"** mostra a imagem de cada contato de exemplo, buscada na Meta.
- **Permissões:** quem monta campanhas (Administrador, Gestor, Marketing)
  envia as imagens; o disparo continua só com Administrador e Gestor.
- **Testes:** `contact-images-api`, `prospecting-unit` e `prospecting-e2e`.

### Prospecção fria e "Estudo exclusivo" nas campanhas (schema v34)

Pedido do Vitor (dez/2026): disparar para uma base de prospecção (contatos sem
consentimento registrado) e mandar junto uma imagem no padrão dos estudos que o
time fazia à mão.

- **Prospecção fria** (`crm_campaigns.cold_outreach`): opção na etapa 1 da
  campanha. Só Administrador e Gestor marcam ou desmarcam (para os outros
  perfis o valor fica como estava). Ela tira só a condição de consentimento da
  regra de quem recebe (`skipSql(cold)` em `crm-campaigns.ts`): quem pediu para
  sair, os arquivados e quem não tem telefone continuam de fora, no início e
  antes de cada mensagem. O envio só começa se o modelo tiver um botão de
  resposta rápida que descadastra ("Não quero receber"), conferido na Meta no
  início; a auditoria do disparo registra `prospeccaoFria: true`.
- **Modelos com imagem no topo:** a lista de modelos diz o que há no topo
  (`header`: nada, texto, imagem ou algo que o CRM ainda não envia) e se há o
  botão de descadastro (`optOutButton`). Modelo com imagem só sai por
  Campanhas; Conversas, automações e mensagens agendadas mostram só os modelos
  sem imagem. Vídeo, documento ou texto com variável no topo: o início recusa
  com o motivo.
- **"Estudo exclusivo"** (`crm_campaigns.header_image = 'estudo'`): a imagem
  é desenhada para cada contato (`src/lib/crm-prospect-card.tsx`, 1080×1350)
  com o nome curto da empresa, o segmento ("O potencial da sua marcenaria") e
  a cidade; os números (estimativa de 28 a 66 conversas com R$ 1.000, o case de
  R$ 5,08 por conversa e o painel) e a condição de dezembro são iguais para
  todos, com as fontes no rodapé. Nunca diz onde a Legado fica nem como o
  contato foi encontrado.
- **Como a Meta pega a imagem:** cada envio leva o link
  `/api/whatsapp/estudo/<campanha>/<contato>/?t=<chave>`, fora do login (como
  o webhook). A chave é aleatória, criada no início da campanha
  (`image_token`), e só serve para os contatos daquela campanha; qualquer
  outra combinação responde 404. Na tela, "Como chega" mostra a imagem de cada
  contato de exemplo (rota com login, `/api/crm/campaigns/estudo/<contato>/`).
- **Campos do modelo:** duas origens novas para as variáveis, **Nome curto
  da empresa** (o nome do Google Maps cortado no primeiro separador, até 32
  letras, igual ao da imagem) e **Cidade do contato**, cada uma com o texto
  para quando o dado faltar.
- **Conversas mais limpas:** quem só recebeu mensagem de campanha e nunca
  respondeu não aparece na lista de Conversas; aparece quando responde (e
  entra em "Aguardando"). Mensagem mandada por alguém da equipe (modelo pela
  conversa, automação, agendada) continua listando o contato como antes. Quem
  ficou de fora está no relatório da campanha e no cadastro do contato.
- **Banco (v34):** `crm_campaigns` ganha `cold_outreach`, `header_image` e
  `image_token`. Só acrescenta.
- **Testes:** `prospecting-unit`, `prospecting-api` e `prospecting-e2e`.

### Aviso "Chegou lead — cliente" e Intelligence mais fresco (schema v33)

Pedido do Vitor (dez/2026): ser avisado quando chega lead para um cliente,
sem esperar o Intelligence atualizar, e o Intelligence mais rápido para
atualizar os números.

- **Automação 17 — Lead novo de cliente (Meta e Google):** uma consulta
  própria e leve, separada do Intelligence: os contatos de hoje de cada conta
  de anúncio — conversas iniciadas e cadastros (formulário) na Meta, lidos
  sempre direto (sem cache); conversões no Google (a cada 15 minutos, pelo
  limite diário de consultas do Google, que de todo jeito conta uma conversão
  com horas de atraso). Conferido a cada 5 minutos pelo agendador da Vercel
  (`vercel.json` → `/api/cron/client-leads/`, com a barra no fim — sem ela a Vercel recebe um redirecionamento e não roda; plano Pro; precisa da variável
  `CRON_SECRET`), com o CRM aberto ou não — e também enquanto alguém está com
  o CRM aberto (junto com o aviso de mensagem), o que vier primeiro. A
  verificação diária das outras automações **não** foi agendada: ela também
  envia as mensagens agendadas e fica para quando for autorizada. O que subiu vira "Chegou lead —
  Personalize" (ou "Chegaram 3 leads — …"), sem nada da pessoa, no sino, em
  pop-up e na notificação do navegador, com "Abrir cliente" quando a conta é
  de um cliente do Intelligence (senão, vale o nome da conta). Vai para os
  Gestores/Administradores e o responsável pelo cliente (configurável na tela
  Automações), só quem vê aquela conta no Intelligence. Começa ligada (v33);
  a primeira conferência só marca o ponto de partida; a contagem do dia fica
  em `crm_settings` (`client_leads_watch`); cada aviso fica em Execuções.
  **O que conta como lead** (corrigido em dez/2026, depois de um resumo do
  dia bem abaixo do Intelligence): a Meta é lida por campanha (uma chamada
  por conta); vale conversa iniciada e cadastro (formulário) de toda
  campanha e, numa campanha de **leads**, o "Resultado" da própria Meta
  quando ele é maior — contato pelo site, conversão personalizada, ligação
  (que não aparecem como "lead"), como o Intelligence já fazia. A contagem
  guardada tem versão (`v`): quando a forma de contar muda, a primeira
  conferência só marca o novo ponto de partida (sem avisar de novo o que já
  tinha chegado). O resumo mostra do que é feito cada número quando há mais
  de um tipo ("Grupo Facility: 50 (42 conversas, 8 leads)") e avisa quando a
  Meta ou o Google não responderam. Conta da Meta que falha na leitura vai
  para o registro do servidor.
- **No WhatsApp** (autorizado pelo Vitor, dez/2026): na automação 17, "WhatsApp
  que também recebe os avisos" (o número profissional dele) e "Modelo para
  reabrir a conversa" (um modelo aprovado da lista). Com a janela de 24h
  aberta, o aviso sai como mensagem comum; fechada, sai uma vez o modelo
  ("podemos continuar nossa conversa por aqui?") e os avisos ficam na fila
  (`crm_settings.lead_whatsapp`); quando a pessoa responde, a janela abre e a
  fila sai na hora. Sem resposta, o modelo só volta depois de 12 horas. Esse
  número é um canal de avisos: as respostas dele não viram contato nem lead.
  **Modelo que leva o aviso** (dez/2026, depois de um fim de semana sem
  nada: o modelo para reabrir a conversa não chegava e os avisos ficaram na
  fila até o Vitor escrever): com a conversa fechada, cada aviso e o resumo
  vão *dentro* de um modelo aprovado com um `{{1}}` (Utilidade, ex.: "Aviso
  do CRM Legado: {{1}}"), numa linha só (" · " no lugar das quebras, que a
  Meta não aceita na variável), e chegam sem resposta. Sem ele, continua o
  caminho antigo (modelo para reabrir + fila). O cartão da automação mostra
  até quando a conversa está aberta, quantos avisos esperam e a última
  mensagem com o que a Meta disse dela (entregue, lida, não entregue e o
  motivo — `crm_settings.lead_whatsapp.last`, atualizado pelos status do
  webhook); toda mensagem não entregue vai para o registro do servidor
  ("[whatsapp/webhook] mensagem não entregue", com o código e o motivo).
  Envio recusado na hora pela Meta (ex.: modelo ainda não aprovado): os
  avisos ficam na fila para a próxima chance e o motivo aparece no cartão.
  A janela também conta uma conversa que esse número já tem aberta na caixa
  do CRM (`crm_contacts.last_inbound_at`, com ou sem o 9). **Enviar teste
  agora** (no cartão da automação, para quem gerencia as automações, com
  auditoria `crm.automation_whatsapp_test`) manda na hora "Teste do CRM: os
  avisos de lead dos clientes chegam aqui." pelo mesmo caminho dos avisos.
  **Enviar resumo de hoje agora** (mesmo lugar e permissão, auditoria
  `crm.automation_lead_summary_now`): os leads de hoje até a hora, por
  cliente ("Resumo de leads de hoje até 19h45: 70 leads"), no WhatsApp da
  regra; não conta como o resumo das 6h, que continua saindo.
  **Enviar resumo de ontem** (mesmo lugar, `{ day: "ontem" }` na mesma
  rota): o dia anterior inteiro, lido de novo na hora ("Fechamento de leads
  de 07/12: …") — o fechamento com as conversões que o Google registra com
  atraso.
- **Resumo do dia** (6h de Brasília do dia seguinte, agendador da Vercel →
  `/api/cron/lead-summary/`): os leads do dia anterior inteiro por cliente,
  Meta e Google juntos ("Grupo Facility: 50 · Stephanie: 10 · …"), no sino
  dos Gestores e no mesmo WhatsApp (mesma regra da janela). Uma vez por dia;
  dá para desligar em "Resumo do dia". Saía às 23h55 do próprio dia até o
  Vitor pedir às 6h do dia seguinte (dez/2026): o dia já fechou em todas as
  contas e o Google já contou as conversões que chegam com atraso.
- **O dia é sempre o de Brasília** (pedido do Vitor, dez/2026: "todo dia o
  resumo veio errado"): o aviso, o resumo e o fechamento pedem à Meta e ao
  Google a data de Brasília por escrito (`time_range` / `segments.date =
  'AAAA-MM-DD'`), nunca o "hoje" deles — que é o calendário de cada conta
  de anúncio: uma conta em outro fuso (a do Grupo Facility está no de
  Noronha, 1 hora à frente) já tinha virado o dia às
  23h55 e o resumo saía só com as primeiras horas do dia seguinte. O log
  da Vercel mostra o fuso de cada conta que não está em Brasília
  (`[meta-ads] ad account time zones`, `[google-ads] account time zones`)
  e o texto de cada resumo enviado (`[automations] lead summary`). Numa
  conta em outro fuso, a Meta ainda conta o dia no fuso dela (a data é a
  de Brasília; o corte de horário, o da conta).
- **Intelligence mais fresco:** a Meta relê um período que inclui hoje a cada
  5 minutos (era 15) e um período que já terminou a cada hora. A tela se
  atualiza sozinha (logo depois de abrir e a cada 5 minutos, sem travar os
  filtros), mostra "Números atualizados às HH:MM" e tem "Atualizar". O Google
  continua com 15 minutos (limite diário de consultas).
- Testes: nova suíte `client-leads`; `google-ads-api` (Atualizar),
  automações (17 regras) e `schema` (v33) atualizados.

### Intelligence no CRM: espelhamento, mídia já preenchida e resultado do mês (schema v32)

Pedido do Vitor (dez/2026): os clientes do Intelligence espelhados no CRM, as
informações da Meta já populadas, e a equipe só preenche o resultado do mês.

- **Espelhamento automático:** todo cliente do Intelligence aparece em
  Clientes ativos, ligado, sem duplicar (empresa com o mesmo nome
  reaproveitada; cliente que já existia só ganha a ligação); responsável =
  o consultor do Intelligence quando o nome bate com alguém da equipe.
  Revogado no Intelligence continua aqui, marcado "Desativado no
  Intelligence". Ver Permissões.
- **Mídia do mês já preenchida, Meta e Google:** no topo da aba Cliente, com
  escolha do mês: resultados por objetivo, investimento, alcance, cliques —
  os mesmos números da Visão geral do Intelligence, lidos sozinhos (no
  máximo a cada 15 minutos) e guardados mês a mês; "Sincronizar" virou
  "Atualizar agora". Lista com "Investimento no mês" e "Resultado".
- **Resultado do cliente no mês:** vendas e faturamento digitados pela
  equipe; faturamento ÷ investimento, custo por venda e o retorno para a
  Legado do contrato por êxito. Nova tabela `crm_client_month_results`;
  histórico (`month_result`) e auditoria (`crm.client_month_result`).
- Testes: `media-api`, `media-e2e`, `intelligence-import` e `google-ads-api`
  atualizados; nova suíte `client-results`; `schema` cobre a v32.

### Encerramento com tabulação (schema v31)

Pedido do Vitor (dez/2026): quem tem mil contatos não pode ver todo mundo que
já fechou ou perdeu misturado com quem ainda está em atendimento.

- **Tipos de encerramento com nomes claros** (os mesmos quatro grupos de
  antes, renomeados na tela, nos relatórios e nas exportações):
  - **Venda fechada**;
  - **Venda perdida (houve contato):** conversou com o cliente e/ou mandou
    proposta e perdeu (preço, concorrente, desistência…). Ganha o motivo novo
    **"Parou de responder depois da proposta"**;
  - **Sem contato (não respondeu):** prospecção que nunca respondeu, número
    inválido, sem interesse logo de cara, fora do perfil, duplicado. O "Sem
    retorno" passa a se chamar **"Não respondeu"** (só onde ninguém tinha
    renomeado);
  - **Retomar depois:** com a data para voltar a falar (vira tarefa).
- **"Encerrar o contato":** ao fechar ou perder uma oportunidade (no funil ou
  no painel do contato), a caixinha vem marcada. Com ela, se o contato não
  tiver outra oportunidade aberta, ele sai de Contatos, do funil e de
  Conversas e vai para **Encerrados**; o atendimento termina (ninguém fica
  atendendo) e as não lidas zeram. Desmarcada, nada muda para o contato.
- **"Encerrar atendimento"** (na barra de atendimento da conversa): pergunta
  como terminou. Com uma oportunidade aberta, segue para a tabulação dela
  (sempre encerrando o contato); sem oportunidade aberta, pede o motivo e a
  observação e grava no próprio contato. O antigo "Encerrar" (deixar a
  conversa sem ninguém atendendo, sem tirar das listas) passa a se chamar
  **"Liberar"**.
- **Encerrados:** em Contatos (botão "Encerrados") e em Conversas
  ("Encerradas"), com quando, como, o motivo e quem encerrou. O painel do
  contato mostra o aviso "Atendimento encerrado" com **Reabrir**.
- **Voltou:** quando um contato encerrado escreve de novo, ele volta sozinho
  para as listas com a marca "Voltou" (por 7 dias). Se tinha sido venda
  perdida, sem contato ou retomar depois, já volta com uma oportunidade nova
  em "Novo lead"; se tinha sido venda fechada (é cliente), volta só a
  conversa.
- **Quem pode:** quem mexe no funil, nos contatos que pode trabalhar (o
  Comercial, nos dele e nos sem dono).
- **Painel:** "Perdidos" passa a contar só a **venda perdida com contato**; o
  card novo **"Sem contato"** mostra os que não responderam. A conversão vira
  vendas fechadas ÷ (fechadas + perdidas com contato), no Painel, nas metas e
  no relatório de Tabulação. As campanhas continuam alcançando os
  encerrados (um lead perdido pode ser chamado de volta). Nada some dos
  números: as oportunidades guardam a tabulação como antes.
- Banco v31: só acréscimos (sete colunas em `crm_contacts`, um índice, o
  motivo novo; ninguém é encerrado pela atualização). Rotas: `PATCH
  /api/crm/deals/[id]` com `closeContact`; `POST/DELETE
  /api/crm/contacts/[id]/ending/` (encerrar sem oportunidade / reabrir);
  `?ended=1` em Contatos e Conversas. Lógica em `src/lib/crm-ending.ts`.
  Testes: `ending`; `schema` cobre a v31; `funnel` e `fields` com os nomes
  novos.

### Aviso de mensagem nova

Pedido do Vitor (dez/2026): saber na hora que chegou mensagem, em qualquer
tela do CRM.

- **De quem é o aviso:** do responsável pelo lead e de quem está atendendo a
  conversa. Lead sem responsável e sem ninguém atendendo avisa todo mundo que
  responde no WhatsApp, para alguém puxar (o Marketing não responde, então
  não recebe esse aviso). Mensagens que a equipe envia não geram aviso.
- **Com o CRM aberto:** um pop-up no canto (nome, começo da mensagem e
  "Abrir conversa", que leva direto à conversa), um som curto e o número de
  conversas não lidas no título da aba, por exemplo "(3) CRM". Não aparece
  pop-up da conversa que já está aberta na tela.
- **Com a aba em segundo plano:** a notificação do computador (Windows/Mac).
  O CRM pede a permissão uma vez ("Ativar notificações"); clicar na
  notificação abre a conversa.
- **Ajustes:** no sino (Lembretes) → "Avisos de mensagem nova": ativar a
  notificação e ligar/desligar o som. A escolha fica guardada naquele
  navegador. Uma notificação bloqueada só é liberada nas configurações do
  site, no próprio navegador.
- **Limites:** só funciona com o CRM aberto (em alguma aba). O CRM confere a
  cada 10 segundos; numa aba em segundo plano há muito tempo, o navegador
  pode espaçar isso para cerca de 1 minuto. Mensagens com mais de 15 minutos
  (uma entrega atrasada do WhatsApp, ou o computador que estava dormindo)
  não viram aviso: estão em Conversas. Nenhuma mudança no banco.
- Rota `GET /api/crm/alerts/messages/?after=<seq>` (`src/lib/crm-alerts.ts`);
  tela `CrmMessageAlerts.tsx`. Teste: `alerts`.

### CRM mais enxuto, Recebimentos e tempo médio de resposta (schema v30)

Pedido do Vitor (dez/2026): o CRM tinha partes que a equipe não usa.

- **Propostas saem do CRM:** a proposta passa a ser montada fora. Saem do
  menu a tela Propostas e a aba Personalização → Propostas; também saem os
  relatórios de propostas, as automações de proposta, o bloco "Descontos" do
  Financeiro e "Propostas aprovadas" do Painel. As propostas já gravadas e as
  rotas da API continuam no banco (nada foi apagado); a etapa "Proposta
  enviada" do funil continua.
- **Conversa sem negócios:** o contato aberto pela tela Conversas tem a aba
  **Tarefas** (só tarefas), sem oportunidades, diagnóstico ou
  "+ Oportunidade". Aberto pelo Funil ou por Contatos, o painel continua com
  "Negócio e tarefas". (Desde o painel lateral, as tarefas da conversa ficam
  no painel do contato; veja "Conversas: painel lateral do contato".)
- **Empresas sai do menu:** cadastro de empresa e cliente ativo são a mesma
  coisa para a equipe. Em Clientes ativos, **+ Novo cliente** cadastra a
  empresa ali mesmo ("+ Cadastrar "Nome" · empresa nova") quando ela não
  existe. A ficha da empresa continua abrindo pelo cliente, pelo contato e
  pela agenda.
- **Financeiro → Recebimentos:** o valor mensal de cada cliente é o contrato
  mensal dele; os pagamentos são lançados à mão.
  - O mês mostra Previsto (mensalidades em vigor no mês), Recebido e Falta
    receber; a tabela "Mensalidades do mês" diz quem está **Pendente**,
    **Parcial** ou **Pago**, e **Avulso** para quem pagou sem mensalidade.
  - **+ Registrar pagamento** (ou o botão na linha do cliente, que já traz o
    valor que falta): cliente, valor, data (nunca futura), mês de
    referência, forma (Pix, boleto, cartão, transferência, dinheiro, outro)
    e observação.
  - Um pagamento errado é **retirado** com motivo: fica listado (em "Mostrar
    retirados"), sai da conta e vai para o histórico do cliente e para a
    Auditoria ("Pagamento de cliente"). O painel do cliente lista os
    pagamentos dele.
  - Quem vê: quem vê valores de contratos (Marketing não vê). Quem registra:
    quem edita clientes, só nos clientes da própria carteira (ou sem dono)
    quando o perfil não age em todos.
- **Painel → Tempo médio de resposta:** quanto tempo, em média, a equipe
  leva para responder um cliente que escreveu e estava esperando, em horário
  corrido (sem descontar noites e fins de semana). Conta a primeira resposta
  manual depois de cada espera, no período escolhido; com o filtro de
  vendedor, só as respostas dele. Mostra também quantas conversas foram
  respondidas e compara com o período anterior.
- Banco v30: só acréscimo (a tabela `crm_client_payments`). Testes:
  `payments` (API, permissões, Auditoria, tempo de resposta e telas).

### Contrato por êxito e clientes do Intelligence (schema v29)

- **Contrato por êxito:** além de Mensal e Valor único, o contrato pode ser
  **Êxito** — a Legado recebe um percentual de cada contrato que o cliente
  fecha. No contrato: percentual, número de parcelas (1–60), primeira
  parcela no mês do fechamento ou no seguinte, e uma entrada opcional (conta
  no mês de início, como valor único).
- **Fechamentos** (no cartão do contrato): data, valor fechado pelo cliente e
  descrição. O CRM calcula o êxito (percentual × valor, arredondado ao
  centavo) e as parcelas (iguais; os centavos que sobram vão na última) e
  mostra, antes de registrar, quanto e quando entra. Totais do contrato:
  fechado pelo cliente, êxito da Legado, já vencido (até este mês) e a
  receber. Um fechamento errado é **retirado** com motivo (fica no histórico,
  fora da conta). Data futura, antes do início ou depois do fim do contrato
  é recusada. Quem registra: quem edita o cliente e vê valores de contratos;
  o histórico esconde os valores de quem não os vê.
- **Financeiro:** "Êxito no período" (fechamentos e êxito do período, a
  receber em 12 meses); as parcelas de êxito entram em "Parcelas previstas"
  e na exportação. Comissões não se aplicam aos fechamentos (só à entrada,
  pela regra de valores únicos).
- **Trazer do Intelligence** (Clientes ativos): ver Permissões.
- Banco v29: só acréscimos (três colunas em `crm_contracts`, a tabela
  `crm_contract_wins`). Testes: `success-api` (API, Financeiro e tela),
  `intelligence-import`; o teste de banco confere a v29.

### Evolução v1.0 — segurança: 2FA de uso único e LGPD (schema v28)

- **Código 2FA vale uma vez:** o login guarda o último passo de 30 segundos
  aceito de cada pessoa e recusa o mesmo código (ou um mais antigo), de
  forma atômica — dois logins com o mesmo código ao mesmo tempo não passam
  os dois. O código que confirma a configuração do 2FA também não serve para
  entrar de novo.
- **Direitos do titular (LGPD)**, no painel do contato (Detalhes e
  histórico), só para Administrador: **Baixar dados do titular** (um JSON
  com o contato, mensagens, histórico, oportunidades, tarefas, propostas e
  aceites, diagnósticos, documentos listados sem o conteúdo, mensagens
  agendadas, campanhas e transferências) e **Anonimizar** (motivo e senha do
  Administrador; sem volta): saem nome, telefones, e-mail, cargo, cidade,
  textos das mensagens, notas e textos livres do histórico, documentos,
  diagnósticos, mensagens agendadas e avisos; o contato fica arquivado e
  descadastrado; ficam datas, etapas, valores e quem da equipe fez o quê
  (os números do CRM continuam batendo) e o aceite de proposta (comprova o
  contrato). As duas ações vão para a auditoria, sem os dados pessoais. Se
  a pessoa escrever de novo pelo WhatsApp, entra como um contato novo.
- Banco v28: `internal_users.totp_last_step`, `crm_contacts.anonymized_at`.
- Testes: `security-api` (2FA reutilizado recusado; exportar e anonimizar:
  quem pode, senha, motivo, o que sai, o que fica, histórico, auditoria) e
  `security-e2e`; o teste de banco confere a v28.

### Evolução v1.0 — relatórios e resultados por origem e anúncio

- **Relatórios** (especificação, itens 14 e 15): além da Tabulação
  comercial, a seção traz Funil comercial, Vendas por período, Vendas por
  vendedor, Propostas enviadas e aprovadas, Propostas expiradas, Motivos de
  perda, Produtividade, Clientes ativos, Contratos próximos do vencimento,
  Receita recorrente, Comissões, Resultados por origem, Resultados por
  anúncio (leads de anúncio de clique para o WhatsApp, pelo anúncio que o
  WhatsApp informa, e o que viraram) e Resultados das campanhas. Cada um tem
  filtros (período, vendedor, origem ou prazo), resumo, tabela com totais,
  linha que abre o lead ou o cliente, e planilha e PDF (com "Exportar
  relatórios"; auditados com o formato).
- **Mesmos números e mesmas regras do resto do CRM:** as definições do
  Painel, do Financeiro e da produtividade; sem "ver a produtividade da
  equipe" (Comercial), só o que é seu, mesmo que peça de outra pessoa;
  clientes pedem "ver clientes ativos"; sem "ver os valores dos contratos"
  os valores somem e Receita recorrente e Comissões são recusados;
  campanhas só para quem edita campanhas; contatos arquivados ficam de fora.
- Código: `crm-report-catalog.ts` (servidor), `crm-report-catalog-types.ts`,
  rotas `/api/crm/reports/[id]` e `/api/crm/reports/[id]/export`,
  `CrmReportTable.tsx`. Sem mudança no banco.
- Testes: `reports-api` (outubro conferido com o Painel; propostas,
  clientes, contratos, comissões e anúncios criados agora; permissões;
  planilha, PDF e auditoria) e `reports-e2e`.

### Evolução v1.0 — indicadores de produtividade

- **Painel** (especificação, item 12): três números novos, cada um com a
  lista dos registros por trás — **leads trabalhados** (contatos em que
  alguém da equipe agiu no período: mensagem enviada fora de campanha,
  tarefa concluída ou registro de uma pessoa no histórico — etapa, nota,
  próxima ação, oportunidade, proposta, diagnóstico; automações não contam),
  **contatos finalizados** (com uma oportunidade encerrada, ganha ou
  perdida) e **propostas aprovadas** (pelo módulo de propostas; abre a
  oportunidade). Nova seção **Por serviço**: leads novos pelo serviço de
  interesse e vendas pelo serviço da oportunidade (ou do lead). A planilha
  do Painel traz os números e a seção novos.
- **Produtividade por pessoa** (Metas e produtividade): passa a mostrar
  leads atribuídos (agora), leads trabalhados, follow-ups (tarefas de
  Follow-up e Retorno comercial concluídas), propostas aprovadas, perdidos e
  ticket médio, além do que já tinha; a planilha ganha as mesmas colunas (no
  fim). Os totais da equipe continuam iguais aos do Painel.
- Sem mudança no banco. Testes: `dashboard-data` (números conferidos à mão),
  `dashboard-reports-api` (cada número novo = sua lista), `goals-api`
  (totais da equipe e indicadores individuais) e `automations-ev-api`
  (propostas aprovadas no Painel e na produtividade).

### Evolução v1.0 — automações 11–16 e mensagens agendadas (schema v27)

- **Seis automações novas** (especificação, item 7), no mesmo motor, com
  prazos, responsáveis e ações configuráveis na tela Automações:
  11 proposta perto do vencimento (aviso ao responsável, uma vez por data de
  validade); 12 retorno agendado (tarefa na data combinada com o contato,
  se ele não tiver tarefa pendente); 13 diagnóstico realizado (tarefa do
  próximo passo — "Preparar a proposta"); 14 oportunidade sem responsável
  (aviso a quem for escolhido ou aos Gestores e Administradores, uma vez por
  oportunidade); 15 transferência solicitada (aviso a quem aprova e, se
  marcado, ao responsável atual); 16 proposta aprovada (aviso ao
  responsável e, se marcado, aos Gestores; tarefa de formalização opcional).
  A 15 e a 16 começam ligadas porque assumem os avisos que o CRM já dava ao
  pedir transferência e ao aprovar proposta (a tarefa da 16 começa
  desligada); um Administrador pode desligá-las. "Encaminhamento para
  operação após fechamento" já é a automação 7 (cliente em onboarding) e o
  "Formalizar contrato" da proposta. Nenhuma automação envia mensagem.
- **Mensagens agendadas** (item 11): na conversa, "Agendar" leva o texto (ou,
  com a janela de 24h fechada, um modelo aprovado) para sair na data e hora
  escolhidas, até 30 dias à frente e até 10 por contato. Aviso quando o
  horário passa da janela de 24h. A conversa mostra uma linha com as
  agendadas e as que não saíram; o detalhe abre com "Ver", com Cancelar. No
  horário, tudo o que vale para um envio é conferido de novo: quem agendou
  continua ativo e com "enviar WhatsApp", o lead continua sendo dele (ou
  sem responsável), o contato não se descadastrou, texto livre só com a
  janela aberta e ninguém mais assumiu a conversa. Se algo mudou, a
  mensagem não sai: fica "não enviada" com o motivo, no histórico do lead e
  num aviso no sino de quem agendou. Contato descadastrado não recebe
  mensagem agendada.
- **Quem envia no horário:** `GET /api/cron/scheduled-messages` (protegida
  por `CRON_SECRET`, para um agendamento frequente na Vercel), a verificação
  diária (`/api/cron/automations`) e, entre uma e outra, o próprio CRM: a
  consulta do sino (uma vez por minuto em cada CRM aberto) confere as
  vencidas depois de responder (`after()` do Next.js), no máximo a cada 20
  segundos por instância. Cada mensagem é reservada (`enviando`) por um
  único envio antes de sair, então nunca vai duas vezes; uma que ficou
  "enviando" por mais de 10 minutos (o processo caiu no meio) vira "não
  enviada" e não é reenviada sozinha, porque pode ter saído.
- Banco v27: as seis automações em `crm_automations` (as duas ligadas só se
  ninguém tiver mexido nelas) e `crm_scheduled_messages`.
- Testes: `automations-ev-api`, `scheduled-messages-api` e
  `scheduled-messages-e2e`; `automations-api`/`automations-e2e` contam 16
  regras; o teste de banco confere a v27 (escolha anterior de um
  Administrador mantida).

### Evolução v1.0 — financeiro comercial e comissões (schema v26)

- **Tela Financeiro** (especificação, item 10; Gestão, para quem vê valores
  de contrato): para o período escolhido, valor vendido (oportunidades
  ganhas), nova receita mensal e receita de serviços pontuais (contratos
  vendidos), receita recorrente de hoje e contratos ativos, o contratado para
  os próximos 12 meses (mensalidades até o fim de cada contrato), o previsto
  no funil (valor das oportunidades abertas × probabilidade), descontos das
  propostas aprovadas, cancelamentos (e a receita mensal que deixa de entrar),
  o perdido no funil, as parcelas previstas dos próximos 6 meses (por mês, com
  cada contrato) e as comissões por contrato e por vendedor. Planilha e PDF
  (auditados). O Comercial vê só os números dele.
- **Regras de comissão** (Gestor e Administrador): por vendedor, serviço e
  modalidade; vale a mais específica (vendedor, depois serviço, depois
  modalidade). Mensalidades: percentual × valor mensal × número de
  mensalidades; valores únicos: percentual × valor. Sem regra, a comissão é
  zero. O vendedor de um contrato é o responsável comercial (ou o dono da
  oportunidade ganha, ou do cliente); contrato cancelado não gera comissão.
- É gerencial: o CRM calcula com os contratos e propostas, não fatura nem
  paga.
- Banco v26: `crm_commission_rules`, `crm_contracts.status_changed_at`.
- Testes: `finance-api` e `finance-e2e`; o teste de banco confere a v26.

### Evolução v1.0 — contratos e operação (schema v25)

- **Contrato completo** (especificação, item 8): número, cliente e empresa,
  proposta de origem, serviços, valor (mensal e parte única), condições de
  pagamento, dia de vencimento, início, prazo de vigência (o vencimento é
  calculado), renovação, regras de cancelamento, responsáveis comercial e
  operacional e o documento assinado (um dos documentos do cliente, com a
  data). No cartão do contrato: "Detalhes" e "Gerar contrato (PDF)" — um
  documento com as partes, o objeto (os serviços da proposta aprovada), os
  valores, a vigência, a renovação, o cancelamento, a proposta de origem com
  o código de verificação e as linhas de assinatura, para revisar com o
  jurídico. Os contratos existentes ganharam número pela ordem de criação;
  nada mais neles mudou. Os alertas de vencimento continuam na automação
  "Renovação de contrato".
- **Da proposta ao cliente** (item 9): numa proposta aprovada, "Formalizar
  contrato" pede o motivo do ganho, o início, o prazo, o dia de vencimento, a
  renovação, as regras de cancelamento e o responsável operacional; o CRM
  registra a venda (Venda fechada, resultado "Proposta aprovada", valor da
  proposta), cria o cliente ativo (ou um contrato novo num cliente que já
  existe) com os serviços, valores e condições aprovados e começa o
  onboarding. A proposta passa a apontar para o contrato.
- **Operação do cliente** (item 9): aba Operação no cliente, com o checklist
  de onboarding (8 itens, com responsável e prazo; todo cliente novo em
  Onboarding já começa com ele, os antigos podem começar), os entregáveis
  (responsável, prazo, situação; atrasados em destaque) e o histórico de
  satisfação (nota 0–10 e média). Tudo vai para o histórico do cliente;
  mudar exige poder alterar clientes e o cliente ser seu (ou ser Gestor).
- Banco v25: colunas novas em `crm_contracts`, `crm_client_onboarding`,
  `crm_client_deliverables`, `crm_client_satisfaction`.
- Testes: `operations-api` e `operations-e2e`; o teste de banco confere a v25
  (numeração dos contratos existentes).

### Evolução v1.0 — propostas e orçamentos (schema v24)

- **Proposta dentro da oportunidade** (especificação, item 3.1): em "Negócio
  e tarefas", "+ Nova proposta" (de um modelo, ou do serviço e valor da
  oportunidade). Número sequencial, cliente e empresa da oportunidade,
  responsável comercial, emissão, validade, vencimento, serviços (do catálogo
  ou personalizados) com descrição, quantidade, valor unitário, desconto em
  R$ ou %, cobrança mensal ou única, totais, condições de pagamento,
  periodicidade, prazo de execução e observações.
- **Modelos e catálogo** (3.2, 3.3): Personalização → Propostas tem os
  modelos (apresentação, condições, validade e serviços) e o desconto máximo
  sem autorização (padrão 10%). Acima dele, a proposta só é enviada depois que
  um Gestor autoriza (a do próprio Gestor já sai autorizada).
- **Envio e link** (3.3): o vendedor registra como enviou (link, WhatsApp,
  e-mail, PDF ou reunião) — o CRM não envia nada sozinho. No primeiro envio
  nasce o link público `/proposta/<código>` (aleatório; pode ser renovado ou
  desativado) e a oportunidade passa para "Proposta enviada" se ainda estava
  antes (o serviço e o valor vêm da proposta quando faltam). PDF com a
  identidade da Legado, de qualquer versão.
- **Situações** (3.4): Em elaboração, Enviada, Visualizada, Em negociação,
  Aprovada, Recusada, Expirada, Cancelada. "Visualizada" só quando a página
  do link roda num navegador (a própria página avisa o CRM; pré-visualização
  de link no WhatsApp/e-mail e a equipe logada não contam). Passada a
  validade, a enviada vira Expirada sozinha. Aprovada e cancelada são finais.
- **Versões** (3.5): enquanto a versão atual não foi enviada, é um rascunho
  editado no lugar. Depois de enviada (ou recusada/expirada), qualquer
  alteração vira a versão seguinte, com o motivo obrigatório e a lista do que
  mudou (valores antes e depois, serviços incluídos, alterados e retirados,
  descontos), quem e quando. A anterior fica guardada e tem PDF.
- **Aprovação digital** (3.6): no link, o cliente aprova (nome, e-mail,
  documento opcional, "li e aprovo") ou recusa. Fica registrado: versão,
  impressão digital do conteúdo aprovado, data, IP e navegador; a página
  mostra a aprovação depois. Se a proposta mudou enquanto ele lia, a resposta
  é recusada e ele recarrega. A equipe pode registrar uma aprovação ou recusa
  que veio por outro meio (com a descrição). A aprovação não substitui o
  contrato. O responsável (e, na aprovação, os Gestores) recebe aviso no sino.
- **Permissões:** quem vê o lead vê as propostas; criar, alterar, enviar e
  registrar respostas só quem trabalha na oportunidade (o Comercial nas suas;
  Marketing não). Tudo vai para o histórico do lead, para a linha do tempo da
  proposta e para a auditoria (`crm.proposal_*`).
- Banco v24: `crm_proposals`, `crm_proposal_versions`, `crm_proposal_events`,
  `crm_proposal_approvals`, `crm_proposal_templates`, `crm_settings`.
- Testes: `proposals-api` e `proposals-e2e`; o teste de banco confere a v24.

### Evolução v1.0 — cadastros, duplicidade, diagnóstico e documentos (schema v23)

- **Campos novos** (especificação, item 2.1): no lead, outro telefone,
  potencial comercial e necessidade identificada (no formulário de novo
  contato, no painel e na exportação); na empresa, telefone e e-mail.
- **Duplicidade** (item 2.2): o formulário de novo contato avisa, enquanto é
  preenchido, que o WhatsApp, o e-mail ou a empresa já existem, com o
  responsável e a situação, e abre o cadastro existente. Ao salvar, o
  servidor confere de novo: WhatsApp, e-mail, nome da empresa (sem acento,
  maiúsculas ou "Ltda") e CNPJ repetidos respondem 409 com o registro
  encontrado (antes era 400 só com o texto). Lead arquivado também conta.
- **Segunda negociação** (item 2.2): criar uma oportunidade para um lead, ou
  para alguém da mesma empresa, que já está em negociação aberta com outra
  pessoa é recusado. O Gestor (ou Administrador) pode autorizar
  explicitamente ("Autorizar a segunda negociação e criar"); a autorização
  fica no histórico ("segunda negociação ... autorizada por ..."). O
  Comercial pode criar só o contato, sem oportunidade, ou pedir a
  transferência.
- **Diagnóstico comercial** (item 2.3): em "Negócio e tarefas", o formulário
  com necessidade, problema, objetivo, serviços atuais, investimento atual,
  orçamento, urgência, decisor, objeções, concorrentes e próximos passos.
  Cada vez que é salvo vira uma versão nova; as anteriores ficam para
  consulta. Só quem trabalha no lead (e pode editar o funil) salva; quem vê
  o lead lê.
- **Documentos e anexos** (item 2.1 e base do item 8): no lead (Detalhes e
  histórico), na empresa e no cliente ativo. PDF, Word, Excel, PowerPoint,
  imagens (JPEG, PNG, WebP), texto e CSV, até 4 MB; o tipo é conferido pelo
  conteúdo, não só pelo nome. Baixar só para quem vê o registro, sempre como
  download e sem cache; anexar e arquivar só para quem trabalha no registro.
  Anexar e arquivar ficam no histórico do lead.
- **Catálogo de serviços** (item 3.2): cada serviço da Personalização tem
  escopo, valor de referência, cobrança (mensal ou único), prazo e
  condições — o ponto de partida das propostas. Mudanças nesses detalhes
  (e na probabilidade das etapas ou no grupo de tabulação dos motivos)
  ficam na auditoria.
- Banco v23: colunas novas em `crm_contacts` e `crm_companies`,
  `crm_diagnostics` e `crm_files`.
- Testes: `cadastro-api` e `cadastro-e2e`; o teste de banco confere a v23.

### Evolução v1.0 — visibilidade compartilhada e transferências (schema v22)

- **O Comercial vê tudo e trabalha no que é seu** (especificação, item 6):
  contatos, empresas, oportunidades, clientes, tarefas e históricos de toda a
  equipe ficam visíveis; mexer num lead de outra pessoa (mover, editar,
  notas, tarefas, etiquetas, mensagens, clientes) é recusado no servidor. As
  conversas de WhatsApp de leads de outros continuam fechadas.
- **Permissões novas** (Usuários e permissões, com exceção por pessoa):
  "Interagir em leads de outras pessoas", "Ver as conversas de WhatsApp de
  leads de outras pessoas" e "Ver a produtividade, as metas e os resultados de
  cada pessoa". Administrador, Gestor e Marketing têm as três; o Comercial,
  nenhuma (e passa a ter "ver todos os leads").
- **Solicitação de transferência:** no painel do lead, "Pedir transferência
  para mim" (lead de outra pessoa) ou "Passar este lead para outra pessoa"
  (lead seu), sempre com o motivo; Gestor e Administrador são avisados no
  sino, aprovam ou recusam (recusa com motivo) no próprio lead ou em Gestão →
  Transferências. Aprovar passa o lead, as oportunidades abertas e as tarefas
  pendentes; nada é aplicado se o lead mudou de mãos depois do pedido. Quem
  pediu, de quem para quem, por quê, quem decidiu e quando ficam no
  histórico do lead e na auditoria (`crm.transfer_request`,
  `crm.transfer_decision`).
- **Painel do Comercial:** escolhe entre os seus números e os da equipe
  (nunca os de outra pessoa); a tabela por pessoa, as metas, a produtividade e
  o relatório de tabulação mostram só a linha dele.
- Banco v22: `crm_transfer_requests` (um pedido pendente por lead).
- Testes: `transfers-api` e `transfers-e2e`; os testes de acesso existentes
  passaram a conferir "vê, mas não mexe".

### Evolução v1.0 — funil configurável, tabulação e relatório de tabulação (schema v21)

- **Funil de 10 etapas** editável na Personalização (nome, cor, ordem,
  probabilidade, criar e arquivar), com os códigos antigos mantidos. O
  quadro, os filtros, o Painel, as campanhas e as exportações leem a lista.
- **Probabilidade** por etapa e própria da oportunidade (campo na aba
  Negócio; vazio = a da etapa); aparece no card e no topo de cada coluna.
- **Tabulação obrigatória** ao encerrar e **reabertura com justificativa**
  (ver "Regras que o sistema garante"); motivos de encerramento com grupo
  (16 motivos da especificação; os seis antigos renomeados só onde ninguém
  tinha renomeado).
- **Relatórios → Tabulação comercial:** por grupo, motivo e vendedor, com a
  lista dos encerramentos; filtros de período, vendedor, origem, serviço,
  grupo e motivo; planilha (CSV) e PDF com a identidade da Legado
  (`src/lib/crm-pdf.ts`), com a permissão "Exportar relatórios" e registro na
  auditoria. O Comercial vê só os próprios encerramentos.
- **Painel:** "Reuniões agendadas" passa a contar as tarefas do tipo Reunião
  do período (não existe mais a etapa "Reunião agendada").
- Banco v21: `crm_options.meta`, etapas e motivos semeados,
  `crm_deals.probability`, `won_result`, `close_group`, `closed_by`,
  `closed_by_name`, `return_on` (encerramentos antigos recebem o grupo do
  motivo registrado; nada é inventado).
- Testes: `funnel-api` e `funnel-e2e`; `schema` cobre v20 → v21.

### Especificação-mestra v1.0 — Fase 7, entrega 2: assistente de IA

- **Resumo do lead**, **resumo executivo do Painel** e **relatório mensal do
  cliente**, cada um com Dados do CRM, Cálculos do sistema e Leitura da IA
  separados (especificação, módulo 18).
- A IA só entra quando configurada (`ANTHROPIC_API_KEY` na Vercel) e para
  quem tem a nova permissão "Pedir resumos e análises ao assistente de IA"
  (Administrador e Gestor por padrão); sem ela, as análises mostram os
  dados e os cálculos.
- A IA recebe só o que a pessoa pode ver, sem telefones nem e-mails; limite
  de 30 pedidos por pessoa a cada 24 horas; cada pedido na auditoria
  (`crm.ai_request`), sem o conteúdo.
- Dependência nova: `@anthropic-ai/sdk`. `CRM_AI_BASE_URL` aponta para uma
  API falsa só nos testes (ignorado na Vercel).
- Sem mudança no banco.
- Testes: `ai-api` (sem chave: dados e cálculos, nada enviado; com chave:
  quando chama, o que envia e o que não envia, permissões, recusa, falha,
  auditoria e limite) e `ai-e2e` (Painel, contato e cliente, Comercial sem
  IA, celular e tema escuro).

### Especificação-mestra v1.0 — Fase 7, entrega 1: indicadores de mídia do Legado Intelligence (schema v20)

- **Clientes ativos ligados ao Intelligence:** Administrador e Gestor ligam
  cada cliente ativo ao seu cliente no Legado Intelligence (nova permissão
  "Ligar clientes ativos ao Legado Intelligence"); um cliente do
  Intelligence para um cliente ativo; ligação no histórico e na auditoria.
- **Indicadores de mídia no Acompanhamento:** "Sincronizar" busca o mês
  (investimento, impressões, alcance, cliques, conversas, CTR, CPC, CPM,
  custo por conversa e as campanhas com objetivo e status) do mesmo jeito
  que o Intelligence, com fonte, período e data na tela; cada
  sincronização fica no histórico do mês.
- **Acesso:** ninguém vê pelo CRM mais do que veria no Intelligence (as
  contas de anúncio da pessoa precisam cobrir as do cliente); investimento e
  custos só para quem vê valores.
- `meta-ads.ts`: `META_GRAPH_BASE_URL` aponta para uma Meta falsa só nos
  testes (ignorado na Vercel, como o `WHATSAPP_GRAPH_BASE_URL`).
- Banco v20: coluna `crm_clients.client_access_id` e tabela
  `crm_media_syncs` (nada muda nos dados existentes).
- Testes: `media-api` (ligar, sincronizar, números iguais aos da API do
  Intelligence, histórico, contas que falham, quem vê o quê) e `media-e2e`
  (ligar e sincronizar pela tela, outubro e o mês corrente, campanhas,
  histórico, Marketing sem valores, celular e tema escuro); `schema` na
  v20.

### Especificação-mestra v1.0 — Fase 6, entrega 2: metas e produtividade (schema v19)

- **Nova seção "Metas e produtividade"** no grupo Gestão do menu, para todos
  os perfis (o Comercial vê só a própria linha).
- **Metas mensais** da equipe e de cada pessoa: leads, reuniões, propostas,
  negócios ganhos e valor vendido, com progresso, ritmo esperado do mês e
  situação (no ritmo, abaixo do ritmo, batida, não batida). Só
  Administrador e Gestor definem (nova permissão "Definir metas"); copiar
  do mês anterior; cada mudança na auditoria (`crm.goals_change`).
- **Produtividade por pessoa** no período: leads, reuniões, propostas,
  ganhos, valor vendido, conversão, tarefas feitas e atrasadas, conversas
  atendidas, tempo médio de resposta e última atividade, com o total da
  equipe igual ao do Painel.
- **Painel:** cartão com as metas do mês de quem ele mostra.
- **Exportar CSV** das metas e da produtividade ("Exportar relatórios",
  com auditoria).
- Banco v19: tabela nova `crm_goals` (nada muda nos dados existentes; começa
  sem metas).
- Testes: `goals-api` (realizado = Painel, definir/remover/validar metas,
  quem define e quem vê, produtividade com conversas e tempo de resposta,
  exportação) e `goals-e2e` (definir metas, progresso, copiar do mês
  anterior, cartão no Painel, Comercial, celular e tema escuro); `schema`
  na v19.

### Especificação-mestra v1.0 — Fase 6, entrega 1: Painel aprimorado e relatórios

- **Filtros novos no Painel:** origem, segmento e etapa (além de período e
  responsável).
- **Indicadores novos:** linha "Agora" com oportunidades abertas,
  oportunidades paradas (7+ dias sem movimento), follow-ups e tarefas
  atrasados, tarefas para hoje e receita recorrente contratada; bloco
  "Desempenho das campanhas" (enviadas, entregues, lidas, responderam,
  interessados, oportunidades).
- **Clicar no indicador** abre a lista dos registros que ele contou (leads,
  oportunidades, tarefas, clientes, campanhas); cada linha abre o registro.
- **Exportar CSV** do Painel e de cada lista, com a nova permissão "Exportar
  relatórios" e registro na auditoria.
- Correção: o gráfico "semana a semana" derrubava a página quando o período
  mudava com o mouse sobre uma barra que deixava de existir.
- Sem mudança no banco.
- Testes: `dashboard-reports-api` (cada número = sua lista, filtros,
  receita recorrente, campanhas, exportação, Comercial só o seu) e
  `dashboard-reports-e2e`; `dashboard-e2e` adaptado aos cartões clicáveis.

### Especificação-mestra v1.0 — Fase 5, entrega 2: acompanhamento mensal e automações 7, 8, 9 (schema v18)

- **Acompanhamento de clientes** (nova seção em Operação): o mês (setas),
  quantos clientes já têm o acompanhamento registrado, pendentes primeiro,
  com quem atualizou e os pontos de atenção; filtro Pendentes/Atualizados.
- **Painel do cliente em abas:** Cliente (dados e contratos),
  Acompanhamento (mês de referência, serviços realizados, atividades,
  resultados, pontos de atenção, próximas ações, responsável; histórico de
  todos os meses) e Histórico.
- **Automações 7, 8 e 9** liberadas (começam desligadas): onboarding na
  oportunidade ganha, aviso de contrato perto do fim (o aviso no sino abre o
  cliente) e tarefa para cliente sem acompanhamento do mês (novo ajuste
  "a partir do dia do mês").
- Banco v18: só acréscimos (`crm_client_reports`, `crm_notifications.client_id`).
- Testes: `client-followup-api` e `client-followup-e2e`; `automations-*`,
  `clients-e2e` e schema atualizados.

### Especificação-mestra v1.0 — Fase 5, entrega 1: clientes ativos (schema v17)

- **Clientes ativos** (nova seção em Operação): lista com situação,
  responsável, serviços, valor mensal dos contratos vigentes e o próximo
  vencimento; filtros por situação, responsável, serviço e vencimento
  (até 30 / 60 dias, vencido); busca.
- **Prontos para virar cliente:** oportunidades ganhas sem contrato (últimos
  180 dias) e empresas marcadas "Cliente ativo" sem cadastro, com um botão.
- **Painel do cliente:** situação (Onboarding, Ativo, Pausado, Encerrado com
  motivo), responsável, cliente desde, observações, contatos decisores,
  etiquetas da empresa, contratos (serviços, vigência, valor, cobrança,
  situação, observações) e o histórico de relacionamento com "Registrar no
  histórico".
- **Tornar cliente** também na oportunidade ganha (aba Negócio e tarefas) e no
  painel da empresa; "Ver cliente" / "Abrir cliente" quando já é.
- **Permissões:** novo módulo "Clientes ativos" (ver, criar e editar, ver
  valores), com exceções individuais. Auditoria: cliente criado, situação
  e responsável, contratos criados e editados.
- Banco v17: só acréscimos (`crm_clients`, `crm_contracts`,
  `crm_client_events`), vazios — nenhum cliente é criado na migração.
- Testes: `clients-api` (inclui dois cliques ao mesmo tempo) e `clients-e2e`.

### Especificação-mestra v1.0 — Fase 4, entrega 2: campanhas (schema v16)

- **Quem vai receber:** a lista de quem o filtro alcança (busca por nome,
  empresa ou telefone), com **Tirar** e **Incluir de volta** por pessoa; o
  resumo mostra "Tirados por você". Vale só para aquela campanha e fica
  salvo no rascunho.
- **Período de cadastro:** "Cadastrado a partir de" / "até", em dias de
  Brasília.
- **Públicos salvos:** salvar os filtros com um nome e reusar em outra
  campanha; apagar quando não servir mais.
- **Resultados:** novo número "Interessados" (e "Sim · interessado" por
  pessoa, "N interessados" na lista de campanhas), além de responderam e
  viraram oportunidade; aviso de quantos foram tirados à mão.
- O envio continua com a página aberta (sem fila no servidor) até a decisão
  sobre infraestrutura (Vercel Pro ou agendador externo). Agendamento,
  e-mail e fila ficam para depois dessa decisão.
- Banco v16: só acréscimos (tabela `crm_campaign_audiences`).
- Testes: `campaign-audience-api` e `campaign-audience-e2e`.

### Especificação-mestra v1.0 — Fase 4, entrega 1: conversas (schema v15)

- **Atendimento:** quem está atendendo cada conversa, desde quando;
  Assumir, Transferir (com aviso no sino de quem recebe) e Encerrar.
  Responder uma conversa livre assume; responder a de outra pessoa pede
  "Assumir e responder" — nunca duas pessoas respondendo sem saber.
- **Etiquetas de atendimento** (nova categoria na Personalização: Aguardando
  cliente, Dúvida, Suporte, Reclamação, Urgente), direto na conversa e na
  lista.
- **Filtros:** Aguardando (nossa resposta), atendimento (meus, sem
  atendimento, de uma pessoa), etiqueta — além de etapa, responsável e não
  lidas.
- **Tempo de resposta:** "Aguardando · X" em cada conversa; resposta média
  da equipe e por pessoa (7/30 dias) e quantas aguardam agora.
- **Atalhos na conversa:** + Tarefa (formulário de tarefa no contato) e
  + Oportunidade.
- Banco v15: só acréscimos (`crm_contacts.attendant_id`/`attendant_since`,
  índices, etiquetas de atendimento).
- Testes: `conversations-api` (inclui duas respostas simultâneas) e
  `conversations-e2e`.

### Especificação-mestra v1.0 — Fase 3, entrega 2: automações (schema v14)

- **Automações** (nova seção em Administração, perfil Administrador; nova
  permissão "Automações"): as dez da especificação com gatilho, condição,
  ação, prazo, responsável e situação; ativar, pausar, desativar e ajustar;
  histórico de execuções e falhas, com o contato a um clique.
- Funcionando já: 1 novo lead → tarefa de primeiro contato; 2 lead
  atribuído → aviso ao responsável; 4 reunião agendada → lembrete; 5
  proposta enviada → follow-up; 10 resposta de campanha → histórico,
  temperatura e aviso. 3 lead sem movimentação → alerta e 6 lead sem
  resposta → tarefa rodam na verificação diária ou em "Rodar agora".
  7, 8 e 9 aparecem como "Disponível na Fase 5".
- **Avisos no sino**, junto dos lembretes, com "Marcar como lido".
- Todas começam **desativadas**: nada muda para a equipe até o
  Administrador ligar.
- Banco v14: só tabelas novas (`crm_automations`, `crm_automation_runs`,
  `crm_notifications`).
- Verificação diária automática: rota pronta e protegida por `CRON_SECRET`;
  o agendamento na Vercel depende de aprovação (ver segurança).
- Testes: `automations-api` e `automations-e2e`.

### Especificação-mestra v1.0 — Fase 3, entrega 1: tarefas e agenda (schema v13)

- **Tarefa completa:** título, descrição, tipo, prioridade, situação
  (pendente, em andamento, concluída, cancelada), data e horário, lembrete,
  responsável, contato *ou* empresa *ou* atividade interna, oportunidade e
  histórico próprio. Um só formulário abre de Agenda, Tarefas, do painel da
  empresa e (em "Detalhes") do painel do contato, com atalho para o registro.
- **Agenda em dia, semana e mês**, filtro por pessoa e por tipo, cada tarefa
  na cor do tipo; "+" em cada dia para criar ali.
- **Tarefas:** filtros por tipo e prioridade, abas Pendentes / Em andamento /
  Concluídas, "+ Nova tarefa".
- **Lembretes no sino** do topo do CRM (só dentro do CRM) e contagem das
  tarefas atrasadas.
- **Personalização:** os tipos de tarefa da especificação (primeiro contato,
  follow-up, preparação e envio de proposta, retorno comercial,
  acompanhamento de cliente, atividade interna) entram depois dos que já
  existiam; nova lista **Prioridades** (Alta, Média, Baixa); cor por tipo e
  por prioridade.
- Banco v13: só acréscimos (colunas em `crm_tasks` e `crm_options`, tabela
  `crm_task_events`); `crm_tasks.contact_id` deixa de ser obrigatório. As
  tarefas existentes ficam como estão, com a situação tirada do que já estava
  gravado (concluída/cancelada/pendente) e prioridade Média.
- Painel: tarefas sem contato (atividades internas, de empresa) entram nas
  contagens.
- Testes: `tasks-api` e `tasks-e2e`; `schema` agora também sobe um banco da
  v12 com tarefas para a v13.

### Especificação-mestra v1.0 — Fase 2, entrega 2: carteiras, auditoria e acesso (schema v12)

- **Carteiras:** trocar responsável em lote na lista de Contatos (seleção ou
  filtro, com prévia do que muda, levando oportunidades abertas e tarefas
  pendentes); transferir a carteira inteira de uma pessoa no painel dela;
  filtro "Responsável desativado".
- **Auditoria** (nova seção em Administração): ações administrativas e
  mudanças comerciais, com filtros por pessoa, ação/tipo e período; o
  contato abre direto da linha.
- **Produtividade e histórico por pessoa** no painel de Usuários e
  permissões (7, 30 ou 90 dias).
- **2FA obrigatório para Administradores do CRM** no login; aviso para quem
  ainda não cadastrou.
- **Encerrar sessões** de uma pessoa à distância (Administrador, confirmando
  a própria senha).
- Banco v12: só índices em `crm_events` (por data e por pessoa).
- Testes: `access-api` e `access-e2e`; o Administrador dos testes entra com
  2FA (código gerado a partir de um segredo só de teste).

### Especificação-mestra v1.0 — Fase 2, entrega 1: usuários e permissões (schema v11)

- **Usuários e permissões** (Administrador): para cada pessoa, perfil,
  cargo, departamento, situação (ativa ou desativada) e exceções de
  permissão por módulo e ação (contatos e empresas, funil/tarefas/carteiras,
  conversas, campanhas, administração). Os quatro perfis viram o padrão e
  reproduzem exatamente o que cada um podia antes.
- Permissão nova "Arquivar e restaurar contatos" (Excluir), separada de
  editar; todos os perfis continuam com ela.
- **Logins só do CRM** criados pelo Administrador do CRM, com senha
  temporária mostrada uma vez; gerar senha nova e desativar, sempre
  confirmando a senha de quem administra.
- **Departamentos** viram uma lista da Personalização (Comercial, Marketing,
  Operação, Atendimento, Diretoria, editável).
- Personalização passa a contar também o uso de serviços, motivos de ganho,
  departamentos e etiquetas de empresas.
- Banco v11: só acrescenta colunas em `internal_users`; ninguém começa com
  exceções.
- Testes: `team-api` e `team-e2e` em `tests/`.

### Especificação-mestra v1.0 — Fase 1, entrega 2: campos de contatos, empresas e oportunidades (schema v10)

- **Contatos:** temperatura (frio, morno, quente), serviço de interesse (da
  lista Serviços da Personalização), data prevista de retorno e "decisor na
  empresa". Última interação e próxima atividade aparecem calculadas no
  painel e na lista (coluna Acompanhamento). Filtros novos: temperatura,
  serviço de interesse e retorno (atrasado / próximos 7 dias). O formulário
  de novo contato ganhou temperatura e serviço de interesse, e o segmento
  passou a usar a lista da Personalização. Exportação com as colunas novas.
- **Empresas:** nome fantasia e razão social, CNPJ validado e único, UF,
  endereço, responsável pela conta, situação comercial, etiquetas, decisores
  (os contatos marcados) e todas as oportunidades dos contatos da empresa.
  Lista com situação e responsável; filtros por situação, responsável
  ("minhas contas"), UF e etiqueta; busca também por razão social e CNPJ.
- **Oportunidades:** serviço, valor estimado e valor negociado, origem e
  temperatura próprias, motivo do ganho. Card do funil com temperatura,
  serviço, valor negociado e motivo do ganho; total da coluna Ganho pelo
  valor negociado. Filtros novos no funil: temperatura e período (data de
  entrada: 7, 30, 90 dias ou este mês).
- **Exigência que cresce com a etapa:** ver "Regras que o sistema garante".
  Diálogo ao arrastar para Proposta (quando falta algo) e sempre para Ganho.
- **Importação:** coluna CNPJ (reconhecida sozinha) para ligar à empresa
  certa e evitar empresa duplicada; CNPJ inválido é erro na linha.
- **Banco v10:** só acrescenta colunas e a tabela `crm_company_tags`; o único
  preenchimento automático copia a origem do contato para as oportunidades
  dele. Nenhuma empresa recebe situação ou CNPJ inventados.
- **Aviso de SSL do Postgres:** a conexão passa a pedir `sslmode=verify-full`
  explicitamente quando a URL traz `require`/`prefer`/`verify-ca` (o mesmo
  comportamento de hoje: certificado e servidor conferidos), o que tira o
  aviso que aparecia nos registros a cada início de função.
- Testes: `fields-api` e `fields-e2e` em `tests/`.

### Especificação-mestra v1.0 — Fase 1, entrega 1: Personalização, etiquetas e menu (schema v9)

- **Personalização do CRM** (só Administrador): origens, segmentos,
  serviços, motivos de perda, motivos de ganho e tipos de tarefa saem do
  código e vão para o banco. Criar, renomear, descrever, ordenar, arquivar e
  reativar; a tela mostra quantos registros usam cada opção. As opções de
  antes continuam com os mesmos códigos ("Anúncio" passou a "Tráfego pago";
  entrou "Prospecção manual"); os segmentos já usados viraram a lista.
  Motivos de ganho começam com sugestões editáveis; Serviços começa vazio.
- **Etiquetas** em três categorias (Origem, Ação, Classificação), com cor e
  descrição: no painel do contato (aba Detalhes), nas linhas de Contatos, nos
  cards do funil, no filtro de Contatos, no público das Campanhas e na
  exportação. Registra quem aplicou e por onde; aplicar/remover entra no
  histórico. Temperatura (frio/morno/quente) será um campo (entrega 2), não
  etiqueta.
- **Importação**: coluna "Etiquetas" (nomes separados por vírgula; os que não
  existem são avisados e ignorados), origem reconhecida pelas opções
  cadastradas, segmentos novos entram na lista. Desfazer importação continua
  funcionando.
- **Menu agrupado**: Visão geral, Comercial, Operação, Administração. "Funil"
  virou "Funil de vendas"; "Equipe" virou "Usuários e permissões".
- Validação no servidor: só se grava opção ativa (ou a que o registro já
  tem); segmento precisa estar na lista. Auditoria `crm.catalog_change` em
  toda mudança da Personalização.
- Testes: `catalog-api` e `catalog-e2e` em `tests/`.

### Especificação-mestra v1.0 — Fase 0: segurança e base técnica

- Auditoria técnica completa registrada em [`seguranca.md`](./seguranca.md)
  (arquitetura, autenticação, permissões, riscos, LGPD, continuidade).
- Next.js 16.3.5 → 16.4.6 e dependências corrigidas (`npm audit` zerado).
- Prévias da Vercel não alteram mais a estrutura do banco de produção; só a
  publicação oficial (`schemaChangesAllowed` em `src/lib/db.ts`).
- Testes no repositório (`tests/`) e verificação automática em todo PR
  (`.github/workflows/ci.yml`): tipos, lint, build e 6 conjuntos de testes.
- Corrigido o único erro de lint antigo (`IntelligenceSidebar.tsx`), sem
  mudar o comportamento.
- Nada muda na tela.

### Fase 5 — Campanhas (schema v8)

- Nova seção **Campanhas** no menu (Administrador, Gestor e Marketing).
- Montagem em 3 passos na mesma tela: nome e público (etapa, origem,
  responsável, segmento, cidade), mensagem (modelo aprovado pela Meta; cada
  variável vem do primeiro nome, nome, empresa ou responsável do contato, com
  texto reserva, ou de um texto fixo) e revisão. Ao lado, ao vivo: quantos vão
  receber, quem fica de fora e por quê, e como a mensagem chega para os
  primeiros contatos.
- **Só WhatsApp, só "enviar agora"** (sem agendamento por enquanto). O envio
  roda com a página aberta, em lotes de ~5 s (`POST
  /api/crm/campaigns/[id]/send` com `batch`), com barra de progresso, pausar,
  continuar e cancelar. Fechar a página para o envio; ao reabrir aparece
  "Continuar envio".
- Marketing monta e salva rascunhos; **só Administrador e Gestor disparam**.
  Sem intervalo mínimo entre campanhas para a mesma pessoa.
- Resultados por campanha: enviadas, entregues, lidas, responderam (até 3
  dias), viraram oportunidade (até 30 dias), pediram para sair, falharam e
  ficaram de fora, e a lista de cada contato com a situação. A mensagem
  aparece na conversa do contato como "Campanha · nome".
- Descadastro automático por "SAIR" no webhook (a assinatura da Meta continua
  obrigatória).
- Auditoria: `crm.campaign_send` (com quantos receberam e ficaram de fora),
  `crm.campaign_cancel`, `crm.campaign_delete`.
- Banco v8 só acrescenta: tabelas `crm_campaigns` e `crm_campaign_recipients`
  e a coluna `crm_messages.campaign_id`.
- Testes locais usam um servidor falso da Meta (`WHATSAPP_GRAPH_BASE_URL`,
  ignorado em produção).

### Fase 4 — Painel de indicadores

- **Painel** é a nova página inicial do CRM (primeiro item do menu), com a
  faixa de boas-vindas no topo.
- Filtros de período (este mês, mês passado, 7/30/90 dias, este ano ou datas
  livres) e de responsável. O Comercial vê só os próprios números (regra no
  servidor, mesmo pedindo os de outra pessoa).
- Indicadores do período, cada um comparado com o mesmo número de dias logo
  antes: novos leads, novas oportunidades, reuniões e propostas (oportunidades
  que entraram nessas etapas), ganhos e perdidos (quantidade e R$), conversão
  (ganhos ÷ fechados), ticket médio, tempo médio até ganhar e tarefas
  concluídas.
- Gráficos: funil agora (quantidade e valor por etapa), novos leads × ganhos
  semana a semana (mês a mês acima de 92 dias, com opção de tabela), motivos
  de perda e origem dos leads com quantos viraram ganho.
- Tabela por pessoa: em aberto, ganhos, perdidos, conversão, tarefas feitas e
  atrasadas, última atividade; inclui "Sem responsável" quando há trabalho
  sem dono.
- Só lê dados (`src/lib/crm-dashboard.ts`, `GET /api/crm/dashboard`); sem
  mudança no banco. Contatos arquivados ficam fora, como no funil.

### Fase 3 — Usuários e permissões (schema v7)

- Perfis do CRM (Administrador, Gestor, Comercial, Marketing, Sem acesso) com
  as regras acima, aplicadas no servidor em todas as rotas `/api/crm/**`
  (lista, detalhe e cada alteração) e refletidas na tela.
- Seção **Equipe** no menu (só Administrador): perfil de cada pessoa, com
  registro na auditoria. Login, senha e desativação continuam no Intelligence.
- O menu mostra o perfil de quem está usando; quem está "Sem acesso" vê uma
  mensagem em vez do CRM.
- **Migração:** só acrescenta `internal_users.crm_role`, preenchida a partir
  do perfil do Intelligence. Nenhum dado de contatos, oportunidades ou tarefas
  muda.

### Layout com menu lateral e aba Conversas

- **Menu lateral** (azul Legado) com as seções Funil, Conversas, Tarefas,
  Agenda, Contatos e Empresas. Cada uma traz uma linha dizendo para que
  serve, contadores (conversas não lidas, tarefas de hoje/atrasadas) e uma
  dica com o Titan ou o Legacy. Recolhe para só os ícones (fica lembrado no
  navegador) e vira um menu de gaveta no celular.
- O topo de cada página mostra o nome da seção e o que se faz nela, com o
  botão **+ Novo contato**.
- Aba **Conversas**: todas as conversas do WhatsApp, da mais recente para a
  mais antiga, com a **etiqueta da etapa** de cada oportunidade do lead no
  funil, não lidas, janela de 24h, responsável e "Você:" quando a última
  mensagem foi nossa. Filtros: busca, não lidas, etapa e responsável. No
  computador a conversa abre ao lado da lista (com etapa, oportunidades e
  tarefas); no celular, em tela cheia. API: `GET /api/crm/conversations`.
- No funil, arrastar um card até a borda rola o quadro, para alcançar as
  colunas que ficam fora da tela.
- Sem mudança no banco.

### Fase 2 — Funil com oportunidades, tarefas e agenda (schema v6)

- O funil agora mostra **oportunidades**: valor em R$, responsável, previsão
  de fechamento, próxima tarefa e mensagens não lidas no card; cada coluna
  mostra a quantidade e o **total em R$**. Ganhos e perdidos ficam visíveis
  por 30 dias no quadro (continuam no histórico e nos filtros de Contatos).
- Arrastar para **Perdido** pede o motivo; arrastar para **Ganho** comemora.
- Um contato pode ter **várias oportunidades** (ex.: duas unidades). O painel
  do contato ganhou a aba **Negócio e tarefas**: lista de oportunidades,
  edição de título/valor/previsão, nova oportunidade, agendar tarefa (tipo,
  data, horário, responsável) e **registrar o que já aconteceu** (ligação,
  reunião etc. com o resultado).
- Aba **Tarefas** (substitui "Hoje"): mensagens sem resposta, atrasadas, hoje,
  próximos 7 dias, mais adiante e sem data; filtro por responsável; concluir
  com um clique.
- Aba **Agenda**: semana de segunda a domingo com as tarefas e atividades de
  cada dia, navegação entre semanas e filtro por responsável.
- Novo contato e importação criam a oportunidade no funil (opção marcada por
  padrão; dá para desmarcar). Lead que chega pelo WhatsApp também ganha a sua,
  e a resposta dele move para *Em conversa* como antes.
- Faixa de boas-vindas: negócios em aberto (com valor no funil), tarefas para
  hoje/atrasadas, reuniões e ganhos do mês (com valor).
- **Migração:** cada contato virou uma oportunidade com a mesma etapa,
  responsável e datas (título = empresa ou nome); cada "próxima ação" virou
  uma tarefa. Nenhuma coluna antiga foi apagada; a migração pode rodar de novo
  sem duplicar nada. As telas e APIs antigas (mudar etapa/próxima ação pelo
  contato) continuam funcionando e passam pela oportunidade principal.

### Fase 1 — Leads, contatos e empresas (schema v5)

- Empresas como cadastro próprio, com tela **Empresas** (busca, filtros,
  contagem de contatos/no funil/ganhos) e painel para editar nome, segmento,
  cidade, site e observações. Os nomes de empresa já digitados viraram
  empresas na migração.
- Contato ganhou e-mail, cargo, segmento, cidade (da empresa quando houver),
  consentimento com data, descadastro e arquivamento. WhatsApp passou a ser
  opcional quando há e-mail.
- Tela **Contatos**: lista paginada com busca (nome, e-mail, empresa,
  telefone), filtros (etapa, responsável, origem, segmento, cidade,
  consentimento, arquivados), ordenação e exportação CSV.
- **Importação de planilhas** (.xlsx e .csv do Excel/Google Planilhas):
  mapeamento de colunas com sugestão automática, prévia com novos /
  duplicados / erros antes de gravar, padrões de origem, responsável e
  consentimento, histórico e desfazer. Até 5.000 linhas por vez.
- Cores alinhadas à identidade: azul institucional #1F3A63, prata #BFC3C9 e
  branco, nos temas claro e escuro.

### Base (schema v4)

- Funil Kanban com 6 etapas (um card por contato), aba Hoje, painel do contato com conversa do
  WhatsApp (janela de 24h, modelos aprovados, respostas rápidas), notas e
  histórico, temas claro/escuro, mascotes e logo da Legado.
