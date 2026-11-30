#!/usr/bin/env node
// Выгружает публикации пользователя Хабра в content/articles/<id>/.
// Без зависимостей: Node 18+ (глобальный fetch).
//
//   node scripts/sync-habr.mjs            — новые и изменённые публикации
//   node scripts/sync-habr.mjs --force    — перекачать всё
//   node scripts/sync-habr.mjs 1113818    — только указанные id

import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeEntities, stripTags, slugify } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = path.join(ROOT, 'content', 'articles');
const config = JSON.parse(await readFile(path.join(ROOT, 'site.config.json'), 'utf8'));

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const ONLY = args.filter((a) => /^\d+$/.test(a));

const UA = 'Mozilla/5.0 (X11; Linux x86_64) personal-blog-sync/1.0';

async function get(url, { binary = false, allow404 = false } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: binary ? '*/*' : 'text/html,application/json' } });
    if (res.status === 404 && allow404) return null;
    if (res.ok) return binary ? Buffer.from(await res.arrayBuffer()) : res.text();
    if (attempt === 3) throw new Error(`${res.status} ${url}`);
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
}

const exists = (p) => access(p).then(() => true, () => false);

// ---------- список публикаций со страниц профиля ----------
async function listArticleIds(user) {
  const ids = new Set();
  for (let page = 1; page < 100; page++) {
    const url = `https://habr.com/ru/users/${user}/articles/${page > 1 ? `page${page}/` : ''}`;
    const html = await get(url, { allow404: true });
    if (!html) break;
    const before = ids.size;
    for (const m of html.matchAll(/href="\/ru\/(?:articles|posts|news|companies\/[^/]+\/articles)\/(\d+)\/"/g)) ids.add(m[1]);
    if (ids.size === before) break;
  }
  return [...ids];
}

// ---------- утилиты ----------
function imageFileName(url) {
  const clean = url.split('?')[0];
  const base = path.basename(clean);
  const ext = (base.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i) || [, 'png'])[1].toLowerCase();
  const stem = base.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'img';
  return `${stem}-${createHash('sha1').update(clean).digest('hex').slice(0, 6)}.${ext}`;
}

// ---------- обработка тела статьи ----------
async function processBody(html, dir) {
  let body = html
    .replace(/^<div xmlns="[^"]*">/, '').replace(/<\/div>\s*$/, '')
    .replace(/<div class="code-explainer">[\s\S]*?<\/div>/g, '')
    .replace(/\s+rel="noopener noreferrer nofollow"|\s+rel="noopener nofollow"/g, '');

  const imgDir = path.join(dir, 'img');
  await mkdir(imgDir, { recursive: true });

  const imgs = [...body.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  for (const tag of new Set(imgs)) {
    const src = (tag.match(/\bsrc="([^"]+)"/) || [])[1];
    if (!src) continue;
    const abs = src.startsWith('//') ? `https:${src}` : src;
    const file = imageFileName(abs);
    const target = path.join(imgDir, file);
    if (!(await exists(target))) {
      try { await writeFile(target, await get(abs, { binary: true })); }
      catch (e) { console.warn(`  ! картинка не скачалась: ${abs} (${e.message})`); continue; }
    }
    const width = (tag.match(/\bwidth="(\d+)"/) || [])[1];
    const height = (tag.match(/\bheight="(\d+)"/) || [])[1];
    const alt = (tag.match(/\balt="([^"]*)"/) || [])[1] || '';
    const newTag = `<img src="img/${file}" alt="${alt}"${width ? ` width="${width}"` : ''}${height ? ` height="${height}"` : ''} loading="lazy" decoding="async">`;
    body = body.split(tag).join(newTag);
  }
  return body;
}

async function syncArticle(id) {
  const raw = await get(`https://habr.com/kek/v2/articles/${id}/?fl=ru&hl=ru`);
  const data = JSON.parse(raw);
  const dir = path.join(CONTENT, id);
  const metaPath = path.join(dir, 'meta.json');
  const hash = createHash('sha1').update(data.titleHtml + data.textHtml + JSON.stringify(data.tags)).digest('hex');

  let prev = null;
  if (await exists(metaPath)) prev = JSON.parse(await readFile(metaPath, 'utf8'));
  if (prev && prev.contentHash === hash && !FORCE) {
    // текст не менялся — обновляем только статистику
    prev.stats = pickStats(data.statistics);
    prev.syncedAt = new Date().toISOString();
    await writeFile(metaPath, JSON.stringify(prev, null, 2) + '\n');
    return { id, status: 'unchanged', title: prev.title };
  }

  await mkdir(dir, { recursive: true });
  // у постов Хабр склеивает в заголовок начало текста: «Заголовок  Начало текста...»
  const title = decodeEntities(data.titleHtml).trim().split(/\s{2,}/)[0];
  const body = await processBody(data.textHtml, dir);

  let cover = null;
  // оригиналы обложек бывают по мегабайту — берём версию из ресайзера habrastorage
  const coverUrl = data.leadData?.imageUrl?.replace('habrastorage.org/getpro/', 'habrastorage.org/r/w1560/getpro/');
  if (coverUrl) {
    const file = imageFileName(coverUrl);
    const target = path.join(dir, 'img', file);
    try {
      if (!(await exists(target))) await writeFile(target, await get(coverUrl, { binary: true }));
      cover = `img/${file}`;
    } catch (e) { console.warn(`  ! обложка не скачалась: ${coverUrl}`); }
  }

  const leadHtml = data.leadData?.textHtml || '';
  const meta = {
    id,
    title,
    slug: prev?.slug || slugify(title) || id, // slug не меняем, чтобы ссылки не ломались
    kind: data.format === 'post' || data.postType === 'post' || stripTags(body).length < 2500 ? 'note' : 'article',
    published: data.timePublished,
    habrUrl: `https://habr.com/ru/articles/${id}/`,
    lead: stripTags(leadHtml),
    cover,
    readingTime: data.readingTime ?? null,
    complexity: data.complexity ?? null,
    format: data.format ?? null,
    hubs: (data.hubs || []).map((h) => decodeEntities(h.titleHtml)),
    tags: (data.tags || []).map((t) => decodeEntities(t.titleHtml)),
    stats: pickStats(data.statistics),
    contentHash: hash,
    syncedAt: new Date().toISOString(),
  };
  await writeFile(path.join(dir, 'body.html'), body + '\n');
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  return { id, status: prev ? 'updated' : 'new', title };
}

function pickStats(s = {}) {
  return { comments: s.commentsCount ?? 0, favorites: s.favoritesCount ?? 0, reads: s.readingCount ?? 0, score: s.score ?? 0, reach: s.reach ?? 0 };
}

// ---------- main ----------
const ids = ONLY.length ? ONLY : await listArticleIds(config.habrUser);
console.log(`Хабр @${config.habrUser}: найдено публикаций — ${ids.length}`);
await mkdir(CONTENT, { recursive: true });
const counts = { new: 0, updated: 0, unchanged: 0, failed: 0 };
for (const id of ids) {
  try {
    const r = await syncArticle(id);
    counts[r.status]++;
    if (r.status !== 'unchanged') console.log(`  ${r.status === 'new' ? '+' : '~'} ${id}  ${r.title}`);
  } catch (e) {
    counts.failed++;
    console.error(`  ✗ ${id}: ${e.message}`);
  }
}
console.log(`Готово: новых ${counts.new}, обновлено ${counts.updated}, без изменений ${counts.unchanged}, ошибок ${counts.failed}`);
// для GitHub Actions: были ли новые или изменённые публикации
if (process.env.GITHUB_OUTPUT) {
  const { appendFile } = await import('node:fs/promises');
  await appendFile(process.env.GITHUB_OUTPUT, `changed=${counts.new + counts.updated > 0}\nnew=${counts.new}\nupdated=${counts.updated}\n`);
}
if (counts.failed) process.exitCode = 1;
