// Meta Ads + Google Ads together in the Legado Intelligence, on base +
// campaign fixtures, the fake Meta API and the fake Google Ads API in
// fake-graph.mjs. One dataset (/api/meta-ads/campaigns, ads-data.ts): Google
// rows in Meta's shapes, Google's conversions in their own field (never
// summed with Meta's conversations), each person seeing only the Google
// accounts their Intelligence access lists, Google failing without taking
// Meta down, an account that fails reported, Google answers reused for 15
// minutes; no developer token ever sent (retired 2026-09-09), the manager in
// login-customer-id. On the screen: no separate Google Ads tab, the Visão
// geral's "Por plataforma" block, the Plataforma filter, Google campaigns in
// the Campanhas list. Reports: Meta + Google (summary page, then Meta, then
// Google), Só Meta, Só Google — PDF and planilha. And the CRM's mídia do mês
// reading a client's Meta and Google accounts together (dez/2026).
// Google detalhado: conversions by action, conversion value/ROAS, Search
// impression share, devices, regions and hours with the dataset; one
// campaign's ad groups, keywords, search terms and ads only when it is opened
// (/api/google-ads/campaign/, scoped like the dataset); keywords and search
// terms in the PDF and in their own planilha — never read by the dashboard
// data itself. The Visão geral's "O que mais trouxe contatos no Google"
// (/api/google-ads/top-terms/: searches and keywords with the most
// conversions). A client with Google and no Meta campaign sees no empty Meta
// block, tab, column or report. Campanhas sorts every column, empty values
// last either way. Results by objective (objective-groups.ts): every Meta
// campaign read by what its ad sets optimize for, Meta's own result where
// there's no metric of ours (followers), each objective with its own result
// on the screen, the planilha and the PDF — never one mixed number.
import fs from "node:fs";
import path from "node:path";
import { BASE, FAKE_GRAPH_DIR, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

await sql(`UPDATE internal_users SET account_ids = '{act_111,gads_1111111111,gads_2222222222,gads_3333333333}' WHERE id = 'u-vitor'`);
await sql(`UPDATE internal_users SET account_ids = '{gads_2222222222}' WHERE id = 'u-joao'`);
await sql(`UPDATE internal_users SET account_ids = '{act_111}' WHERE id = 'u-maria'`);
await sql(`UPDATE internal_users SET role = 'administrador_geral' WHERE id = 'u-admin'`);

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao, ctx: joaoCtx } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing
const { api: admin, ctx: adminCtx } = await login(browser, "admin", { open: false }); // administrador geral
const D = (q = "") => `${BASE}/api/meta-ads/campaigns/?since=2026-11-01&until=2026-11-30${q}`;
const calls = () =>
  fs.existsSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"))
    ? fs.readFileSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
const isGoogle = (id) => id.startsWith("gads_");

// ---- Google unavailable: Meta still comes, the team is told why ----
const errorFile = path.join(FAKE_GRAPH_DIR, "gads-error");
fs.writeFileSync(errorFile, "1");
let r = await json(await vitor.get(D()));
ok(r.status === 200 && r.body.campaigns.some((c) => c.campaignId === "cmp-11"), `Google failing never takes the Meta numbers down (${r.status})`);
ok(/nível de acesso de teste/.test(r.body.googleError) && /Explorer/.test(r.body.googleError), `…and says the Cloud project is still at the Test level (${r.body.googleError})`);
ok(!r.body.accounts.some((a) => isGoogle(a.id)), "…with no Google account pretending to be there");
fs.rmSync(errorFile);

// ---- one dataset, both platforms ----
r = await json(await vitor.get(D()));
ok(r.status === 200 && !r.body.googleError, `loads (${r.status} ${JSON.stringify(r.body?.error ?? r.body?.googleError)})`);
ok(
  r.body.accounts.map((a) => a.id).join() === "act_111,gads_1111111111,gads_2222222222,gads_3333333333",
  "the Gestor's Meta account and his three Google accounts, in one list"
);
ok(r.body.accounts.find((a) => a.id === "gads_1111111111").name === "Google Ads · Alta Tensão Solar - Google", "Google accounts named as in Usuários e acessos");
ok(r.body.partialAccounts.some((a) => a.id === "gads_3333333333"), "the Google account Google refuses is reported as not loaded; the others still come");
const byId = Object.fromEntries(r.body.campaigns.map((c) => [c.campaignId, c]));
ok(byId["cmp-11"] && byId["gads_1101"] && byId["gads_1102"] && byId["gads_2201"], "Meta and Google campaigns together (both pages of the first Google account)");
const g11 = byId["gads_1101"];
ok(g11.spend === 1325.5 && g11.impressions === 88000 && g11.clicks === 4400 && g11.linkClicks === 4400, "Google cost in micros → R$; a Google click is a click to the destination (November = 11×)");
ok(g11.googleConversions === 220 && g11.conversations === null, "Google's conversions in their own field — never in Meta's conversations");
ok(byId["cmp-11"].googleConversions == null && byId["cmp-11"].conversations === 132, "…and Meta rows untouched");
ok(g11.objective === "GOOGLE_SEARCH" && byId["gads_1102"].objective === "GOOGLE_PERFORMANCE_MAX" && byId["gads_1102"].status === "PAUSED", "the Google campaign type as its objective; status");
ok(g11.accountName === "Google Ads · Alta Tensão Solar - Google", "each Google campaign carries its account");
const day = r.body.daily.filter((d) => d.accountId === "gads_1111111111");
ok(day.length === 2 && day.every((d) => d.spend === 1102.75 && d.googleConversions === 140.25), "Google's daily series next to Meta's (account total split over the period's first and last day)");

r = await json(await vitor.get(D("&compare=1")));
ok(
  r.body.comparison?.period?.since === "2026-10-01" &&
    r.body.comparison.campaigns.find((c) => c.campaignId === "gads_1101")?.spend === 1205 &&
    r.body.comparison.campaigns.some((c) => c.campaignId === "cmp-11"),
  "comparison with the same days a month earlier, both platforms (October = 10×)"
);

r = await json(await joao.get(D()));
ok(r.status === 200 && r.body.accounts.map((a) => a.id).join() === "gads_2222222222", "someone with only a Google account sees only it (Meta isn't even asked)");
ok(r.body.campaigns.length === 1 && r.body.campaigns[0].campaignId === "gads_2201", "…and only its campaign");
r = await json(await maria.get(D()));
ok(r.status === 200 && !r.body.accounts.some((a) => isGoogle(a.id)) && r.body.accounts.length === 1, "someone with only Meta sees no Google");
r = await json(await admin.get(D()));
ok(r.body.accounts.filter((a) => isGoogle(a.id)).length === 3 && r.body.accounts.some((a) => a.id === "act_222"), "the administrador geral sees every account, both platforms");
ok((await json(await browser.newContext().then((c) => c.request.get(D())))).status === 401, "no session, no data");
ok((await json(await vitor.get(`${BASE}/api/meta-ads/campaigns/?since=2026-11-01'--&until=2026-11-30`))).status === 400, "dates are validated before any query is built");
ok((await json(await vitor.get(`${BASE}/api/google-ads/campaigns/`))).status === 404, "the old Google-only route is gone");

// ---- what went to Google ----
let searches = calls();
ok(searches.length > 0 && searches.every((c) => c.developerToken === null), "the retired developer token is never sent, even with the old variable still set");
ok(searches.every((c) => c.loginCustomerId === "9750000000" && c.version === "v26"), "manager account (dashes removed) in login-customer-id; API v26");
ok(searches.some((c) => c.customer === "1111111111" && c.pageToken === "p2"), "second page asked with the page token");
// (3333333333 always fails: an error is never kept, so that one is asked again.)
const campaignQueries = () => calls().filter((c) => /FROM campaign\b/.test(c.query) && c.customer !== "3333333333").length;
const before = campaignQueries();
await vitor.get(D());
ok(campaignQueries() === before, "the same report asked again within 15 minutes is answered without asking Google");
ok(calls().filter((c) => /FROM customer_client/.test(c.query)).length <= 3, "the account list is reused for a while instead of asked on every load");

// ---- Google detalhado: with the dataset ----
const near = (a, b) => Math.abs(a - b) < 0.01;
r = await json(await vitor.get(D()));
const det = Object.fromEntries(r.body.campaigns.map((c) => [c.campaignId, c]));
ok(det["gads_1101"].googleConversionsValue === 6600 && det["gads_1102"].googleConversionsValue === 0, "conversion value per Google campaign (R$ 50 per form, Search only)");
ok(
  det["gads_1101"].searchImpressionShare === 62 && det["gads_1101"].searchBudgetLostImpressionShare === 18 && det["gads_1101"].searchRankLostImpressionShare === 20,
  "Search impression share and what was lost to budget and to rank, in %"
);
ok(det["gads_1102"].searchImpressionShare === null && det["cmp-11"].searchImpressionShare == null, "…only for Search campaigns (none for Performance Max or Meta)");
const gb = r.body.google;
const actionTotal = (name) => gb.conversionActions.filter((a) => a.actionName === name).reduce((t, a) => t + a.conversions, 0);
ok(
  near(actionTotal("Formulário de contato"), 188.1) && near(actionTotal("Clique no WhatsApp"), 125.4) && gb.conversionActions.every((a) => a.campaignId.startsWith("gads_")),
  "conversions by action, per campaign (60% form, 40% WhatsApp)"
);
ok(
  near(gb.devices.filter((d) => d.device === "MOBILE").reduce((t, d) => t + d.spend, 0), 1851.85) && gb.devices.every((d) => d.campaignId.startsWith("gads_")),
  "devices per campaign (70% of the spend on phones)"
);
ok(
  gb.regions.some((x) => x.region === "São Paulo") && gb.regions.some((x) => x.region === "Paraná") && !gb.regions.some((x) => /geoTargetConstants/.test(x.region)),
  "regions named (São Paulo, Paraná), never the raw Google id"
);
ok(
  gb.days.some((x) => x.dayOfWeek === "MONDAY") && gb.days.length === 9 && gb.hours.some((x) => x.hour === 10) && gb.hours.length === 9 && gb.hours.every((x) => x.dayOfWeek === undefined),
  "days of the week and hours of the day per campaign, kept apart (never a day × hour grid)"
);
ok(!r.body.campaigns.some((c) => c.campaignId === "gads_1101" && c.accountId !== "gads_1111111111"), "…each still under its own account");
r = await json(await joao.get(D()));
ok(
  r.body.google.devices.every((d) => d.accountId === "gads_2222222222") && r.body.google.conversionActions.every((a) => a.campaignId === "gads_2201"),
  "someone with one Google account gets that account's breakdowns only"
);
ok(
  !calls().some((c) => /FROM (keyword_view|search_term_view|ad_group_ad|ad_group)\b/.test(c.query)),
  "the dashboard never asks for keywords, search terms, ad groups or ads"
);

// ---- Google detalhado: one campaign, on demand ----
const DETAIL = (account, campaign, q = "since=2026-11-01&until=2026-11-30") => `${BASE}/api/google-ads/campaign/?account=${account}&campaign=${encodeURIComponent(campaign)}&${q}`;
r = await json(await vitor.get(DETAIL("gads_1111111111", "gads_1101")));
ok(r.status === 200 && r.body.detail.unavailable.length === 0, `campaign detail loads (${r.status} ${JSON.stringify(r.body?.error)})`);
const d1 = r.body.detail;
ok(d1.adGroups.map((x) => x.name).sort().join() === "Energia solar empresas,Energia solar residencial", "…its ad groups");
const kw = Object.fromEntries(d1.keywords.map((k) => [k.text, k]));
ok(kw["energia solar"].qualityScore === 8 && kw["energia solar"].matchType === "BROAD" && kw["instalação painel solar"].qualityScore === null, "…keywords with match type and quality score (none when Google has none)");
ok(near(kw["energia solar"].spend, 662.75) && d1.keywords.length === 3, "…with their own spend");
ok(d1.searchTerms.some((t) => t.term === "curso energia solar" && t.status === "EXCLUDED") && d1.searchTerms.length === 3, "…what people searched, and which terms are excluded");
ok(d1.ads.length === 1 && d1.ads[0].headlines[0] === "Energia Solar em Sorocaba" && d1.ads[0].finalUrl === "https://altatensaosolar.example/orcamento", "…and the ad: headlines, description, destination");
const detailQueries = calls().filter((c) => /FROM (keyword_view|search_term_view|ad_group_ad|ad_group)\b/.test(c.query));
ok(detailQueries.length === 4 && detailQueries.every((c) => c.customer === "1111111111" && /campaign\.id = 1101\b/.test(c.query)), "four reads, all for that one campaign");
await vitor.get(DETAIL("gads_1111111111", "gads_1101"));
ok(calls().filter((c) => /FROM (keyword_view|search_term_view|ad_group_ad|ad_group)\b/.test(c.query)).length === 4, "…opened again within 15 minutes: Google isn't asked again");
r = await json(await vitor.get(DETAIL("gads_1111111111", "gads_1102")));
ok(r.status === 200 && r.body.detail.keywords.length === 0 && r.body.detail.searchTerms.length === 0, "a Performance Max campaign: no keywords or search terms, no error");
ok((await json(await joao.get(DETAIL("gads_1111111111", "gads_1101")))).status === 404, "someone without that Google account gets nothing (404)");
ok((await json(await maria.get(DETAIL("gads_1111111111", "gads_1101")))).status === 404, "…nor someone with Meta only");
ok((await json(await browser.newContext().then((ctx) => ctx.request.get(DETAIL("gads_1111111111", "gads_1101"))))).status === 401, "no session, no detail");
const injected = await json(await vitor.get(DETAIL("gads_1111111111", "gads_1101 OR 1=1")));
ok(injected.status === 404 && !calls().some((c) => /OR 1=1/.test(c.query)), "a campaign id that isn't a number never reaches a query");
ok((await json(await vitor.get(DETAIL("gads_1111111111", "gads_1101", "since=2026-11-01'--&until=2026-11-30")))).status === 400, "dates are validated first");
ok((await json(await vitor.get(DETAIL("act_111", "cmp-11")))).status === 404, "a Meta campaign isn't read here");

// ---- O que mais trouxe contatos no Google ----
const TOP = (q) => `${BASE}/api/google-ads/top-terms/?since=2026-11-01&until=2026-11-30&${q}`;
r = await json(await vitor.get(TOP("accounts=gads_1111111111,gads_2222222222&campaigns=gads_1101,gads_1102,gads_2201")));
ok(r.status === 200 && r.body.topTerms.ranksByConversions === true, `top searches and keywords load (${r.status} ${JSON.stringify(r.body?.error)})`);
const top = r.body.topTerms;
ok(
  top.searchTerms.map((t) => t.text).join() === "energia solar sorocaba,quanto custa placa solar" && near(top.searchTerms[0].conversions, 99),
  "searches ranked by conversions — the excluded one left out"
);
ok(top.keywords.map((t) => t.text).join() === "energia solar,instalação painel solar,placa solar preço" && top.keywords[0].detail === "BROAD", "keywords ranked by conversions, with match type");
r = await json(await vitor.get(TOP("accounts=gads_1111111111,gads_2222222222&campaigns=gads_2201")));
ok(r.status === 200 && r.body.topTerms.searchTerms.length === 0 && r.body.topTerms.keywords.length === 0, "only the campaigns on screen count");
r = await json(await joao.get(TOP("accounts=gads_1111111111&campaigns=gads_1101")));
ok(r.status === 200 && r.body.topTerms.searchTerms.length === 0 && r.body.topTerms.keywords.length === 0, "an account outside the person's access is never read for them");
ok((await json(await vitor.get(TOP("accounts=gads_1111111111&campaigns=gads_1101%20OR%201=1")))).status === 400, "a campaign id that isn't one is refused");
ok((await json(await vitor.get(`${BASE}/api/google-ads/top-terms/?since=2026-11-01'--&until=2026-11-30&accounts=gads_1111111111`))).status === 400, "dates validated first");
ok((await json(await browser.newContext().then((ctx) => ctx.request.get(TOP("accounts=gads_1111111111"))))).status === 401, "no session, nothing");

// ---- Usuários e acessos ----
const adminPage = await (await admin.get(`${BASE}/intelligence/admin/`)).text();
ok(adminPage.includes("Google Ads · Alta Tensão Solar - Google") && adminPage.includes("Google Ads · Conta Google sem acesso"), "Google accounts offered in Usuários e acessos, prefixed");

// ---- on the screen ----
const errors = [];
const { ctx: shotCtx } = await login(browser, "vitor", { open: false });
const g = await shotCtx.newPage();
g.setDefaultTimeout(60_000);
g.on("pageerror", (e) => errors.push(e.message));
await g.goto(`${BASE}/intelligence/`);
const nav = g.getByRole("navigation", { name: "Navegação principal" });
await nav.waitFor();
ok((await nav.getByRole("button", { name: /Google Ads/ }).count()) === 0, "no separate Google Ads tab any more");
const split = g.getByRole("group", { name: "Por plataforma" });
await split.waitFor();
ok(
  (await split.getByRole("region", { name: "Meta Ads" }).isVisible()) && (await split.getByRole("region", { name: "Google Ads" }).isVisible()),
  "Visão geral: Meta and Google side by side"
);
ok(await split.getByRole("region", { name: "Google Ads" }).getByText("Conversões", { exact: true }).isVisible(), "…Google's result named as conversions");
ok(await g.getByText("Conversões (Google)").first().isVisible(), "a Conversões (Google) indicator next to the others");
ok(await g.getByText("Conversa iniciada (Meta)").first().isVisible(), "Meta's conversations marked as Meta");
ok(await g.getByText("Público por idade (Meta)").first().isVisible(), "Meta-only audience blocks say so");
await g.getByText("Custo/Conversão (Google)").first().waitFor();
ok(
  (await g.getByText("R$ 12,54").count()) >= 2,
  "Meta's cost per conversation divides Meta's spend only (R$ 150,50 ÷ 12), in its indicator and in the Por plataforma block"
);
const action = g.getByRole("region", { name: "Conversões por tipo de ação (Google)" });
await action.waitFor();
ok(await action.getByText("Formulário de contato").isVisible(), "Visão geral: Google's conversions by action");
ok(await g.getByRole("region", { name: "Dispositivos (Google)" }).getByText("Celular").isVisible(), "…devices");
ok(await g.getByRole("region", { name: "Regiões (Google)" }).getByText("São Paulo").isVisible(), "…regions");
ok(await g.getByRole("region", { name: "Melhores horários (Google)" }).getByText("10h").isVisible(), "…best hours");
ok(await split.getByRole("region", { name: "Google Ads" }).getByText("2,87x").isVisible(), "Por plataforma: Google's ROAS (R$ 7.590 ÷ R$ 2.645,50)");
const topBlock = g.getByRole("region", { name: "O que mais trouxe contatos no Google" });
await topBlock.getByText("energia solar sorocaba").waitFor();
ok((await topBlock.getByText("99 conversões").isVisible()) && (await topBlock.getByText("curso energia solar").count()) === 0, "Visão geral: the searches that brought the most contacts");
ok(await topBlock.getByRole("region", { name: "Palavras-chave" }).getByText("energia solar", { exact: true }).isVisible(), "…and the keywords");
ok((await g.getByText("Público por idade (Meta)").count()) === 1, "with Meta campaigns too, Meta's blocks stay");
ok(
  (await g.getByRole("group", { name: "Objetivo: Mensagens" }).getByText("12 conversas iniciadas").isVisible()) &&
    (await g.getByRole("group", { name: "Objetivo: Tráfego" }).getByText("80 cliques no link").isVisible()) &&
    (await g.getByRole("group", { name: "Objetivo: Google Ads" }).getByText("313,5 conversões").isVisible()),
  "Resultados por objetivo: each objective with its own result, in its own words"
);
await shot(g, "intelligence-meta-google-visao-geral");
await action.scrollIntoViewIfNeeded();
await shot(g, "intelligence-google-detalhado-visao-geral");

await g.getByLabel("Plataforma", { exact: true }).selectOption("google");
await split.waitFor({ state: "detached" });
ok((await g.getByText("Conversa iniciada (Meta)").count()) === 0 && (await g.getByText("Conversões (Google)").first().isVisible()), "Só Google: Meta-only indicators step aside");
await g.getByLabel("Plataforma", { exact: true }).selectOption("all");
await split.waitFor();

// One client chosen: Campanha / Objetivo / Conjunto offer only what that client has (asked by Vitor, dez/2026).
const optionTexts = async (pill) => {
  await g.getByRole("button", { name: pill, exact: true }).click();
  const texts = (await g.getByRole("listbox").getByRole("option").allInnerTexts()).map((t) => t.trim());
  await g.getByRole("button", { name: pill, exact: true }).click();
  return texts;
};
let campaignsOffered = await optionTexts("Campanha");
ok(campaignsOffered.includes("Mensagens Odonto") && campaignsOffered.includes("Pesquisa Energia Solar"), "every client: every campaign offered");
await g.getByRole("button", { name: "Todos os clientes", exact: true }).click();
await g.getByRole("listbox").getByRole("button", { name: "Desmarcar todos" }).click();
await g.getByRole("listbox").getByRole("option", { name: "Ribeiro Odonto - Meta" }).click();
await g.getByRole("button", { name: "Ribeiro Odonto - Meta", exact: true }).click();
campaignsOffered = await optionTexts("Campanha");
ok(campaignsOffered.join() === "Mensagens Odonto,Tráfego site", `one client: only its campaigns (${campaignsOffered.join(" | ")})`);
const objectivesOffered = await optionTexts("Objetivo");
ok(objectivesOffered.length === 2 && !objectivesOffered.some((t) => /Google/.test(t)), `…only its objectives (${objectivesOffered.join(" | ")})`);
await g.getByRole("button", { name: "Campanha", exact: true }).click();
await g.getByRole("listbox").getByRole("option", { name: "Tráfego site" }).click();
await g.getByRole("button", { name: "Mensagens Odonto", exact: true }).click();
ok(await g.getByText("Campanha: Mensagens Odonto").isVisible(), "narrowing within the client: the chip names what's left");
await shot(g, "intelligence-filtro-um-cliente");
await g.getByRole("button", { name: "Limpar filtros" }).click();
await g.getByRole("button", { name: "Todos os clientes", exact: true }).waitFor();
campaignsOffered = await optionTexts("Campanha");
ok(campaignsOffered.includes("Pesquisa Energia Solar") && (await g.getByText("Campanha: Mensagens Odonto").count()) === 0, "Limpar filtros: every client and every campaign again");

// Números mais frescos (dez/2026): "Atualizar" asks again quietly and says when.
const freshness = g.getByRole("status", { name: "Atualização dos números" });
await freshness.getByRole("button", { name: "Atualizar" }).click();
await freshness.getByText(/Números atualizados às \d{2}:\d{2}/).waitFor();
ok(await g.getByRole("button", { name: "Todos os clientes", exact: true }).isEnabled(), "Atualizar: the numbers come again, with the time, and the filters stay usable");

await nav.getByRole("button", { name: /Campanhas/ }).click();
await g.getByText("Pesquisa Energia Solar").first().waitFor();
ok(await g.getByRole("columnheader", { name: /Plataforma/ }).first().isVisible(), "Campanhas: one list with a Plataforma column");
ok(await g.getByText("Mensagens Odonto").first().isVisible(), "…Meta's campaigns in the same list");
ok(await g.getByText("60,5 conversões").first().isVisible(), "…a Google campaign's result read as conversões (fractional kept)");
ok((await g.getByRole("columnheader", { name: /Parcela de impressões/ }).first().isVisible()) && (await g.getByText("62,0%").first().isVisible()), "…with the Search impression share");
await shot(g, "intelligence-meta-google-campanhas");
await g.getByText("Pesquisa Energia Solar").first().click();
const panel = g.getByRole("dialog", { name: "Pesquisa Energia Solar" });
await panel.waitFor();
await panel.getByRole("tab", { name: /Palavras-chave/ }).waitFor();
ok(await panel.getByRole("tab", { name: /Palavras-chave/ }).getAttribute("aria-selected") === "true", "a Google campaign opens on its keywords");
ok((await panel.getByText("energia solar", { exact: true }).isVisible()) && (await panel.getByText("8/10").isVisible()), "…with the quality score");
await shot(g, "intelligence-google-campanha-palavras-chave");
await panel.getByRole("tab", { name: /Termos de pesquisa/ }).click();
ok((await panel.getByText("energia solar sorocaba").isVisible()) && (await panel.getByText("Negativado").isVisible()), "…what people searched");
await panel.getByRole("tab", { name: /Anúncios/ }).click();
ok(await panel.getByText(/Energia Solar em Sorocaba/).isVisible(), "…and the ad");
await shot(g, "intelligence-google-campanha-anuncios");
await panel.getByRole("button", { name: "Fechar", exact: true }).click();

// Sorting: empty values ("—") stay last whichever way.
const campaignTable = g.locator("table").filter({ has: g.getByRole("columnheader", { name: /Plataforma/ }) });
const firstCells = async () => (await campaignTable.locator("tbody > tr > td:first-child").allInnerTexts()).map((t) => t.trim());
await campaignTable.getByRole("button", { name: "Ordenar ou filtrar Conversões (Google)" }).click();
await g.getByRole("button", { name: "Maior → menor" }).click();
let order = await firstCells();
ok(order[0] === "Pesquisa Energia Solar" && order.slice(-2).every((n) => /Odonto|Tráfego/.test(n)), `Campanhas: sorted by Google conversions, highest first, Meta rows last (${order.join(" / ")})`);
await campaignTable.getByRole("button", { name: "Ordenar ou filtrar Conversões (Google)" }).click();
await g.getByRole("button", { name: "Menor → maior" }).click();
order = await firstCells();
ok(order[0] === "Pesquisa Clínica" && order.slice(-2).every((n) => /Odonto|Tráfego/.test(n)), `…lowest first, and the rows without it still last (${order.join(" / ")})`);
await campaignTable.getByRole("columnheader", { name: /Investimento/ }).first().getByRole("button", { name: "Investimento", exact: true }).click();
order = await firstCells();
ok(order[0] === "Pesquisa Energia Solar" && (await campaignTable.getByRole("columnheader", { name: /Investimento/ }).first().getAttribute("aria-sort")) === "descending", "…a click on the header sorts too");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

// ---- a client with Google and no Meta campaign ----
// (Same session as joao's API calls above: the login rate limit allows only so many in a row.)
const j = await joaoCtx.newPage();
j.setDefaultTimeout(60_000);
const joaoErrors = [];
j.on("pageerror", (e) => joaoErrors.push(e.message));
const joaoTopTerms = j.waitForResponse((res) => res.url().includes("/api/google-ads/top-terms/"));
await j.goto(`${BASE}/intelligence/`);
await j.getByText("Conversões (Google)").first().waitFor();
await joaoTopTerms;
ok((await j.getByText(/Público por idade|Público por gênero|Distribuição por plataforma|Melhores horários do período/).count()) === 0, "Google only: no empty Meta audience, distribution or hours blocks");
ok((await j.getByText(/^(Conversa iniciada|Formulários preenchidos|Alcance|Cliques no link)/).count()) === 0, "…no Meta indicators or chart tabs");
const evolution = j.getByRole("group", { name: "Selecionar métrica", exact: true });
ok(await evolution.getByRole("button", { name: "Conversões (Google)" }).isVisible(), "…and Google's conversions as a line in Evolução");
await j.getByRole("region", { name: "O que mais trouxe contatos no Google" }).waitFor({ state: "detached" });
ok((await j.getByRole("region", { name: "O que mais trouxe contatos no Google" }).count()) === 0, "a campaign with no searches (like Performance Max) shows no empty searches block");
ok(await j.getByRole("region", { name: "Dispositivos (Google)" }).isVisible(), "…while Google's own blocks stay");
await shot(j, "intelligence-so-google-visao-geral");
await j.getByRole("navigation", { name: "Navegação principal" }).getByRole("button", { name: /Campanhas/ }).click();
await j.getByText("Pesquisa Clínica").first().waitFor();
ok((await j.getByRole("columnheader", { name: /Conversa iniciada|Formulários preenchidos|Alcance|Cliques no link/ }).count()) === 0, "Campanhas: no Meta-only columns");
ok((await j.getByText(/^Conjuntos|^Melhores anúncios/).count()) === 0, "…no empty ad set and ad lists");
ok(joaoErrors.length === 0, `no page errors (${joaoErrors.join(" | ")})`);

// ---- reports: Meta + Google, Só Meta, Só Google ----
const filters = (platforms) => ({
  period: { kind: "custom", range: { since: "2026-11-01", until: "2026-11-30" } },
  compare: true,
  accountIds: ["act_111", "gads_1111111111", "gads_2222222222"],
  campaignIds: null,
  adSetIds: null,
  objectiveIds: null,
  statusIds: null,
  platforms,
});
const pdf = async (platforms, reportVersion = "tecnico") => {
  const res = await admin.post(`${BASE}/api/analise/reports/pdf/`, { data: { title: "Relatório", filters: filters(platforms), reportType: "detailed", reportVersion } });
  const buf = res.ok() ? await res.body() : null;
  if (buf && process.env.CRM_TEST_SHOTS) fs.writeFileSync(path.join(process.env.CRM_TEST_SHOTS, `relatorio-${platforms}-${reportVersion}.pdf`), buf);
  const pages = buf ? (buf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length : 0;
  return { status: res.status(), type: res.headers()["content-type"], pages };
};
const both = await pdf("all");
const onlyMeta = await pdf("meta");
const onlyGoogle = await pdf("google");
ok(both.status === 200 && both.type === "application/pdf" && onlyMeta.status === 200 && onlyGoogle.status === 200, `PDF in the three choices (${both.status}/${onlyMeta.status}/${onlyGoogle.status})`);
ok(both.pages > onlyMeta.pages && both.pages > onlyGoogle.pages && onlyGoogle.pages >= 2, `Meta + Google is the longest: summary, Meta, Google (${both.pages} vs ${onlyMeta.pages} and ${onlyGoogle.pages} pages)`);
const simple = await pdf("all", "simplificado");
ok(simple.status === 200 && simple.pages > 2, "…the Simplificado version too");
const termReads = () => calls().filter((c) => /FROM (keyword_view|search_term_view)\b/.test(c.query) && !/campaign\.id =/.test(c.query));
ok(termReads().some((c) => c.customer === "1111111111") && termReads().some((c) => c.customer === "2222222222"), "the PDF's Google part reads the top keywords and search terms of the report's accounts");
// A Só Meta report for a month nothing has read yet: Google isn't asked at all.
const october = { ...filters("meta"), period: { kind: "custom", range: { since: "2026-10-01", until: "2026-10-31" } } };
const metaOnly = await admin.post(`${BASE}/api/analise/reports/pdf/`, { data: { title: "Relatório", filters: october, reportType: "detailed", reportVersion: "tecnico" } });
ok(metaOnly.status() === 200 && !calls().some((c) => /2026-10-01/.test(c.query) && /FROM (keyword_view|search_term_view)\b/.test(c.query)), "…and a Só Meta report doesn't");

const csv = async (kind, platforms) => {
  const res = await admin.post(`${BASE}/api/analise/reports/csv/`, { data: { kind, filters: filters(platforms) } });
  return { status: res.status(), text: await res.text() };
};
let c = await csv("campaigns", "all");
let lines = c.text.split("\n");
const header = lines[0].split(";");
ok(c.status === 200 && header.includes("Plataforma") && header.includes("Conversões (Google)") && header.includes("Custo por conversão (Google)"), "planilha: Plataforma and Google's own result columns");
const platformCol = header.indexOf("Plataforma");
const rowPlatforms = lines.slice(1).map((l) => l.split(";")[platformCol]);
ok(rowPlatforms.lastIndexOf("Meta Ads") < rowPlatforms.indexOf("Google Ads") && rowPlatforms.includes("Meta Ads"), "…Meta's rows first, then Google's");
const googleRow = lines.find((l) => l.includes("Pesquisa Energia Solar")).split(";");
ok(googleRow[header.indexOf("Conversões (Google)")] === "220" && googleRow[header.indexOf("Conversa iniciada")] === "—", "…a Google row's conversions in Google's column, a dash in Meta's");
c = await csv("campaigns", "meta");
ok(c.status === 200 && !c.text.includes("Google Ads") && !c.text.split("\n")[0].includes("Plataforma"), "Só Meta: no Google row, no Plataforma column");
c = await csv("campaigns", "google");
ok(c.status === 200 && !c.text.includes("Mensagens Odonto") && c.text.includes("Pesquisa Energia Solar"), "Só Google: only Google's campaigns");
c = await csv("account-summary", "all");
lines = c.text.split("\n");
ok(lines[0].split(";")[1] === "Plataforma" && lines[1].includes("Meta Ads") && lines[lines.length - 1].includes("Google Ads"), "resumo por conta: Meta's accounts, then Google's");
// (A cell with a comma comes in quotes.)
const cells = (l) => l.split(";").map((x) => x.replace(/^"(.*)"$/, "$1"));
c = await csv("campaigns", "google");
lines = c.text.split("\n");
let h = cells(lines[0]);
let row = cells(lines.find((l) => l.includes("Pesquisa Energia Solar")));
ok(row[h.indexOf("Valor de conversão (Google)")].replace(/\s/g, " ") === "R$ 6.600,00" && row[h.indexOf("ROAS (Google)")] === "4,98x", "planilha: Google's conversion value and ROAS");
ok(row[h.indexOf("Parcela de impressões (Google, Pesquisa)")] === "62,00%" && cells(lines.find((l) => l.includes("Performance Max Solar")))[h.indexOf("Parcela de impressões (Google, Pesquisa)")] === "—", "…and the Search impression share (a dash for Performance Max)");

c = await csv("google-terms", "all");
lines = c.text.replace(/^\uFEFF/, "").split("\n");
h = cells(lines[0]);
ok(c.status === 200 && h[0] === "Tipo" && h.includes("Índice de qualidade") && h.includes("Conversões (Google)"), "planilha de palavras-chave e termos de pesquisa");
row = cells(lines.find((l) => l.startsWith("Palavra-chave;energia solar;")));
ok(row[h.indexOf("Correspondência / situação")] === "Ampla" && row[h.indexOf("Índice de qualidade")] === "8/10" && row[h.indexOf("Campanha")] === "Pesquisa Energia Solar", "…keywords with match type, quality score and campaign");
ok(lines.some((l) => l.startsWith("Termo de pesquisa;curso energia solar;Negativado;")), "…and the search terms, excluded ones marked");
ok(lines.filter((l) => l.startsWith("Palavra-chave;")).length === 3 && lines.filter((l) => l.startsWith("Termo de pesquisa;")).length === 3, "…every one, keywords first");
c = await csv("google-terms", "meta");
ok(c.status === 400 && /não tem campanhas do Google Ads/.test(c.text), "Só Meta: the Google sheet says there's nothing to read");

// ---- results by objective ----
// August: the fake's followers and brand awareness campaigns deliver then
// (fake-graph.mjs). August = 8×.
r = await json(await admin.get(`${BASE}/api/meta-ads/campaigns/?since=2026-08-01&until=2026-08-31`));
const aug = Object.fromEntries(r.body.campaigns.map((c) => [c.campaignId, c]));
ok(
  aug["cmp-11"]?.optimizationGoal === "CONVERSATIONS" && aug["cmp-13"]?.optimizationGoal === "PROFILE_AND_PAGE_ENGAGEMENT" && aug["cmp-22"]?.optimizationGoal === "REACH",
  "each Meta campaign carries what its ad sets optimize for"
);
ok(aug["cmp-13"].nativeResult?.value === 320 && /follow/.test(aug["cmp-13"].nativeResult.indicator) && aug["cmp-11"].nativeResult == null, "…and Meta's own result where Meta sends one (320 followers)");
const augFilters = { ...filters("meta"), accountIds: ["act_111", "act_222"], period: { kind: "custom", range: { since: "2026-08-01", until: "2026-08-31" } } };
const augCsv = await admin.post(`${BASE}/api/analise/reports/csv/`, { data: { kind: "campaigns", filters: augFilters } });
lines = (await augCsv.text()).replace(/^\uFEFF/, "").split("\n");
h = cells(lines[0]);
const byName = (name) => cells(lines.find((l) => l.startsWith(`${name};`)));
const resultOf = (name) => [byName(name)[h.indexOf("Finalidade")], byName(name)[h.indexOf("Resultado")], byName(name)[h.indexOf("Custo por resultado")]];
ok(augCsv.status() === 200 && h.includes("Finalidade") && h.includes("Resultado") && h.includes("Custo por resultado"), "planilha: what each campaign was for, its result and cost per result");
ok(resultOf("Mensagens Odonto")[0] === "Mensagens" && resultOf("Mensagens Odonto")[1] === "96 conversas iniciadas", "…messages: conversations");
ok(resultOf("Seguidores Instagram")[0] === "Seguidores e perfil" && resultOf("Seguidores Instagram")[1] === "320 seguidores", "…an Engajamento campaign optimized for the profile: followers, never conversations");
ok(resultOf("Reconhecimento Sol")[0] === "Reconhecimento de marca" && resultOf("Reconhecimento Sol")[1] === "64.000 pessoas alcançadas" && /por mil pessoas/.test(resultOf("Reconhecimento Sol")[2]), "…brand awareness: people reached, cost per thousand");
ok(resultOf("Tráfego site")[1] === "640 cliques no link" && resultOf("Cadastros Sol")[1] === "Não disponível", "…traffic: link clicks; leads Meta didn't report: not available, never another number");
const augPdf = async (reportVersion, campaignIds = null) => {
  const res = await admin.post(`${BASE}/api/analise/reports/pdf/`, { data: { title: "Relatório", filters: { ...augFilters, campaignIds }, reportType: "detailed", reportVersion } });
  const buf = res.ok() ? await res.body() : null;
  if (buf && process.env.CRM_TEST_SHOTS) fs.writeFileSync(path.join(process.env.CRM_TEST_SHOTS, `relatorio-objetivos-${reportVersion}${campaignIds ? "-um" : ""}.pdf`), buf);
  return { status: res.status(), pages: buf ? (buf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length : 0 };
};
const mixedPdf = await augPdf("tecnico");
const singlePdf = await augPdf("tecnico", ["cmp-11"]);
ok(mixedPdf.status === 200 && singlePdf.status === 200 && mixedPdf.pages > singlePdf.pages, `PDF with several objectives: results by objective and one part per objective (${mixedPdf.pages} vs ${singlePdf.pages} pages)`);
ok((await augPdf("simplificado")).status === 200, "…the Simplificado version too");

// ---- the CRM's mídia do mês: Meta and Google together ----
await sql(
  `INSERT INTO client_access (id, slug, label, account_ids) VALUES
   ('ca-gads', 'so-google', 'Só Google', '{gads_1111111111}'),
   ('ca-both', 'meta-e-google', 'Meta e Google', '{act_111,gads_1111111111}')`
);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-g', 'Só Google', 'so google', 'u-vitor'), ('co-b', 'Meta e Google', 'meta e google', 'u-vitor')`);
const newClient = async (companyId) => (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId, status: "ativo" } }))).body.id;
const onlyGoogleClient = await newClient("co-g");
const bothClient = await newClient("co-b");
const link = async (id, clientAccessId) => json(await vitor.put(`${BASE}/api/crm/clients/${id}/media/`, { data: { clientAccessId } }));
const sync = async (id) => json(await vitor.post(`${BASE}/api/crm/clients/${id}/media/`, { data: { month: "2026-10" } }));
ok((await link(onlyGoogleClient, "ca-gads")).status === 200 && (await link(bothClient, "ca-both")).status === 200, "both linked to their Intelligence clients");
const octoberAll = (await json(await vitor.get(`${BASE}/api/meta-ads/campaigns/?since=2026-10-01&until=2026-10-31`))).body;
const spendOf = (ids) => octoberAll.campaigns.filter((c) => ids.includes(c.accountId)).reduce((sum, c) => sum + c.spend, 0);
r = await sync(onlyGoogleClient);
ok(r.status === 200 && Math.abs(r.body.media.latest.totals.spend - spendOf(["gads_1111111111"])) < 0.005, `a client with only Google accounts reads its Google numbers (${r.status} ${r.body?.error ?? r.body?.media?.latest?.totals?.spend})`);
ok(r.body.media.latest.source === "Meta e Google Ads (Legado Intelligence)" && r.body.media.latest.totals.objectives.length > 0, "…with its results by objective");
r = await sync(bothClient);
ok(r.status === 200, `a client with both reads Meta and Google (${r.status} ${JSON.stringify(r.body?.error)})`);
ok(
  Math.abs(r.body.media.latest.totals.spend - spendOf(["act_111", "gads_1111111111"])) < 0.005 &&
    r.body.media.latest.campaigns.some((c) => c.accountName && /Google|gads/i.test(`${c.accountName} ${c.id}`)) &&
    r.body.media.latest.missingAccounts.length === 0,
  "…the same investment as the Intelligence for both accounts, the Google campaigns listed, nothing missing"
);
ok(
  (await sql(`SELECT array_to_string(account_ids, ',') FROM crm_media_syncs WHERE client_access_id = 'ca-both'`)) === "act_111,gads_1111111111",
  "the reading keeps both accounts"
);

// ---- Formulários preenchidos, apart from the conversations (asked by Vitor, dez/2026) ----
// September, Clínica Sol: "Cadastros Sol" (a lead campaign) started 27 conversations and brought 9 site forms
// (Meta's "Resultados", a custom conversion — Meta's "lead" action says 5); R$ 270 invested.
const sepFilters = { ...filters("meta"), accountIds: ["act_222"], period: { kind: "custom", range: { since: "2026-09-01", until: "2026-09-30" } } };
const sepCsv = async (kind) => {
  const res = await admin.post(`${BASE}/api/analise/reports/csv/`, { data: { kind, filters: sepFilters } });
  return (await res.text()).replace(/^\uFEFF/, "").split("\n").map(cells);
};
let sep = await sepCsv("campaigns");
let sh = sep[0];
let sol = sep.find((l) => l[0] === "Cadastros Sol");
ok(
  sh.includes("Formulários preenchidos") && sh.includes("Custo por formulário") && sol[sh.indexOf("Formulários preenchidos")] === "9" && sol[sh.indexOf("Conversa iniciada")] === "27",
  `planilha: forms in their own column, apart from the conversations (${sh.join("|")} / ${sol?.join("|")})`
);
ok(sol[sh.indexOf("Custo por formulário")].replace(/\s/g, " ") === "R$ 30,00", "…and their cost (R$ 270 ÷ 9)");
sep = await sepCsv("account-summary");
sh = sep[0];
ok(sep[1][sh.indexOf("Formulários preenchidos")] === "9", "…in the resumo por conta too");
const sepPdf = async (reportVersion) =>
  (await admin.post(`${BASE}/api/analise/reports/pdf/`, { data: { title: "Relatório", filters: sepFilters, reportType: "detailed", reportVersion } })).status();
ok((await sepPdf("tecnico")) === 200 && (await sepPdf("simplificado")) === 200, "PDF with forms leading (Técnico and Simplificado)");
{
  const formsCtx = adminCtx;
  await formsCtx.addInitScript((saved) => localStorage.setItem("legado-analise-filters-v1", saved), JSON.stringify({ ...sepFilters, accountFilter: ["act_222"], campaignFilter: null, adSetFilter: null, objectiveFilter: null, statusFilter: null, platformFilter: "meta", compare: false }));
  const fp = await formsCtx.newPage();
  fp.setDefaultTimeout(60_000);
  const formsErrors = [];
  fp.on("pageerror", (e) => formsErrors.push(e.message));
  await fp.goto(`${BASE}/intelligence/`);
  // A KPI card: the box around its "O que é …" button.
  const card = (label) => fp.getByRole("button", { name: `O que é ${label}`, exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
  await card("Formulários preenchidos").getByText("9", { exact: true }).waitFor();
  ok(await card("Custo/Formulário").getByText("R$ 30,00").isVisible(), "Visão geral: Formulários preenchidos 9 and Custo/Formulário R$ 30,00");
  ok(await card("Conversa iniciada").getByText("27", { exact: true }).isVisible(), "…and the conversations apart (27)");
  await shot(fp, "intelligence-formularios-visao-geral");
  await fp.getByRole("navigation", { name: "Navegação principal" }).getByRole("button", { name: /Campanhas/ }).click();
  await fp.getByRole("columnheader", { name: /Formulários preenchidos/ }).waitFor();
  ok(await fp.getByRole("columnheader", { name: /Custo por formulário/ }).isVisible(), "Campanhas: Formulários preenchidos and Custo por formulário columns");
  await shot(fp, "intelligence-formularios-campanhas");
  ok(formsErrors.length === 0, `no page errors (${formsErrors.join(" | ")})`);
}

await browser.close();
await closeDb();
console.log("GOOGLE ADS PASSED");
