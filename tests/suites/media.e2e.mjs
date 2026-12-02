// Fase 7 · entrega 1 and "mídia já preenchida" (dez/2026) in the browser, on
// base + campaign fixtures and the fake Meta Ads: an active client with the
// same name as a Legado Intelligence client is linked to it by itself
// (espelhamento automático) and the month's numbers show up by themselves — results by objective, investment,
// reach, the source — for this month and October (no button), the campaigns,
// "Atualizar agora"; Clientes ativos shows "Investimento no mês" and
// "Resultado"; the link in the client's history; Marketing sees the numbers
// without money and can't update; phone and dark theme.
import { BASE, go, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

await sql(`INSERT INTO client_access (id, slug, label, account_ids) VALUES ('ca-rib', 'ribeiro', 'Ribeiro Odonto', '{act_111}'), ('ca-sol', 'sol', 'Clínica Sol', '{act_222}')`);
await sql(`UPDATE internal_users SET account_ids = '{act_111,act_222}' WHERE id IN ('u-vitor', 'u-maria')`);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-rib', 'Ribeiro Odonto', 'ribeiro odonto', 'u-vitor')`);
// Only Ribeiro Odonto here: Clínica Sol is mirrored by itself (another suite covers it) — keep it out of the way.
await sql(`UPDATE client_access SET revoked_at = now() WHERE id = 'ca-sol'`);
const month = await sql(`SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')`);
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const label = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
// Intl puts non-breaking spaces in money and numbers; compare with plain spaces.
const norm = (t) => t.replace(/\s+/g, " ");
const brl = (v) => norm(new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v));
const f = Number(month.slice(5, 7)); // the fake Meta scales its numbers with the month

const browser = await launchBrowser();
const errors = [];
const { page: g, api } = await login(browser, "vitor", { errors });
ok((await api.post(`${BASE}/api/crm/clients/`, { data: { companyId: "co-rib", status: "ativo", startedOn: "2026-09-01" } })).ok(), "client created");

async function openMedia(page) {
  await go(page, "Clientes ativos");
  await page.getByRole("table", { name: "Clientes ativos" }).getByRole("button", { name: "Ribeiro Odonto" }).click();
  const panel = page.getByRole("dialog", { name: "Cliente Ribeiro Odonto" });
  await panel.getByRole("tab", { name: "Cliente" }).click();
  return { panel, media: panel.getByRole("region", { name: "Mídia do mês" }) };
}

// ---- linked by itself (same name), the numbers come by themselves ----
const { panel, media } = await openMedia(g);
await media.getByText(/Cliente no Intelligence: Ribeiro Odonto · 1 conta de anúncio/).waitFor();
ok(true, "Ribeiro Odonto was linked to its Intelligence client by itself (same name)");
ok(await media.getByRole("button", { name: "Trocar" }).isVisible(), "the Gestor can still change the link");

const numbers = media.getByRole("list", { name: `Números de ${label(month)}` });
await numbers.waitFor();
const tile = async (name) => (await numbers.getByRole("listitem").filter({ hasText: name }).first().innerText()).replace(/\s+/g, " ");
ok((await tile("Investimento")).includes(brl(150 * f + 0.5)), `this month's investimento, without pressing anything: ${await tile("Investimento")}`);
ok((await tile("Impressões")).includes(new Intl.NumberFormat("pt-BR").format(15000 * f)) && (await tile("CTR")).includes("2,00%") && (await tile("Alcance")).length > 0, "alcance, impressões and CTR");
const results = media.getByRole("list", { name: `Resultados de ${label(month)}` });
ok(/\d+ conversas iniciadas/.test(await results.innerText()) && norm(await results.innerText()).includes("Custo por conversa R$"), "the results by objective, with the cost per result");
ok(await media.getByText(/Fonte: Meta e Google Ads \(Legado Intelligence\) · Ribeiro Odonto .* atualizado automaticamente/).isVisible(), "the source is named; read automatically");

// ---- October ----
await panel.getByLabel("Mês do cliente").selectOption("2026-10");
const oct = media.getByRole("list", { name: "Números de outubro de 2026" });
await oct.waitFor();
ok(norm(await oct.innerText()).includes(brl(1500.5)), "October, read by itself: R$ 1.500,50");
const octResults = norm(await media.getByRole("list", { name: "Resultados de outubro de 2026" }).innerText());
ok(octResults.includes("120 conversas iniciadas") && octResults.includes(`Custo por conversa ${brl(1000.5 / 120)}`) && octResults.includes("800 cliques no link"), "October's results: 120 conversas (custo por conversa), 800 cliques no link");
await media.getByText("Campanhas (2)").click();
const campaigns = media.getByRole("table", { name: "Campanhas do mês" });
ok((await campaigns.getByRole("row", { name: /Mensagens Odonto/ }).innerText()).includes("Engajamento") && (await campaigns.getByRole("row", { name: /Tráfego site/ }).innerText()).includes("Pausada"), "campaigns with objective and status");
await media.scrollIntoViewIfNeeded();
await shot(g, "midia-do-mes-cliente");
await media.getByRole("button", { name: "Atualizar agora" }).click();
await media.getByText("Números de outubro de 2026 atualizados.").waitFor();
ok(true, "Atualizar agora reads it again");

await panel.getByRole("tab", { name: "Histórico" }).click();
await panel.getByText("Ligado ao Legado Intelligence: Ribeiro Odonto · automático").waitFor();
ok(true, "the automatic link is in the client's history");
await panel.getByRole("button", { name: "Fechar painel" }).click();

// ---- the list ----
const table = g.getByRole("table", { name: "Clientes ativos" });
await g.reload();
await go(g, "Clientes ativos");
const row = table.getByRole("row", { name: /Ribeiro Odonto/ });
await row.waitFor();
ok(norm(await row.innerText()).includes(brl(150 * f + 0.5)) && /\d+ conversas iniciadas/.test(await row.innerText()), "Clientes ativos: Investimento no mês and Resultado");
ok((await table.getByRole("columnheader", { name: "Investimento no mês" }).count()) === 1 && (await table.getByRole("columnheader", { name: "Resultado" }).count()) === 1, "…in their own columns");
await shot(g, "clientes-ativos-midia");

// ---- Marketing ----
const { page: m } = await login(browser, "maria", { errors });
const { panel: mp, media: mm } = await openMedia(m);
await mp.getByLabel("Mês do cliente").selectOption("2026-10");
const mnum = mm.getByRole("list", { name: "Números de outubro de 2026" });
await mnum.waitFor();
ok((await mnum.getByRole("listitem").filter({ hasText: "Investimento" }).count()) === 0 && (await mm.getByText("Seu perfil não vê o investimento e os custos.").isVisible()), "Marketing: the numbers without money");
ok((await mm.getByRole("list", { name: "Resultados de outubro de 2026" }).innerText()).includes("120 conversas iniciadas"), "…the results, without their cost");
ok((await mm.getByRole("button", { name: "Atualizar agora" }).count()) === 0 && (await mm.getByRole("button", { name: /Trocar|Ligar/ }).count()) === 0, "…can't update or change the link");
const mtable = m.getByRole("table", { name: "Clientes ativos" });
await mp.getByRole("button", { name: "Fechar painel" }).click();
ok((await mtable.getByRole("columnheader", { name: "Investimento no mês" }).count()) === 0 && (await mtable.getByRole("columnheader", { name: "Resultado" }).count()) === 1, "…and on the list, Resultado without Investimento");

// ---- phone + dark ----
const { page: p } = await login(browser, "vitor", { width: 390, height: 844, dark: true, errors });
await p.getByRole("button", { name: "Abrir menu" }).click();
const { panel: pp, media: pm } = await openMedia(p);
await pp.getByLabel("Mês do cliente").selectOption("2026-10");
await pm.getByRole("list", { name: "Números de outubro de 2026" }).waitFor();
await pm.getByText("Campanhas (2)").click();
await pm.scrollIntoViewIfNeeded();
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "phone: no horizontal scroll");
await shot(p, "midia-do-mes-celular-escuro");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("MEDIA E2E PASSED");
