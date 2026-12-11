# Configurando a integração com o Gerenciador de Anúncios da Meta

A página `/intelligence` mostra dados de campanhas de todas as contas de anúncio
que o Business Manager da Legado Enterprise gerencia (contas próprias e
contas de clientes). Para isso funcionar, é preciso gerar um token de acesso
com permissão de leitura na Meta e configurá-lo como variável de ambiente —
o token nunca fica no código, nem é enviado ao navegador.

## 1. Criar um app no Meta for Developers

1. Acesse [developers.facebook.com/apps](https://developers.facebook.com/apps)
   e crie um app do tipo **Empresa** (Business).
2. No painel do app, adicione o produto **Marketing API**.
3. Anote o **App ID** e o **App Secret** (Configurações → Básico). Eles não
   são estritamente necessários para o fluxo de token de sistema abaixo, mas
   vale guardar para uso futuro (renovação de token, outras integrações).

## 2. Criar um Usuário do Sistema (System User)

Um "usuário do sistema" é uma identidade técnica do Business Manager, feita
para integrações — diferente de um token pessoal, ele não expira quando
alguém troca a senha ou sai da empresa.

1. Acesse o [Business Settings](https://business.facebook.com/settings) do
   Business Manager da Legado Enterprise.
2. Vá em **Usuários → Usuários do sistema** e clique em **Adicionar**.
3. Dê um nome (ex: `dashboard-analise`) e defina a função como **Funcionário**
   (não precisa ser Admin — o dashboard só lê dados).
4. Com o usuário do sistema criado, clique em **Adicionar ativos**:
   - Selecione **Contas de anúncio**.
   - Marque todas as contas (próprias e de clientes) que devem aparecer no
     dashboard.
   - Conceda a permissão **Visualizar desempenho** (ou "Analista"/"ads_read")
     — não é necessário dar permissão de edição/gastar.
5. Ainda em **Adicionar ativos**, troque a aba para **Apps** e adicione o
   app criado no passo 1 (com qualquer nível de acesso). Esse passo é fácil
   de esquecer, mas é obrigatório: sem o app atribuído ao usuário do
   sistema, a tela de geração de token no passo seguinte mostra **"Nenhuma
   permissão disponível"** e não deixa marcar nenhum escopo.

## 3. Gerar o token de acesso

1. Ainda na tela do usuário do sistema, clique em **Gerar novo token**.
2. Selecione o app criado no passo 1.
3. Marque o escopo **ads_read** (e `business_management` se a listagem de
   contas do Business Manager exigir).
4. Escolha a validade **Nunca expira** (tokens de usuário do sistema podem
   ser gerados sem expiração — evita ter que trocar o token periodicamente).
5. Copie o token gerado — ele só é exibido uma vez.

## 4. Obter o Business ID

Na mesma página de Configurações do Business Manager, o **ID da empresa**
aparece em **Informações do negócio**. É um número, algo como `123456789012345`.

## 5. Configurar as variáveis de ambiente

Copie `.env.example` para `.env.local` (desenvolvimento) e preencha, ou
configure diretamente no painel da Vercel (**Project → Settings →
Environment Variables**), em **Production e Preview**:

| Variável | Valor |
|---|---|
| `META_SYSTEM_USER_TOKEN` | Token gerado no passo 3 |
| `META_BUSINESS_ID` | ID obtido no passo 4 |
| `ANALYTICS_DASHBOARD_PASSWORD` | Uma senha forte só para o time acessar `/intelligence` |
| `ANALYTICS_SESSION_SECRET` | String aleatória longa — gere com `openssl rand -base64 32` |

Depois de configurar, faça um novo deploy (ou redeploy) para que as
variáveis entrem em vigor. Sem elas, `/intelligence` mostra uma mensagem de
"integração ainda não configurada" em vez de quebrar.

## 6. Conectando um segundo Business Manager (outra empresa, sem separação)

Isso é diferente do passo seguinte (contas de clientes compartilhadas). Use
esta seção quando quiser trazer os dados de **outra empresa inteira** — com
Business Manager próprio, sem relação com o da Legado — para dentro do
mesmo `/intelligence`, misturados com o resto (mesmos filtros, mesmos
indicadores, mesma tabela — nada de tela separada por empresa).

Como um token de usuário do sistema só enxerga a Empresa onde ele foi
criado, não dá pra reaproveitar o token da Legado — é preciso repetir os
passos 2 a 4 (criar um usuário do sistema, gerar o token com `ads_read`,
pegar o ID da empresa) **dentro do Business Manager da outra empresa**, e
configurar como um segundo par de variáveis, numerado a partir de `_2`:

| Variável | Valor |
|---|---|
| `META_SYSTEM_USER_TOKEN_2` | Token do usuário do sistema criado na outra empresa |
| `META_BUSINESS_ID_2` | ID dessa outra empresa |

Depois de configurar e fazer o redeploy, as contas de anúncio dessa empresa
passam a aparecer junto com as da Legado — no mesmo painel, no mesmo
filtro de "Cliente", sem nenhuma indicação de que vieram de um Business
Manager diferente (a única exceção prática é `/intelligence/admin`, onde a
lista de contas para criar acessos de clientes também inclui as duas
empresas juntas).

Uma terceira empresa segue o mesmo padrão com `_3` (`META_SYSTEM_USER_TOKEN_3` /
`META_BUSINESS_ID_3`), e assim por diante — a numeração precisa ser
contínua a partir de 2 (sem pular números) e cada par precisa estar
completo; se faltar uma das duas variáveis de um par, o dashboard mostra a
tela de "integração ainda não configurada" em vez de simplesmente ignorar
aquela empresa, para deixar claro que há uma configuração incompleta.

## 7. Trazer contas de clientes que ficam em outras Empresas (Business Manager)

Se a agência usa **uma Empresa separada por cliente** no Business Manager
(comum quando cada cliente tem seu próprio Portfólio Empresarial na Meta,
em vez de todas as contas ficarem dentro de uma única Empresa da agência),
o token do passo 3 **não enxerga essas contas automaticamente** — um
usuário do sistema só acessa ativos da Empresa onde ele foi criado, mais os
que essa Empresa recebeu como cliente. Isso não é um limite do dashboard,
é assim que a Meta isola dados entre Empresas diferentes.

O código já busca tanto contas próprias quanto contas de clientes
compartilhadas (`owned_ad_accounts` e `client_ad_accounts`), então basta
compartilhar a conta — nenhuma mudança de código ou novo deploy é
necessária, ela aparece no próximo carregamento do dashboard (o cache dura
até 15 minutos).

Para cada cliente cujas campanhas devem aparecer no `/intelligence`:

1. Entre no Business Manager **do cliente** em
   [business.facebook.com](https://business.facebook.com) (troque de
   portfólio empresarial no seletor, no canto superior esquerdo).
2. Vá em **Configurações do negócio → Contas → Contas de anúncio**.
3. Selecione a conta de anúncios → **Atribuir parceiro** (ou "Compartilhar
   com outra empresa").
4. Informe o **ID da Empresa** usada no passo 4 acima (a que gerou o
   token) — é a mesma configurada em `META_BUSINESS_ID`.
5. Conceda a permissão **Visualizar desempenho** (somente leitura).

Se o dashboard continuar sem mostrar uma conta depois disso, verifique se
ela não ficou presa no filtro de contas desativadas/fechadas — o código só
ignora contas com status `DISABLED` ou `CLOSED`, todo o resto (incluindo
período de carência, pendente de acerto, etc.) é considerado.

## Observações importantes

- **Revisão do app / verificação de negócio.** Para ler dados de contas de
  anúncio de clientes (não só contas próprias), a Meta pode exigir que o
  Business Manager esteja verificado. Se a listagem de contas vier vazia ou
  o token falhar com erro de permissão, verifique isso em
  Configurações → Verificação da empresa.
- **Versão da API.** O cliente usa a versão `v21.0` da Graph API
  (`src/lib/meta-ads.ts`). A Meta desativa versões antigas periodicamente —
  confira a [changelog oficial](https://developers.facebook.com/docs/graph-api/changelog)
  de tempos em tempos e atualize a constante `GRAPH_API_VERSION` se
  necessário.
- **Limite de requisições.** A Marketing API tem rate limit por conta de
  anúncio. O dashboard faz cache de 15 minutos nas respostas (não busca dados
  novos a cada carregamento de página) — isso é intencional, não um bug.
  Cada Business Manager adicional (passo 6) usa seu próprio token/usuário do
  sistema, então tem seu próprio limite — não compartilha nem disputa cota
  com o primeiro.
- **Segurança do token.** Trate `META_SYSTEM_USER_TOKEN` como uma senha: ele
  dá acesso de leitura a dados de investimento e desempenho reais dos
  clientes da agência. Nunca cole o token em código, commits, ou mensagens —
  apenas nas variáveis de ambiente da Vercel.

## Cache dos períodos com nome ("Hoje", "Ontem", "Últimos 7 dias"…)

O Next guarda cada resposta da Meta pela URL e pelos cabeçalhos, e entrega a
resposta guardada na hora, mesmo vencida, atualizando por trás. Com só
`date_preset=yesterday` na URL, o primeiro "Ontem" de um dia vinha do dia em
que foi lido por último (o anteontem) — pedido do Vitor, dez/2026: "ontem
tivemos 2 leads na conta do Renan, só está mostrando um". Desde então todo
pedido com período com nome leva o dia de Brasília num cabeçalho
(`x-legado-period-day`, `presetCacheHeaders` em `src/lib/meta-ads.ts`): dia
novo, leitura nova. A Meta ignora o cabeçalho; período com datas não precisa.

## Resultados por objetivo

Pedido do João e do Vitor (dez/2026): campanhas com objetivos diferentes
nunca têm os resultados somados — um seguidor não é um lead, uma pessoa
alcançada não é um clique.

- **Qual é o objetivo de verdade:** a Meta chama de "Engajamento" campanhas
  de mensagens, de seguidores, de engajamento com publicação e de vídeo. O
  Intelligence lê o que os conjuntos de anúncios da campanha otimizam
  (`optimization_goal`) e classifica cada campanha em: Mensagens, Geração de
  leads, Vendas, Tráfego, Seguidores e perfil, Engajamento, Visualizações de
  vídeo, Reconhecimento de marca, Aplicativo ou Outros
  (`src/lib/objective-groups.ts`). Sem essa informação, vale o objetivo da
  campanha.
- **O resultado de cada objetivo:** conversas iniciadas, leads, compras,
  cliques no link, engajamentos, visualizações, pessoas alcançadas (custo
  por mil). Para seguidores, aplicativo e outros, onde não há uma métrica
  própria, vale o "Resultado" da própria Meta (o mesmo número do
  Gerenciador de Anúncios), lido numa chamada separada que, se a Meta
  recusar, não derruba o painel — o resultado aparece "Não disponível",
  nunca um número de outro tipo. O log do Vercel diz qual dos dois
  aconteceu (`[meta-ads] native results read` ou `... unavailable`).
- **Leads de formulário** (pedido do Vitor, dez/2026: "esse número não está
  entrando no Intelligence corretamente"): cada campanha de Geração de
  leads conta o "Resultado" do Gerenciador — formulário da Meta, formulário
  do site contado por conversão personalizada, "Contato", "Cadastro" ou
  ligação —, campanha por campanha; a ação "lead" da Meta só quando a Meta
  não manda o Resultado. Antes, valia a ação "lead", que só existe para o
  evento padrão Lead: uma campanha de formulário do site com conversão
  personalizada ficava de fora sempre que outra campanha do cliente tinha a
  ação. Vale para os cartões, a tabela, a planilha, o PDF, o indicador
  "Leads", o CRM e o resumo diário de leads. O log do Vercel mostra cada
  campanha de leads cujo Resultado é diferente da ação "lead"
  (`[meta-ads] lead campaign "…": Resultados N (tipo) · ação lead M`).
- **Formulários preenchidos** (pedido do Vitor, dez/2026: "para ter
  diferença ali o que é conversa iniciada, o que é formulário preenchido"):
  indicador próprio, ao lado de "Conversa iniciada", com "Custo por
  formulário" (`forms` e `costPerForm`; `campaignForms` em
  `src/lib/objective-groups.ts`). Conta, em cada campanha de geração de
  leads, o Resultado do Gerenciador (formulário da Meta ou do site, pelo
  evento Lead ou por conversão personalizada) — menos as que contam
  ligações —, e nas demais a ação "lead" da Meta; campanha de mensagens
  nunca entra (o contato dela é a conversa). O custo divide só o
  investimento das campanhas que trazem formulário. Aparece nos cartões da
  Visão geral (em destaque quando só há campanhas de formulário), nas
  colunas de Campanhas, na planilha (campanhas e resumo por conta), no PDF
  (Técnico e Simplificado) e na lista de colunas que dá para esconder por
  cliente. Não tem série por dia (vem do Resultado de cada campanha no
  período), então não tem linha no gráfico de evolução.
- **Onde aparece:** os cartões "Resultados por objetivo" da Visão geral, as
  colunas "Resultado principal" e "Custo por resultado" de Campanhas, a
  planilha de campanhas (colunas Finalidade, Resultado e Custo por
  resultado) e o PDF. Com mais de um objetivo, o PDF mostra no topo só o
  que soma (investimento, impressões, cliques, CTR, CPC, CPM, alcance), em
  seguida a tabela "Resultados por objetivo" e uma parte para cada objetivo
  com as suas campanhas; o Simplificado lista uma frase por objetivo.
