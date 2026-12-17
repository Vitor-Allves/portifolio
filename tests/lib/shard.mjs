// Splits the CRM test suites into CI groups that take about the same time
// (dez/2026). `node tests/lib/shard.mjs 2/4 suite...` prints group 2 of 4.
// Each suite goes to the group with the least work so far, heaviest first;
// inside a group they keep the list's order. Seconds measured on CI; any
// suite not listed counts as an ordinary one.
const SECONDS = { "client-leads": 190, "prospects-e2e": 60, alerts: 50, schema: 25, "whatsapp-web-e2e": 22 };
const ORDINARY = 12;

const [spec, ...suites] = process.argv.slice(2);
const [k, n] = (spec ?? "").split("/").map(Number);
if (!Number.isInteger(k) || !Number.isInteger(n) || k < 1 || k > n) {
  console.error("usage: node tests/lib/shard.mjs <k>/<n> suite...");
  process.exit(1);
}
const load = Array(n).fill(0);
const groups = Array.from({ length: n }, () => []);
const order = suites.map((s, i) => ({ s, i, w: SECONDS[s] ?? ORDINARY })).sort((a, b) => b.w - a.w || a.i - b.i);
for (const x of order) {
  const j = load.indexOf(Math.min(...load));
  load[j] += x.w;
  groups[j].push(x);
}
console.log(groups[k - 1].sort((a, b) => a.i - b.i).map((x) => x.s).join(" "));
