#!/usr/bin/env node
// parse-prices.mjs — снимок цен по 12 магазинам для «Код питания».
//
//   node tools/parse-prices.mjs           → справочный снимок (офлайн, без сети)
//   node tools/parse-prices.mjs --live    → попытка снять живые цены с витрин
//
// Результат: data/prices.json. Приложение читает его как статику (fetch) или
// импортирует кнопкой «Импорт». В рантайме приложение сеть не использует.
//
// ВАЖНО: живые витрины большинства магазинов закрыты антиботом/гео-защитой (403/401),
// поэтому --live — best-effort: что удалось снять, помечается live:true, остальное
// остаётся справочным. Запускай --live с машины/прокси, где витрины доступны.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const LIVE = process.argv.includes("--live");

// --- каталог берём из самого приложения, чтобы цены совпадали со встроенными ---
const htmlName = readdirSync(root).find(f => /^Qwen_html_.*\.html$/.test(f));
if (!htmlName) { console.error("Не найден Qwen_html_*.html рядом с tools/"); process.exit(1); }
const html = readFileSync(join(root, htmlName), "utf-8");

function extract(re, label) {
  const m = html.match(re);
  if (!m) { console.error("Не удалось извлечь " + label + " из HTML"); process.exit(1); }
  // eslint-disable-next-line no-eval
  return eval("(" + m[1] + ")");
}
const STORES = extract(/const STORES=(\[[\s\S]*?\]);/, "STORES");
const ITEMS = extract(/let ITEMS=(\{[\s\S]*?\n\});/, "ITEMS");

// FNV-1a — идентичен hash() в приложении
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function snapshot(i, st) { const k = STORES.find(s => s.id === st).k; const jit = (hash(i + st) % 9 - 4) / 100; return Math.round(ITEMS[i].p * k * (1 + jit)); }

// --- best-effort живые адаптеры (требуют доступных витрин) ---
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
async function tryLive(store) {
  // Витрины магазинов — SPA с антиботом. Здесь можно подключить реальные API/куки.
  // Возвращаем null, если цены снять не удалось → останется справочник.
  const endpoints = {
    perek: "https://www.perekrestok.ru/api/customer/1.4.1/catalog/products",
    lenta: "https://lenta.com/api/v1/catalog/products/",
    vkus: "https://vkusvill.ru/api/v1/products/",
    magnit: "https://magnit.ru/api/v1/catalog/products/",
    pyat: "https://5ka.ru/api/v1/catalog/products/",
  };
  const url = endpoints[store.id];
  if (!url) return null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(url, { headers: { "User-Agent": UA, "Accept": "application/json" }, signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const j = await r.json();
    // Ожидаем массив товаров с полями name/price; сопоставляем по названию.
    const list = Array.isArray(j) ? j : (j.products || j.items || j.data || []);
    if (!Array.isArray(list) || !list.length) return null;
    const items = {};
    for (const key of Object.keys(ITEMS)) {
      const hit = list.find(p => String(p.name || p.title || "").toLowerCase().includes(ITEMS[key].n.toLowerCase().split(" ")[0]));
      const price = hit && (hit.price ?? hit.price_min ?? hit.cost);
      if (price != null && isFinite(+price)) items[key] = Math.round(+price);
    }
    return Object.keys(items).length ? items : null;
  } catch { return null; }
}

// --- сборка снимка ---
const out = { date: new Date().toISOString().slice(0, 10), source: "reference", stores: {} };
let liveCount = 0;
for (const s of STORES) {
  let items = null, live = false;
  if (LIVE) { items = await tryLive(s); live = !!items; if (live) liveCount++; }
  if (!items) { items = {}; for (const k of Object.keys(ITEMS)) items[k] = snapshot(k, s.id); }
  out.stores[s.id] = { name: s.n, live, items };
  console.log((live ? "LIVE " : "ref  ") + s.n + ": " + Object.keys(items).length + " позиций");
}
out.source = liveCount === STORES.length ? "live" : "reference";
out.note = liveCount === STORES.length
  ? "Все цены сняты с витрин."
  : "Справочный снимок (базовые цены × коэффициент магазина). Живые витрины закрыты антиботом — запусти --live с доступом.";

mkdirSync(join(root, "data"), { recursive: true });
writeFileSync(join(root, "data", "prices.json"), JSON.stringify(out, null, 2));
console.log("\nЗаписано data/prices.json · источник: " + out.source + " · магазинов: " + STORES.length + " · продуктов: " + Object.keys(ITEMS).length);
