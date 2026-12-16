// Prospecção fria + "Estudo exclusivo" in the browser, on base + campaign
// fixtures: Marketing sees the option but can't change it; the Gestor turns
// it on, picks the template with an image on top, sees each contact's image
// in "Como chega", the cold warning before sending, and the badge after.
import { BASE, launchBrowser, loginRequest, ok, shot } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
async function open(username, { width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: "America/Sao_Paulo" });
  await ctx.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const st = document.createElement("style");
      st.textContent = "nextjs-portal { display: none !important; }";
      document.head.appendChild(st);
    });
  });
  ok((await loginRequest(ctx.request, username)).ok(), `login ${username}`);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  page.on("pageerror", (e) => errors.push(`${username}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/400|403|404|409|502/.test(m.text()) && errors.push(`${username}: ${m.text()}`));
  await page.goto(`${BASE}/crm/`);
  await page.getByRole("heading", { level: 1, name: "Painel" }).waitFor();
  await page.getByRole("region", { name: "Indicadores do período" }).waitFor();
  return page;
}
const nav = (p) => p.getByRole("navigation", { name: "Seções do CRM" });
const go = (p, label) => nav(p).getByRole("button", { name: new RegExp(`^${label}`) }).click();

// ---- Gestor builds a cold campaign with the image ----
const g = await open("vitor");
await go(g, "Campanhas");
await g.getByRole("button", { name: "Nova campanha" }).click();
await g.getByPlaceholder(/Condição de novembro/).fill("Prospecção BNI · estudo");
await g.getByLabel("Origem").selectOption("bni");
const aside = g.getByRole("complementary", { name: "Quem vai receber" });
await aside.getByText("de 7 contatos no filtro").waitFor();
ok((await aside.locator("p.crm-display").textContent()).trim() === "3", "normal: 3 will receive");
await g.getByLabel("Prospecção fria").check();
await aside.locator("p.crm-display", { hasText: "5" }).waitFor();
ok((await aside.getByText("Não deu consentimento").count()) === 0, "cold: nobody left out for consent");

// The promo template has no unsubscribe button: the screen says so and won't send.
await g.getByLabel("Modelo aprovado pela Meta").selectOption("promo_novembro|pt_BR");
await g.getByText(/precisa ter um botão de resposta rápida para sair \(“Não quero receber”, “Não quero” ou “Sair”\)/).first().waitFor();
await g.getByLabel("Campo 2: de onde vem").selectOption("company");
await g.getByLabel("Campo 2: texto se o dado faltar").fill("nossa equipe");
ok(await g.getByRole("button", { name: "Enviar agora" }).isDisabled(), "send disabled without the unsubscribe button");

// The image template: the image is chosen by itself and shows per contact.
const option = g.getByLabel("Modelo aprovado pela Meta").locator("option", { hasText: "prospeccao_estudo_img" });
ok(/com imagem/.test(await option.textContent()), "the list says which templates have an image");
await g.getByLabel("Modelo aprovado pela Meta").selectOption("prospeccao_estudo_img|pt_BR");
ok((await g.getByLabel("Imagem do topo").inputValue()) === "contato", "each contact's own image picked by itself");
await g.getByRole("button", { name: "Escolher a pasta" }).waitFor();
await g.getByLabel("Imagem do topo").selectOption("estudo");
await g.getByLabel("Campo 1: de onde vem").selectOption("text");
await g.getByLabel("Campo 1: texto").fill("Vitor");
const img = aside.getByRole("img", { name: /^Estudo exclusivo de / }).first();
await img.waitFor();
await g.waitForFunction(() => {
  const el = document.querySelector('aside[aria-label="Quem vai receber"] img');
  return el instanceof HTMLImageElement && el.complete && el.naturalWidth === 1080;
});
ok(true, "each contact's image loads in “Como chega”");
await shot(g, "prospeccao-editor");

await g.getByRole("button", { name: "Enviar agora" }).click();
await g.getByText(/Prospecção fria: inclui contatos sem consentimento registrado/).waitFor();
ok(await g.getByText(/para 5 pessoas agora/).isVisible(), "confirmation counts the cold audience");
await shot(g, "prospeccao-confirmar");
await g.getByRole("button", { name: "Confirmar e enviar" }).click();
await g.getByText("Prospecção fria", { exact: true }).first().waitFor();
await g.getByText(/com o Estudo exclusivo no topo/).waitFor();
ok(true, "detail shows the cold badge and the image");
await g.getByRole("button", { name: "← Todas as campanhas" }).click().catch(() => {});

// ---- each contact's own image: pick the folder, see the matches, send to Meta ----
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
// Before any template with an image is chosen (approved): the images can already go up.
await go(g, "Campanhas");
await g.getByRole("button", { name: "Nova campanha" }).click();
await g.getByRole("button", { name: "Subir as imagens dos contatos (para modelos com imagem)" }).click();
await g.getByLabel("Imagens dos contatos", { exact: true }).last().setInputFiles([{ name: "0001 - Nina Costa.png", mimeType: "image/png", buffer: PNG }]);
await g.getByText(/1\s*imagem encontrou o contato/).waitFor();
await g.getByRole("button", { name: "Enviar 1 imagem" }).click();
await g.getByText(/Enviadas\s*1\s*de 1/).waitFor();
ok(true, "images go up before choosing a template");
await g.getByRole("button", { name: "← Todas as campanhas" }).click();
await go(g, "Campanhas");
await g.getByRole("button", { name: "Nova campanha" }).click();
await g.getByPlaceholder(/Condição de novembro/).fill("Prospecção BNI · imagens prontas");
await g.getByLabel("Origem").selectOption("bni");
await g.getByLabel("Modelo aprovado pela Meta").selectOption("prospeccao_estudo_img|pt_BR");
await g.getByLabel("Campo 1: de onde vem").selectOption("text");
await g.getByLabel("Campo 1: texto").fill("Vitor");
ok((await g.getByLabel("Imagem do topo").inputValue()) === "contato", "the image picker starts on each contact's own image");
await g.getByLabel("Imagens dos contatos", { exact: true }).last().setInputFiles([
  { name: "0001 - Gabriela Mota.png", mimeType: "image/png", buffer: PNG },
  { name: "0002 - Jonas Pires.png", mimeType: "image/png", buffer: PNG },
  { name: "0003 - Empresa que não existe.png", mimeType: "image/png", buffer: PNG },
]);
await g.getByText(/2\s*imagens encontraram o contato/).waitFor();
ok(await g.getByText(/1\s*sem contato/).isVisible(), "the file that matches nobody is counted");
await shot(g, "imagens-contatos-conferencia");
await g.getByRole("button", { name: "Enviar 2 imagens" }).click();
await g.getByText(/Enviadas\s*2\s*de 2/).waitFor();
ok(true, "both images sent to Meta");
await g.waitForFunction(() => {
  const el = document.querySelector('aside[aria-label="Quem vai receber"] img');
  return el instanceof HTMLImageElement && el.complete && el.naturalWidth === 1;
});
ok(true, "“Como chega” shows the contact's own image");
await shot(g, "imagens-contatos-enviadas");

// ---- Marketing: sees the option, can't change it ----
const m = await open("maria");
await go(m, "Campanhas");
await m.getByRole("button", { name: "Nova campanha" }).click();
ok((await m.getByLabel("Prospecção fria").count()) === 0, "Marketing doesn't get the option on a new campaign");

// ---- phone ----
const p = await open("vitor", { width: 390, height: 844 });
await p.getByRole("button", { name: "Abrir menu" }).click();
await go(p, "Campanhas");
await p.getByRole("button", { name: "Nova campanha" }).click();
await p.getByLabel("Prospecção fria").check();
await p.getByLabel("Modelo aprovado pela Meta").selectOption("prospeccao_estudo_img|pt_BR");
ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll on the phone");
await shot(p, "prospeccao-celular");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("prospecting e2e: all checks passed");
