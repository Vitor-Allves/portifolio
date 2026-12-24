# Testes do CRM

Rodam sozinhos em todo PR (`.github/workflows/ci.yml`) e podem ser rodados à
mão. Usam um Postgres **local e descartável** e um servidor falso da Meta:
nunca tocam o banco real nem enviam mensagens de verdade.

```bash
npm run build                       # uma vez (os testes usam `next start`)
TEST_DATABASE_URL=postgresql://postgres@localhost:5432/crm_test npm test
TEST_DATABASE_URL=... tests/run.sh campaigns-api       # um conjunto só
CRM_TEST_SERVER=dev tests/run.sh                       # com `next dev`
CRM_TEST_SHOTS=.crm-preview tests/run.sh campaigns-e2e # salva screenshots
CRM_TEST_SHARD=2/4 tests/run.sh                        # só o grupo 2 de 4
```

No CI os conjuntos rodam em **4 grupos em paralelo** (`CRM_TEST_SHARD`), cada
um com o seu Postgres. `tests/lib/shard.mjs` divide os grupos pelo tempo de
cada conjunto (os demorados estão listados lá; os outros contam como comuns).
Os 4 grupos juntos rodam todos os conjuntos. O resultado do PR continua sendo
um só, **check**, verde só quando os 4 passam.

Requisitos: Postgres local (usuário `postgres` sem senha), Node 20+ e o
Chromium do Playwright (`npx playwright install chromium`, ou
`PW_CHROMIUM_PATH` apontando para um Chromium já instalado).

| Conjunto | O que confere |
| --- | --- |
| `schema` | Banco criado do zero e bancos atualizados da v7 e da v12 ficam idênticos; dados existentes sobrevivem (tarefas ganham situação a partir do que estava gravado); prévia da Vercel não altera a estrutura |
| `dashboard-data` | Todos os números do Painel (Fase 4, mais leads trabalhados, contatos finalizados, propostas aprovadas e por serviço) para outubro/2026, conferidos à mão |
| `report-simplified` | Intelligence, PDF Simplificado: com o que ele abre — campanha de mensagem no formato atual da Meta ("Engajamento" otimizando para conversas) abre com conversas e custo por conversa, não cliques; vários objetivos mostram as conversas das campanhas de mensagem quando marcadas (sem banco, sem servidor) |
| `dashboard-e2e` | Painel no navegador: página inicial, filtros, Comercial vê só os seus, todas as seções abrem, tema escuro, celular |
| `campaigns-api` | Campanhas pela API: perfis, quem fica de fora, variáveis, "SAIR", envios simultâneos sem duplicar, entregue/lida/resposta, limite da Meta, cancelar, envio interrompido |
| `campaigns-e2e` | Campanhas no navegador: Marketing monta, Gestor envia, resultados, conversa marcada, tema escuro, celular |
| `catalog-api` | Personalização e etiquetas pela API: quem pode mudar, opção nova/arquivada nos formulários, valor antigo preservado, renomear segmento, etiquetas por perfil, filtro, exportação, importação com etiquetas e segmentos novos |
| `catalog-e2e` | Menu agrupado, tela de Personalização, etiqueta no painel do contato, filtro por etiqueta, card do funil, celular e tema escuro |
| `fields-api` | Entrega 2 pela API: CNPJ (inclusive alfanumérico), aviso de SSL, campos novos do contato e filtros, exigência por etapa (Proposta e Ganho), valor negociado no Painel, origem/temperatura da oportunidade, empresas (CNPJ único, situação, responsável por perfil, etiquetas, decisores), importação com CNPJ, exportação |
| `fields-e2e` | Entrega 2 no navegador: diálogo ao mover para Proposta e Ganho, card e filtros do funil, campos no painel do contato, lista de Contatos, empresa com CNPJ, celular e tema escuro |
| `team-api` | Fase 2 pela API: perfis iguais a antes, exceções valendo no servidor (exportar, ver todos, funil, arquivar), "Usuários e permissões" nunca por exceção, ninguém muda o próprio, cargo/departamento, login só do CRM (criar, primeiro acesso, senha nova, desativar) e auditoria |
| `team-e2e` | Fase 2 no navegador: exceção e cargo no painel da pessoa, nova pessoa com senha temporária, desativar, Departamentos na Personalização, exceção valendo para a pessoa, celular e tema escuro |
| `access-api` | Fase 2 · entrega 2 pela API: 2FA de Administrador no login, troca de responsável em lote (prévia, seleção, filtro, histórico), transferência de carteira (inclusive de quem foi desativado), atividade por pessoa, Auditoria (filtros), promoção a Administrador encerra sessões, encerrar sessões |
| `access-e2e` | Fase 2 · entrega 2 no navegador: trocar responsável em lote em Contatos, carteira e atividade no painel da pessoa, Auditoria (filtros, contato abre da linha), celular e tema escuro |
| `tasks-api` | Fase 3 · entrega 1 pela API: atividade interna e tarefa só de empresa, quem vê cada tarefa, lembretes (escolhas válidas, sino, dispensar, reagendar), janela e filtros da agenda, situação e histórico da tarefa, cancelar/reativar, cores e Prioridades na Personalização |
| `tasks-e2e` | Fase 3 · entrega 1 no navegador: agenda em dia/semana/mês com cor por tipo e filtro, formulário de tarefa (interna, de contato, de empresa), situação no histórico, filtros e abas de Tarefas, sino de lembretes, cor de tipo e Prioridades na Personalização, celular e tema escuro |
| `automations-api` | Fase 3 · entrega 2 pela API: só o Administrador mexe, dezesseis regras, tudo começa desligado (menos os dois avisos da evolução), validação, cada automação (1, 2, 3, 4, 5, 6, 10) age uma vez só, falha registrada sem quebrar a ação da pessoa, pausar, Rodar agora e a rota da verificação diária com `CRON_SECRET` de teste, avisos (só a própria pessoa marca como lido), histórico e auditoria, nenhuma mensagem enviada |
| `automations-e2e` | Fase 3 · entrega 2 no navegador: tela Automações (dezesseis regras, duas ligadas de início, ativar, ajustar, Rodar agora, histórico com o contato), aviso no sino abre o lead, Auditoria, celular e tema escuro |
| `conversations-api` | Fase 4 · entrega 1 pela API: responder assume a conversa, a de outra pessoa é recusada (409, nada enviado) sem "assumir", duas respostas ao mesmo tempo só uma passa, transferir (aviso no sino; só para quem envia e vê o lead), encerrar, atendente desativado não bloqueia, filtros (aguardando, atendimento, etiqueta), tempo de resposta por pessoa e por perfil, histórico |
| `conversations-e2e` | Fase 4 · entrega 1 no navegador: faixa de tempo de resposta, Aguardando, responder assume, etiqueta de atendimento, transferir e aviso no sino de quem recebe, "Assumir e responder", + Tarefa e + Oportunidade, filtro de atendimento, celular e tema escuro |
| `campaign-audience-api` | Fase 4 · entrega 2 pela API: tirar pessoas à mão (prévia, lista paginada com busca, envio sem elas), quem não vê todos os leads só lista os seus, período de cadastro em dias de Brasília (datas inválidas ignoradas), públicos salvos (nome obrigatório, mesmo nome substitui, sem as exclusões, apagar), interessados (automação, "quente", quem pediu para sair não conta) |
| `campaign-audience-e2e` | Fase 4 · entrega 2 no navegador: lista de quem vai receber (buscar, tirar, incluir de volta), período de cadastro, salvar e reusar público, envio sem quem foi tirado, Interessados nos resultados e na lista, celular e tema escuro |
| `clients-api` | Fase 5 · entrega 1 pela API: quem vê e edita clientes (Comercial só os seus, Marketing sem valores, exceção que tira a tela), sugestões (oportunidades ganhas sem contrato, empresas marcadas), Tornar cliente pela oportunidade (sem empresa, não ganha, de outra pessoa, duas vezes, segunda oportunidade vira contrato) e pela empresa (dois cliques ao mesmo tempo), contratos (validação, vence em 30/60 dias, vencido, histórico sem valor para o Marketing), encerrar e reativar (empresa Ex-cliente / Cliente ativo), anotações e auditoria |
| `clients-e2e` | Fase 5 · entrega 1 no navegador: Prontos para virar cliente → Tornar cliente, contrato vindo da oportunidade, novo contrato com vencimento, situação e histórico, empresa ↔ cliente ↔ oportunidade, filtro de vencimento, Marketing sem valores e só leitura, Comercial só os seus, celular e tema escuro |
| `client-followup-api` | Fase 5 · entrega 2 pela API: acompanhamento mensal (validação, mês futuro, um por mês, só o que foi enviado muda, conflito quando outra pessoa salvou antes, histórico), visão do mês (pendentes primeiro, Comercial só os seus, quem já era cliente no mês), automação 7 (cliente em Onboarding + tarefa, contrato novo em cliente existente, sem empresa nada é criado, nada duas vezes), 8 (aviso que abre o cliente, uma vez por data de fim) e 9 (tarefa por cliente sem acompanhamento, uma por mês) |
| `client-followup-e2e` | Fase 5 · entrega 2 no navegador: Acompanhamento de clientes (resumo, pendente → atualizado, mês anterior), registrar este mês e o anterior na aba Acompanhamento, histórico, aviso de contrato no sino abre o cliente, "dia do mês" da automação 9, celular e tema escuro |
| `dashboard-reports-api` | Fase 6 · entrega 1 pela API: cada número do Painel tem a lista com os mesmos registros, filtros de origem, segmento e etapa, oportunidades paradas, receita recorrente contratada (Marketing sem valores), campanhas (só quem vê campanhas), exportação CSV (conteúdo, permissão, auditoria) e Comercial só com os próprios números |
| `dashboard-reports-e2e` | Fase 6 · entrega 1 no navegador: cartões clicáveis, lista do indicador abrindo o contato, filtros de origem e etapa, linha "Agora", exportação só para quem pode, celular e tema escuro |
| `goals-api` | Fase 6 · entrega 2 pela API: realizado das metas igual ao Painel (equipe e por pessoa), definir, manter e remover metas (auditoria só quando muda), validações, só Administrador/Gestor definem, Comercial só a própria linha, produtividade por pessoa (tarefas, conversas, tempo de resposta, sem campanha nem arquivados) com o total da equipe igual ao Painel, exportação CSV (conteúdo, permissão, auditoria) |
| `goals-e2e` | Fase 6 · entrega 2 no navegador: definir as metas do mês, progresso com o ritmo esperado, copiar do mês anterior, produtividade num período, cartão de metas no Painel, Comercial sem editar nem exportar, celular e tema escuro |
| `media-api` | Fase 7 · entrega 1 e mídia já preenchida pela API: ligar o cliente ativo ao cliente do Intelligence (só Administrador/Gestor, auditoria, histórico, um para um), ler o mês na Meta falsa e conferir com a API do próprio Intelligence, resultados por objetivo, histórico de leituras, mês corrente até hoje, contas que falham, acesso do Intelligence e "ver valores"; leitura sozinha ao abrir o cliente (mês passado uma vez, mês corrente a cada 15 min), leitura em segundo plano ao abrir Clientes ativos, colunas "Investimento no mês" e "Resultado", cliente desativado no Intelligence |
| `media-e2e` | Mídia do mês no navegador: cliente ligado sozinho pelo nome, números do mês corrente e de outubro sem apertar botão, resultados por objetivo, campanhas, "Atualizar agora", ligação automática no histórico, colunas da lista, Marketing sem valores, celular e tema escuro |
| `intelligence-import` | "Trazer do Intelligence" e espelhamento automático: clientes do Intelligence viram clientes ativos ligados (empresa com o mesmo nome reaproveitada, cliente existente só ganha a ligação), revogado/arquivado ficam de fora, consultor do Intelligence como responsável, no máximo a cada 5 minutos, histórico e auditoria pelo sistema; na tela, o que sobra para "Trazer" |
| `client-results` | Resultado do cliente no mês (v32): vendas e faturamento digitados, faturamento ÷ investimento e custo por venda com a mídia lida do Intelligence, retorno para a Legado dos fechamentos do contrato por êxito, validações, quem edita, quem vê valores, histórico e auditoria; na tela, preencher e ver os números, Marketing só lendo |
| `client-leads` | Automação 17, lead novo de cliente: contagem de hoje direto na Meta (conversas + cadastros) e no Google (conversões), primeira conferência só marca o ponto de partida, "Chegaram 2 leads — Ribeiro Odonto" para Gestor e responsável (não para quem não vê a conta no Intelligence), conta sem cliente com o próprio nome, Google fora do ar não para a Meta, mesma contagem não repete, pausada não avisa; agendador com e sem `CRON_SECRET`; WhatsApp (modelo com a janela fechada, fila, envio na resposta, texto com a janela aberta, o número não vira contato); resumo do dia por cliente; na tela, o pop-up "Chegou lead" e "Abrir cliente" |
| `ai-api` | Fase 7 · entrega 2 pela API: sem chave (dados e cálculos, IA "não configurada", nada enviado) e com uma chave de teste contra a API falsa: só chama quando pedido, modelo/fallback/esforço, o que vai e o que não vai para a IA (telefone, e-mail, leads de outros, valores sem permissão), permissão "useAi", recusa, falha, auditoria e limite diário |
| `ai-e2e` | Fase 7 · entrega 2 no navegador: resumo executivo no Painel, resumo do lead no contato, relatório do mês no cliente, Comercial sem IA, celular e tema escuro |
| `funnel-api` | Evolução v1.0 · funil e tabulação pela API: as dez etapas na Personalização (nome, probabilidade, criar, ordenar, arquivar; só Administrador), probabilidade da oportunidade, tabulação obrigatória (resultado, grupo, motivo, observação, quem encerrou, data e tarefa de retomada), reabertura com justificativa, Painel sem contar oportunidade futura como perda, relatório de tabulação (filtros, Comercial só os seus, CSV e PDF auditados) |
| `funnel-e2e` | Evolução v1.0 · funil e tabulação no navegador: etapas e motivos na Personalização, quadro com dez colunas, encerrar como oportunidade futura, reabrir com justificativa, Relatórios → Tabulação comercial (Gestor e Comercial), celular e tema escuro |
| `transfers-api` | Evolução v1.0 · responsabilidades pela API: o Comercial vê o lead de outra pessoa (sem a conversa) e não mexe nele (403), pedido de transferência com motivo, avisos, aprovação pelo Gestor (move lead, oportunidades abertas e tarefas), recusa com motivo, cancelamento, lead que mudou de mãos, Painel/metas só com a linha dele |
| `transfers-e2e` | Evolução v1.0 · responsabilidades no navegador: painel em modo consulta, card que não arrasta, pedir transferência, Gestor aprova em Transferências, o lead vira do Comercial; celular e tema escuro |
| `cadastro-api` | Evolução v1.0 · cadastros pela API: campos novos do lead e da empresa (e na exportação), duplicidade por WhatsApp, e-mail, nome e CNPJ (409 com responsável e situação; arquivado conta), verificação antes de salvar, segunda negociação (recusada ao Comercial, autorizada pelo Gestor e registrada), diagnóstico em versões e permissões, documentos (tipo pelo conteúdo, 4 MB, quem vê/quem anexa/quem arquiva, cabeçalhos do download, arquivar sem apagar) no lead, na empresa e no cliente, catálogo de serviços |
| `proposals-api` | Evolução v1.0 · propostas pela API: catálogo e modelo, numeração, quem cria e altera (Comercial nas suas, Marketing não), rascunho editado no lugar, desconto acima do limite autorizado pelo Gestor, envio (link, oportunidade vai para Proposta enviada), página pública e "visualizada" só pelo navegador do cliente, versão enviada congelada (versão 2 com motivo e diferenças), aprovação online com evidências, recusa registrada pela equipe, expiração, cancelamento, link desativado/renovado, PDF, busca |
| `proposals-e2e` | Propostas no navegador desde dez/2026 (a proposta é feita fora do CRM): uma proposta já enviada continua com o link do cliente funcionando (abre no celular e aprova); o CRM não tem mais a tela Propostas, a aba Personalização → Propostas nem o quadro de propostas da oportunidade |
| `operations-api` | Evolução v1.0 · contratos e operação pela API: proposta aprovada formalizada (venda, cliente em onboarding, contrato nº 1 com serviços, valores mensal/único, condições, vigência, renovação, responsáveis), detalhes do contrato (prazo recalcula o vencimento, documento assinado só do próprio cliente), PDF do contrato, checklist de onboarding, entregáveis (atrasado/entregue), satisfação (média), permissões e numeração |
| `operations-e2e` | Contratos e operação no navegador: cliente cadastrado em onboarding com contrato mensal e detalhes, aba Operação do cliente (checklist, entregável, satisfação), detalhes do contrato e PDF; celular |
| `finance-api` | Evolução v1.0 · financeiro pela API (datas relativas a hoje): regras de comissão (quem gerencia, validações, a mais específica vence), contratos de um Gestor, de uma proposta formalizada (mensal + único) e um cancelado, oportunidade perdida; valor vendido, receitas, ativos, contratado 12 meses, previsto ponderado, parcelas, descontos, cancelamentos, perdido, comissões por contrato e vendedor; Comercial só os dele; Marketing sem acesso; planilha e PDF auditados |
| `finance-e2e` | Evolução v1.0 · financeiro no navegador: indicadores, regra de comissão criada e comissão calculada, parcelas do mês; Comercial só com os números dele; celular e tema escuro |
| `finance-panel-api` | Legado Financeiro (`/financeiro`): só o administrador geral entra, versão antiga nunca sobrescreve, o que o servidor recusa, histórico e um lançamento pelo navegador |
| `payments` | Financeiro → Recebimentos (v30): mensalidades do mês (pendente, parcial, pago, avulso), pagamentos lançados à mão e retirados com motivo (histórico do cliente e Auditoria), quem vê e quem registra; tempo médio de resposta do Painel; menu sem Propostas e Empresas; + Novo cliente cadastrando a empresa; conversa só com Tarefas |
| `alerts` | Aviso de mensagem nova: de quem é cada aviso (responsável, quem atende, lead sem dono para quem responde no WhatsApp, Marketing não), mensagens próprias e antigas não avisam; na tela: "Ativar notificações", pop-up com "Abrir conversa", nada da conversa aberta, "(N)" no título da aba, notificação do navegador com a aba em segundo plano (e o clique abre a conversa), som, celular |
| `ending` | Encerramento com tabulação: fechar com "Encerrar o contato" tira de Contatos, do funil e de Conversas (para Encerrados), exceto com outra oportunidade aberta; "Encerrar atendimento" sem oportunidade, validações e quem pode; Reabrir; escrever de novo traz de volta ("Voltou"), com oportunidade nova em Novo lead se não foi venda; Painel com "Perdidos" só com contato, "Sem contato" à parte e a conversão; na tela: Encerrar atendimento na conversa, Conversas → Encerradas, Contatos → Encerrados, Reabrir, a caixinha marcada no funil |
| `cadastro-e2e` | Evolução v1.0 · cadastros no navegador: aviso de WhatsApp já cadastrado e "Abrir cadastro", negociação paralela recusada ao Comercial ("Criar só o contato") e autorizada pelo Gestor, campos novos, diagnóstico (versão 1 e 2), anexar/recusar/arquivar documento, telefone e e-mail da empresa; celular e tema escuro |
| `automations-ev-api` | Evolução v1.0 · automações 11–16 pela API (datas relativas a hoje): proposta perto do vencimento (uma vez por validade), retorno agendado (só sem tarefa pendente), diagnóstico (tarefa do próximo passo, sem repetir), oportunidade sem responsável (Gestores e Administradores, uma vez), transferência solicitada e proposta aprovada ligadas de início (desligar, tarefa opcional, sem os Gestores), validação e auditoria |
| `scheduled-messages-api` | Evolução v1.0 · mensagens agendadas pela API, com a API falsa do WhatsApp: quem agenda (Comercial só nos seus, Marketing não), validações (passado, 30 dias, vazio, tamanho, tipo, modelo, descadastrado, 10 por contato), cancelar, endpoint com `CRON_SECRET`, três envios ao mesmo tempo saem uma vez, modelo com a janela fechada, não enviada com motivo e aviso (janela, outra pessoa atendendo, descadastro, lead de outra pessoa), envio interrompido não repete, o sino envia as vencidas |
| `scheduled-messages-e2e` | Evolução v1.0 · mensagens agendadas no navegador: agendar pela conversa (aviso da janela de 24h), linha de agendadas, ver e cancelar, não enviada com motivo, Gestor vê quem agendou, celular e tema escuro |
| `reports-api` | Evolução v1.0 · relatórios pela API: outubro igual ao Painel (funil, vendas, vendedores, perdas, produtividade, origens), filtro de origem, Comercial só os seus (mesmo pedindo outro), campanhas só para quem edita, propostas enviadas/aprovadas e expiradas, clientes (Marketing sem valores), contratos a vencer, receita recorrente e comissões (Marketing recusado), anúncios, planilha, PDF e auditoria |
| `reports-e2e` | Evolução v1.0 · relatórios no navegador: vendas por vendedor com totais, vendas por período abrindo o lead, contratos a vencer abrindo o cliente, Comercial sem filtro de vendedor e sem baixar, celular e tema escuro |
| `security-api` | Evolução v1.0 · segurança e LGPD pela API: código 2FA usado uma vez (replay recusado), dados do titular exportados (só Administrador, arquivo, conteúdo, auditoria) e anonimizados (senha, motivo, o que sai, o que fica, histórico, auditoria sem dados pessoais, uma vez só) |
| `security-e2e` | Evolução v1.0 · LGPD no navegador: Gestor sem as ferramentas, Administrador baixa os dados e anonimiza (senha errada recusada) |
| `regression` | Fases 1–3 e layout: webhook assinado, arrastar no funil, tarefa pelo painel, Conversas, Tarefas/Agenda/Contatos/Empresas, prévia de importação, perfis |

Os indicadores de mídia (Fase 7) leem uma Meta falsa (`tests/fixtures/fake-graph.mjs`,
negócio `biz-test` com as contas `act_111`, `act_222` e `act_999`, que sempre
falha): o `tests/run.sh` sobe o servidor com uma chave falsa e
`META_GRAPH_BASE_URL`, e apaga o cache de respostas da Meta (`.next/cache/fetch-cache`)
antes de cada suíte.

O assistente de IA (Fase 7) usa uma API falsa da Anthropic no mesmo
`fake-graph.mjs` (`POST /v1/messages`, cada pedido gravado em `ai.jsonl`; o
arquivo `ai-error` faz falhar e um texto com `RECUSE-ISTO` gera recusa). Só
`ai-api` (na segunda metade) e `ai-e2e` sobem o servidor com uma chave de
teste; nas outras suítes a IA fica "não configurada".

A rota da verificação diária só funciona com `CRON_SECRET`: o `tests/run.sh`
sobe o servidor de `automations-api` com um valor só de teste; nas outras
suítes ela fica desligada.

Dados de teste: `tests/fixtures/seed-base.ts` (usuários `vitor` Gestor,
`joao` Comercial, `admin` Administrador com 2FA de teste; senha
`crm-teste-123`; `tests/lib/helpers.mjs` gera o código) e
`seed-campaigns.ts` (usuária `maria` Marketing e contatos para as regras de
campanha). Só rodam contra o banco local de teste.

Ao criar uma fase nova: acrescente um conjunto em `tests/suites/` e registre
em `tests/run.sh`.
