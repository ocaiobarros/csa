// Harness de screenshots (Playwright). Injeta o token no localStorage e captura as rotas
// críticas em desktop (1440/1024) e mobile (390/360). Uso:
//   node test/_shots.mjs <token> <outdir>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const token = process.argv[2];
const outdir = process.argv[3] || "/tmp/shots";
const BASE = "";
mkdirSync(outdir, { recursive: true });

const ROUTES = [
  ["dashboard", "/dashboard"],
  ["transacoes", "/transacoes"],
  ["revisao", "/revisao"],
  ["documentos", "/documents"],
  ["recorrencias", "/recorrencias"],
  ["cobrancas", "/charges"],
  ["cartoes", "/cards"],
  ["tarefas", "/tasks"],
  ["perfil", "/profile"],
];
const VIEWPORTS = [
  ["desktop-1440", 1440, 900],
  ["desktop-1024", 1024, 800],
  ["mobile-390", 390, 844],
  ["mobile-360", 360, 780],
];

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const problems = [];
for (const [vpName, w, h] of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ignoreHTTPSErrors: true, deviceScaleFactor: 1 });
  // injeta token antes de qualquer script da página
  await ctx.addInitScript((t) => { localStorage.setItem("csa_infra_token", t); }, token);
  const page = await ctx.newPage();
  for (const [name, route] of ROUTES) {
    try {
      await page.goto(`${BASE}${route}`, { waitUntil: "networkidle", timeout: 30000 });
      await page.waitForTimeout(1200); // deixa skeleton/queries assentarem
      // detecta overflow horizontal
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      if (overflow) problems.push(`OVERFLOW-X: ${name} @ ${vpName}`);
      await page.screenshot({ path: `${outdir}/${name}__${vpName}.png`, fullPage: false });
      process.stdout.write(`ok ${name} @ ${vpName}${overflow ? " [OVERFLOW-X]" : ""}\n`);
    } catch (e) {
      problems.push(`ERRO: ${name} @ ${vpName} — ${e.message}`);
      process.stdout.write(`ERRO ${name} @ ${vpName}: ${e.message}\n`);
    }
  }
  await ctx.close();
}
await browser.close();
console.log("\n=== PROBLEMAS ===");
console.log(problems.length ? problems.join("\n") : "nenhum overflow-x / erro detectado");
