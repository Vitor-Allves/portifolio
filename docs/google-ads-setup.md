# Configurando a integração com o Google Ads

O `/intelligence` mostra as contas do Google Ads que a Legado gerencia
**junto com as da Meta**: Visão geral, Campanhas e relatórios (PDF e
planilha) somam ou separam as duas plataformas conforme o filtro
**Plataforma** (Meta + Google, só Meta, só Google). Assim
como na integração da Meta, as credenciais ficam só em variáveis de ambiente
do servidor (nunca no código, nunca no navegador) e não existe login do
Google dentro do app: um token de longa duração é gerado **uma única vez**
seguindo os passos abaixo.

São necessários: uma **conta de administrador (MCC)**, um **projeto no Google
Cloud** com a API do Google Ads ativada e com nível de acesso **Explorer** (ou
acima), um **cliente OAuth** (ID + chave secreta) e um **refresh token**.

> **Não existe mais developer token.** O Google aposentou os developer tokens
> em 09/09/2026: o nível de acesso à API passou a ser do **projeto do Google
> Cloud** dono do cliente OAuth. A "Central de API" do Google Ads agora só
> serve para a API de conversões de app, que o Intelligence não usa. O código
> não envia o cabeçalho `developer-token` (o Google avisou que uma versão
> futura da API vai recusar chamadas que ainda o enviem).

## 1. Conta de administrador (MCC)

Uma conta de administrador do Google Ads permite ler todas as contas de
clientes com um único conjunto de credenciais: é o equivalente ao Business
Manager da Meta.

1. Se a Legado ainda não tem uma, crie em
   [ads.google.com/home/tools/manager-accounts](https://ads.google.com/home/tools/manager-accounts/).
2. Vincule cada conta de cliente à MCC (**Contas → Subcontas → +** e enviar
   o convite de vinculação; o cliente aceita dentro da conta dele).
3. Anote o **ID da MCC** (o número `123-456-7890` no topo do Google Ads, ao
   lado do nome da conta): ele vai em `GOOGLE_ADS_LOGIN_CUSTOMER_ID`.

Sem MCC também funciona: deixe `GOOGLE_ADS_LOGIN_CUSTOMER_ID` vazio e o
painel lê todas as contas às quais o usuário Google do passo 5 foi convidado
diretamente.

## 2. Projeto no Google Cloud + API do Google Ads + nível de acesso

1. Em [console.cloud.google.com](https://console.cloud.google.com/), crie um
   projeto (ex.: `legado-intelligence`) e deixe-o selecionado.
2. **APIs e serviços → Biblioteca** → procure **Google Ads API** → **Ativar**.
   Isso dá ao projeto o nível **Test**, que só lê **contas de teste**.
3. Abra a [visão geral da API do Google Ads](https://console.cloud.google.com/google/ads-apis/overview)
   (com o projeto selecionado), abra **Upgrade access level** e peça o
   próximo nível (**Explorer**) em **Apply for access**. Na maioria dos casos
   a aprovação é automática.

| Nível | Contas reais? | Operações por dia |
| --- | --- | --- |
| Test | não (só contas de teste) | 15.000 (teste) |
| **Explorer** | **sim** | 2.880 em contas reais |
| Basic | sim | 15.000 (exige verificação da marca do app) |
| Standard | sim | ilimitado (auditoria manual) |

O Explorer basta para o Intelligence: ele só lê relatórios, e a lista de
contas fica guardada por 5 minutos para economizar operações. Cada conta
custa 9 leituras quando a Visão geral carrega (campanhas, dia a dia,
conversões por ação, parcela de impressões, dispositivos, regiões,
horários, palavras-chave e termos de pesquisa; 11 com "Comparar período
anterior"), reaproveitadas por 15 minutos — o PDF e a planilha de
palavras-chave reaproveitam as mesmas; abrir uma campanha custa mais 4. Com o
limite de 2.880 por dia, sobra folga para dezenas de contas. O Basic exige
verificar a marca do app no Google (logo, domínio) e só vale a pena se o
limite diário começar a faltar.

Se o pedido for recusado, a causa mais comum é o projeto sem **conta de
faturamento** vinculada (ou em período de teste gratuito). A API do Google
Ads não cobra nada, mas o Google pode exigir o vínculo.

## 3. Tela de consentimento OAuth (Google Auth Platform)

Em **APIs e serviços → Tela de consentimento OAuth** (o Google mostra como
"Google Auth Platform") → **Começar**:

1. **Branding:** nome `Legado Intelligence`, e-mail de suporte, página inicial
   `https://www.legadoenterprise.com.br`, política de privacidade
   `https://www.legadoenterprise.com.br/privacidade/`, domínio autorizado
   `legadoenterprise.com.br` e e-mail de contato do desenvolvedor. **Não
   envie logotipo:** com logo, o Google passa a exigir verificação da marca.
   Sem a página de branding completa o botão "Publicar app" fica bloqueado.
2. **Público:** **Externo** (o "Interno" só existe para contas Google
   Workspace). Depois, **Publicar app**: o status precisa ficar **"Em
   produção"**. Em "Testando", o Google invalida o refresh token após 7 dias
   e a integração para sozinha.
3. **Acesso a dados → Adicionar ou remover escopos:** em "Adicionar escopos
   manualmente", cole `https://www.googleapis.com/auth/adwords` →
   **Adicionar à tabela → Atualizar → Salvar**.

O aviso "Seu aplicativo precisa ser verificado" pode ser ignorado: o escopo
do Google Ads é classificado como confidencial, mas só a conta da Legado
autoriza o app (o limite sem verificação é de 100 usuários). A consequência
é só a tela "O Google não verificou este app" no passo 5.

## 4. Cliente OAuth

**Clientes → Criar cliente**, tipo **Aplicativo da Web**, nome
`Intelligence`, com o URI de redirecionamento autorizado
`https://developers.google.com/oauthplayground` → **Criar**.

Copie o **ID do cliente** (termina em `.apps.googleusercontent.com`) e a
**chave secreta** (começa com `GOCSPX-`) **na hora**: o Google não mostra a
chave de novo (se perder, **Adicionar chave secreta** gera outra). No JSON
baixado, cada valor fica entre aspas depois do nome (`"client_id":"…"`,
`"client_secret":"…"`): copie só o que está **entre** as aspas.

## 5. Gerar o refresh token (uma única vez)

1. Abra o [OAuth 2.0 Playground](https://developers.google.com/oauthplayground).
2. Engrenagem ⚙ (canto superior direito) → marque **Use your own OAuth
   credentials** → cole o ID e a chave do passo 4 (sem aspas) → confira
   **Access type: Offline** → **Close**.
3. Em **Step 1**, no campo "Input your own scopes", cole
   `https://www.googleapis.com/auth/adwords` → **Authorize APIs**.
4. Entre com a **conta Google que tem acesso à MCC**. No aviso "O Google não
   verificou este app": **Avançado → Acessar Legado Intelligence → Permitir**.
5. De volta ao Playground, em **Step 2**, **Exchange authorization code for
   tokens** e copie o **Refresh token** (começa com `1//`).

Para conferir: em **Conta Google → Segurança → Apps vinculados** da conta
usada, passa a aparecer "Legado Intelligence". **Não remova esse app**: isso
revoga o refresh token.

O refresh token não expira por tempo (com o app "Em produção"), mas é
invalidado se o acesso for removido em Apps vinculados, em alguns casos de
troca de senha da conta Google, ou se o cliente OAuth for excluído; aí basta
repetir este passo e trocar a variável no Vercel.

## 6. Variáveis de ambiente no Vercel

Em **Vercel → projeto → Settings → Environment Variables**, cadastre como
**Secret**, para **Production** e **Preview** (valores sem aspas e sem
espaços):

| Variável | Valor |
| --- | --- |
| `GOOGLE_ADS_CLIENT_ID` | ID do cliente do passo 4 |
| `GOOGLE_ADS_CLIENT_SECRET` | chave secreta do passo 4 |
| `GOOGLE_ADS_REFRESH_TOKEN` | refresh token do passo 5 |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | ID da MCC (com ou sem traços); vazio se não usar MCC |
| `GOOGLE_ADS_API_VERSION` | opcional, padrão `v26`; troque quando o Google descontinuar a versão (a v26 vale até nov/2027) |

Uma `GOOGLE_ADS_DEVELOPER_TOKEN` antiga, se existir, é ignorada e pode ser
apagada.

Depois, faça um novo deploy (**Deployments → ⋯ → Redeploy**). Em
**Integrações** (visão da equipe), o cartão "Google Ads" passa para
"Credenciais configuradas".

## 7. Liberar as contas para cada cliente

1. Em **Usuários e acessos**, edite o cliente.
2. As contas do Google aparecem na mesma lista das contas da Meta, com o
   prefixo **"Google Ads ·"**. Marque as do cliente e salve. Uma conta recém
   vinculada à MCC aparece em até 5 minutos.
3. O cliente passa a ver os números dessas contas na Visão geral, em
   Campanhas e nos relatórios, ao lado dos da Meta. Quem tem só Google vê
   só o Google; o filtro **Plataforma** aparece para quem tem as duas.

O administrador geral vê todas as contas, sempre.

## Problemas comuns

| Mensagem | Causa provável |
| --- | --- |
| `o projeto do Google Cloud ainda está no nível de acesso de teste…` (`CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION`) | O projeto ainda está no nível Test. Peça o Explorer (passo 2.3). |
| `Acesso bloqueado: erro de autorização`, `Erro 401: invalid_client` no Playground | O ID do cliente foi colado errado (com aspas, espaço ou pela metade) ou o cliente acabou de ser criado: confira e espere alguns minutos. |
| `Não foi possível renovar o acesso ao Google Ads (OAuth 400: invalid_grant)` | Refresh token expirado/revogado. Confira se o app está "Em produção" (passo 3.2) e gere um novo (passo 5). |
| `a conta Google que gerou o refresh token não tem acesso…` (`USER_PERMISSION_DENIED`) | A conta não está vinculada à MCC informada, ou o usuário Google do passo 5 não tem acesso a ela. |
| Conta aparece no aviso "não pôde ser carregada" | Erro só naquela conta: os números das demais continuam corretos. Veja o log do Vercel para o detalhe. |

## Como Meta e Google aparecem juntos

Decidido com o Vitor (dez/2026):

- **Somados:** investimento, impressões, cliques, CTR, CPC e CPM. O
  orçamento do mês também soma o gasto nas duas.
- **Lado a lado, nunca somados:** "Conversa iniciada" (Meta) e
  "Conversões" (Google, as ações de conversão principais de cada conta),
  cada uma com o seu custo, calculado só sobre o investimento da própria
  plataforma. O bloco **Por plataforma** da Visão geral mostra as duas.
- **Só Meta:** alcance, frequência, públicos (idade, gênero, região),
  Facebook/Instagram, dispositivos, horários e as Análises estratégicas —
  marcados "(Meta)" quando há Google na tela.
- **O que mais trouxe contatos no Google (Visão geral):** as 10 pesquisas
  (o que as pessoas digitaram) e as 10 palavras-chave com mais conversões
  entre as campanhas na tela; sem conversão no período, as mais clicadas.
  Termos já negativados ficam de fora. Some quando as campanhas não são de
  Pesquisa (Performance Max não tem pesquisas).
- **Cliente só com Google:** sem campanha da Meta na tela, somem os blocos,
  indicadores, abas dos gráficos, colunas, listas (Conjuntos, Melhores
  anúncios), Análises estratégicas e relatórios que só a Meta preenche
  ("Público e distribuição", "Criativos e qualidade") — nada fica vazio.
  Os gráficos Evolução e Ranking ganham "Conversões (Google)".
- **Google em detalhe (Visão geral):** conversões por tipo de ação (quais
  ações de conversão da conta aconteceram, com o valor quando a conta
  registra valor), dispositivos, regiões (onde as pessoas estavam), dias
  da semana e melhores horários — marcados "(Google)". Seguem os mesmos
  filtros de campanha, objetivo e status. O bloco Por plataforma mostra
  também o valor de conversão e o ROAS do Google quando há valor.
- **Campanhas:** uma lista só, com as colunas Plataforma, "Conversões
  (Google)", "Custo por conversão (Google)" e "Parcela de impressões"
  (campanhas de Pesquisa; valor de conversão, ROAS e parcela perdida por
  orçamento/classificação ficam no seletor de colunas); o tipo da
  campanha do Google aparece como objetivo ("Google · Pesquisa",
  "Google · Performance Max"). Ao abrir uma campanha do Google aparecem
  as palavras-chave (com índice de qualidade), os termos de pesquisa (o
  que as pessoas digitaram), os grupos de anúncios e os anúncios — lidos
  do Google só nessa hora, nunca junto com o painel.
- **Relatórios:** "Meta + Google" abre o PDF com um resumo por plataforma
  e traz a parte da Meta e depois a do Google; "Só Meta" e "Só Google"
  trazem só uma. A parte do Google traz também conversões por tipo de
  ação, dispositivos, regiões e as 15 palavras-chave e os 15 termos de
  pesquisa de maior investimento. A planilha lista as linhas da Meta e
  depois as do Google, com a coluna Plataforma (e valor de conversão,
  ROAS e parcela de impressões do Google). A planilha "Palavras-chave e
  termos de pesquisa (Google)" traz a lista completa (até 200 de cada por
  conta, os de maior investimento).
- Os números do Google são reaproveitados por 15 minutos, como os da Meta
  (a lista de contas, por 5).

Ainda **não** incluem Google Ads: as Análises estratégicas e a mídia
sincronizada no CRM (Acompanhamento de clientes, que lê só a Meta). Nos
blocos de dispositivos, regiões e horários, o período anterior não é
comparado (só o atual).

Valores monetários são exibidos em R$: uma conta configurada em outra moeda
mostraria os números na moeda dela, mas com o símbolo R$.
