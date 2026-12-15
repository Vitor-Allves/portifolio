// Prospecção fria (asked by Vitor, dez/2026): the base comes from Google
// Maps, whose business names are often whole ads. "Nome curto da empresa"
// and "Cidade do contato" fill the templates ("Olá, {{1}}!", "alguém em
// {{2}}") and the "Estudo exclusivo" image says the same short name. Pure:
// no database, no server.
import assert from "node:assert/strict";
import { resolveParams, shortCompanyName } from "../../src/lib/crm-campaign-rules";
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
