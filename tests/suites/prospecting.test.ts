// Prospecção fria (asked by Vitor, dez/2026): the base comes from Google
// Maps, whose business names are often whole ads. "Nome curto da empresa"
// and "Cidade do contato" fill the templates ("Olá, {{1}}!", "alguém em
// {{2}}") and the "Estudo exclusivo" image says the same short name. Pure:
// no database, no server.
import assert from "node:assert/strict";
import { isOptOutButtonText, isOptOutText, resolveParams, shortCompanyName } from "../../src/lib/crm-campaign-rules";
import { prospectCardText } from "../../src/lib/crm-prospect-card";

const cases: [string, string][] = [
  ["Evolucamp Móveis Planejados Marcenaria", "Evolucamp Móveis Planejados"],
  ["Silas Montador de Móveis Sorocaba - SP", "Silas Montador de Móveis"],
  ["City Car - Estética Automotiva - Martelinho de Ouro - Vitrificação - PPF", "City Car"],
  ["Dra Juliana Beani Dermatologia Estética e Tricologia | Tratamentos Faciais", "Dra Juliana Beani Dermatologia"],
  ["Montador de móveis Jundiaí e Várzea Paulista - Wallace - (Profissional Qualificado)", "Montador de móveis Jundiaí"],
  ["STILO Estética Automotiva Premium Especialista BMW | Polimento| Vitrificação", "STILO Estética Automotiva"],
  ["Boscaratto", "Boscaratto"],
];
for (const [raw, short] of cases) assert.equal(shortCompanyName(raw), short, raw);
for (const [raw] of cases) assert.ok(shortCompanyName(raw).length <= 32, `${raw}: at most 32 characters`);
console.log("ok - short company names: the brand, not the ad");

const params = [
  { source: "company_short" as const, text: "tudo bem" },
  { source: "city" as const, text: "sua cidade" },
];
assert.deepEqual(
  resolveParams(params, { name: "City Car - Estética Automotiva - PPF", company: "City Car - Estética Automotiva - PPF", ownerName: "Vitor", city: "São José dos Campos" }),
  ["City Car", "São José dos Campos"]
);
assert.deepEqual(resolveParams(params, { name: "Ana", company: null, ownerName: null, city: null }), ["tudo bem", "sua cidade"]);
console.log("ok - {{1}} short company, {{2}} city; the fallback text when the field is empty");

const card = prospectCardText({ name: "x", company: "City Car - Estética Automotiva - PPF", segment: "Estética automotiva", city: "São José dos Campos" });
assert.equal(card.kicker, "Estudo exclusivo · City Car");
console.log("ok - the image says the same short name as the message");

console.log("prospecting unit: all checks passed");

// ---- "Imagem de cada contato": file names → contacts ----
import { contactImageKey, imageFileKey, matchImageFiles } from "../../src/lib/crm-campaign-rules";
assert.equal(imageFileKey("0001 - CYMAZ Energia Solar Fotovoltaica.png"), "cymazenergiasolarfotovoltaica");
assert.equal(imageFileKey("pasta/0042 - Clínica Sol & Mar.JPG"), "clinicasolmar");
assert.equal(imageFileKey("0123 - MadeiraMadeira - Loja de Móveis e Artigos para Casa.jpeg"), contactImageKey("MadeiraMadeira - Loja de Móveis e Artigos para Casa"));
// A "|" Windows doesn't allow in a file name, dropped or swapped: the same key.
assert.equal(imageFileKey("0007 - Dra Juliana Beani Dermatologia Estética e Tricologia  Tratamentos.png"), contactImageKey("Dra Juliana Beani Dermatologia Estética e Tricologia | Tratamentos"));
console.log("ok - file name keys ignore the number, extension, accents, case and symbols");

const contacts = [
  { id: "a", keys: [contactImageKey("CYMAZ Energia Solar Fotovoltaica")] },
  { id: "m1", keys: [contactImageKey("MadeiraMadeira - Loja de Móveis")] },
  { id: "m2", keys: [contactImageKey("MadeiraMadeira - Loja de Móveis")] },
  { id: "long", keys: [contactImageKey("City Car - Estética Automotiva - Martelinho de Ouro - Vitrificação - PPF")] },
  { id: "short", keys: [contactImageKey("Sol")] },
];
const r = matchImageFiles(
  [
    "0010 - MadeiraMadeira - Loja de Móveis.png",
    "0001 - CYMAZ Energia Solar Fotovoltaica.png",
    "0002 - MadeiraMadeira - Loja de Móveis.png",
    "0003 - City Car - Estética Automotiva - Marte.png",
    "0004 - Empresa que não existe.png",
    "0005 - MadeiraMadeira - Loja de Móveis.png",
    "0006 - So.png",
  ],
  contacts
);
assert.deepEqual(
  r.matches.map((m) => `${m.file.slice(0, 4)}→${m.contactId}`),
  ["0001→a", "0002→m1", "0003→long", "0005→m2"]
);
assert.deepEqual(r.unmatched, ["0004 - Empresa que não existe.png", "0006 - So.png", "0010 - MadeiraMadeira - Loja de Móveis.png"]);
console.log("ok - repeated names in number order, a cut-short name finds its contact, extras and strangers are listed");
console.log("contact images unit: all checks passed");

// ---- the way out: typed opt-outs, and the template's "Não quero" button ----
for (const t of ["SAIR", "Não quero receber", "parar promoções", "Sair da lista"]) assert.ok(isOptOutText(t) && isOptOutButtonText(t), `opt-out: ${t}`);
assert.ok(isOptOutButtonText("Não quero") && isOptOutButtonText("NÃO QUERO!"), "a \"Não quero\" button unsubscribes");
assert.ok(!isOptOutText("Não quero") && !isOptOutText("não quero agora, obrigado"), "typed \"não quero\" is an answer, not an unsubscribe");
assert.ok(!isOptOutButtonText("Quero receber") && !isOptOutButtonText("Agora não"), "\"Quero receber\" and \"Agora não\" keep the contact");
console.log("ok - opt-out texts: typed vs. tapped");
