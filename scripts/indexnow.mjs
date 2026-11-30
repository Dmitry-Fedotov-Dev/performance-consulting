#!/usr/bin/env node
// Сообщает поисковикам (Bing, Яндекс и др. через api.indexnow.org) об адресах из dist/sitemap.xml.
// Запускается в CI после успешного деплоя. Ключ лежит на сайте: /<indexNowKey>.txt
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'site.config.json'), 'utf8'));
if (!cfg.indexNowKey) { console.log('indexNowKey не задан — пропускаю'); process.exit(0); }

const sitemap = await readFile(path.join(ROOT, 'dist', 'sitemap.xml'), 'utf8');
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
for (const extra of ['feed.xml', 'llms.txt', 'llms-full.txt']) urlList.push(new URL(extra, cfg.siteUrl + '/').href);

const host = new URL(cfg.siteUrl).host;
const keyLocation = new URL(`${cfg.indexNowKey}.txt`, cfg.siteUrl + '/').href;

// ключ должен уже отдаваться сайтом, иначе поисковик отклонит запрос
const check = await fetch(keyLocation);
if (!check.ok || (await check.text()).trim() !== cfg.indexNowKey) {
  console.error(`Ключ IndexNow не отдаётся по ${keyLocation} (HTTP ${check.status}) — пропускаю`);
  process.exit(0);
}

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host, key: cfg.indexNowKey, keyLocation, urlList }),
});
console.log(`IndexNow: HTTP ${res.status}, адресов: ${urlList.length}`);
if (res.status >= 400) console.log(await res.text());
