#!/usr/bin/env node
// Собирает статический сайт из content/articles/* в dist/.
// Картинки сжимаются в WebP через ImageMagick (если установлен), с кэшем в .cache/.

import { mkdir, readFile, writeFile, readdir, rm, copyFile, stat, access } from 'node:fs/promises';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import hljs from 'highlight.js';
import { decodeEntities, escapeHtml as esc, stripTags, slugify } from './lib.mjs';

const execFile = promisify(execFileCb);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = path.join(ROOT, 'content', 'articles');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(ROOT, '.cache', 'img');
const ASSETS = path.join(ROOT, 'site');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'site.config.json'), 'utf8'));

const base = cfg.basePath.endsWith('/') ? cfg.basePath : cfg.basePath + '/';
const href = (p = '') => base + p.replace(/^\//, '');
const absUrl = (p = '') => cfg.siteUrl.replace(/\/$/, '') + href(p);
const exists = (p) => access(p).then(() => true, () => false);

// ---------- форматирование ----------
const TZ = 'Europe/Moscow';
const fmtDate = (iso) => new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(iso));
const fmtShort = (iso) => new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: TZ }).format(new Date(iso));
const fmtMonth = (iso) => new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(iso));
const fmtNum = (n) => new Intl.NumberFormat('ru-RU').format(n);
const fmtCompact = (n) => new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
};
const COMPLEXITY = { low: 'Простой', medium: 'Средний', high: 'Сложный' };

// ---------- картинки ----------
let HAS_MAGICK = false;
try { await execFile('convert', ['-version']); HAS_MAGICK = true; } catch {}

async function optimizeImage(src, destDir, { width = 1400, suffix = '' } = {}) {
  const name = path.basename(src);
  const ext = path.extname(name).toLowerCase();
  const stem = name.slice(0, -ext.length);
  if (!HAS_MAGICK || !['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    await copyFile(src, path.join(destDir, name));
    return name;
  }
  const buf = await readFile(src);
  const key = createHash('sha1').update(buf).update(`w${width}q80`).digest('hex');
  const cached = path.join(CACHE, key + '.webp');
  if (!(await exists(cached))) {
    await execFile('convert', [src, '-resize', `${width}x>`, '-strip', '-quality', '80', cached]);
  }
  const { size } = await stat(cached);
  if (!suffix && size >= buf.length) { // WebP не выиграл — оставляем оригинал
    await copyFile(src, path.join(destDir, name));
    return name;
  }
  const out = `${stem}${suffix}.webp`;
  await copyFile(cached, path.join(destDir, out));
  return out;
}

async function imageSize(file) {
  if (!HAS_MAGICK) return null;
  try {
    const { stdout } = await execFile('identify', ['-format', '%w %h', file + '[0]']);
    const [w, h] = stdout.trim().split(' ').map(Number);
    return { w, h };
  } catch { return null; }
}

// ---------- обработка тела ----------
function highlight(html) {
  return html.replace(/<pre><code(?: class="([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g, (_, lang = '', code) => {
    const text = decodeEntities(code.replace(/<[^>]+>/g, ''));
    const language = lang.split(/\s+/).find((l) => hljs.getLanguage(l));
    const out = language ? hljs.highlight(text, { language, ignoreIllegals: true }).value : esc(text);
    const label = language ? `<span class="code-lang">${esc(language)}</span>` : '';
    return `<div class="code">${label}<pre><code class="hljs${language ? ` language-${language}` : ''}">${out}</code></pre></div>`;
  });
}

function addHeadingIds(html) {
  const toc = [];
  const used = new Set();
  const out = html.replace(/<(h[2-4])>([\s\S]*?)<\/\1>/g, (_, tag, inner) => {
    const text = stripTags(inner);
    let id = slugify(text, 60) || 'section';
    while (used.has(id)) id += '-1';
    used.add(id);
    if (tag !== 'h4') toc.push({ id, text, level: tag });
    return `<${tag} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inner}</${tag}>`;
  });
  return { html: out, toc };
}

function rewriteLinks(html, byId) {
  // ссылка, текст которой — голый адрес своей статьи на Хабре, получает название статьи
  html = html.replace(/<a href="(https?:\/\/habr\.com\/[^"]*?\/(\d+)\/?)"([^>]*)>\s*https?:\/\/habr\.com\/[^<]*<\/a>/g, (m, url, id, rest) =>
    byId.has(id) ? `<a href="${url}"${rest}>→ ${esc(byId.get(id).title)}</a>` : m);
  return html.replace(/<a href="([^"]+)"/g, (m, url) => {
    const mm = url.match(/^https?:\/\/habr\.com\/(?:ru\/)?(?:articles|post|posts|companies\/[^/]+\/(?:articles|posts))\/(\d+)\/?(#.*)?$/);
    if (mm && byId.has(mm[1])) return `<a href="${href(`articles/${byId.get(mm[1]).slug}/`)}${mm[2] || ''}"`;
    if (/^https?:\/\//.test(url)) return `<a href="${url}" target="_blank" rel="noopener"`;
    return m;
  });
}

// ---------- шаблоны ----------
const ICON_SUN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const ICON_RSS = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="6" cy="18" r="1.8" fill="currentColor"/></svg>';

function layout({ title, description, body, canonical, ogImage, type = 'website', extraHead = '' }) {
  const fullTitle = title ? `${title} — ${cfg.author}` : cfg.siteTitle;
  return `<!doctype html>
<html lang="${cfg.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(absUrl(canonical))}">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${esc(title || cfg.siteTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(absUrl(canonical))}">
<meta property="og:locale" content="ru_RU">
${ogImage ? `<meta property="og:image" content="${esc(absUrl(ogImage))}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
<meta name="theme-color" content="#f5f4ef" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#101215" media="(prefers-color-scheme: dark)">
<link rel="alternate" type="application/rss+xml" title="${esc(cfg.siteTitle)}" href="${href('feed.xml')}">
<link rel="icon" href="${href('favicon.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${href(`style.css?v=${STYLE_VERSION}`)}">
<script>try{var t=localStorage.getItem('theme');if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
${extraHead}</head>
<body>
<a class="skip" href="#main">К содержимому</a>
<header class="site-header">
  <div class="wrap header-row">
    <a class="brand" href="${href()}"><span class="brand-mark" aria-hidden="true">ДФ</span><span class="brand-name">${esc(cfg.author)}</span></a>
    <nav class="nav" aria-label="Основная навигация">
      <a href="${href('#feed')}">Лента</a>
      <a href="${href('#projects')}">Проекты</a>
      <a href="${href('feed.xml')}" class="nav-rss" title="RSS">${ICON_RSS}<span>RSS</span></a>
      <button class="theme-toggle" type="button" aria-label="Переключить тему" title="Тема">${ICON_SUN}</button>
    </nav>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="wrap footer-row">
    <div>© ${new Date().getFullYear()} ${esc(cfg.author)} · ${esc(cfg.role)}</div>
    <div class="footer-links">${cfg.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}<a href="${href('feed.xml')}">RSS</a></div>
  </div>
</footer>
<script src="${href(`site.js?v=${STYLE_VERSION}`)}" defer></script>
</body>
</html>
`;
}

const tagList = (tags, cls = '') => tags.length ? `<ul class="tags ${cls}">${tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '';

function metaLine(a) {
  const parts = [`<time datetime="${a.published}">${fmtDate(a.published)}</time>`];
  if (a.kind === 'article' && a.readingTime) parts.push(`${a.readingTime} мин`);
  if (a.complexity && COMPLEXITY[a.complexity]) parts.push(COMPLEXITY[a.complexity]);
  const r = a.stats.reads;
  parts.push(`${fmtCompact(r)} ${r >= 1000 ? 'прочтений' : plural(r, 'прочтение', 'прочтения', 'прочтений')}`);
  return parts.map((p) => `<span>${p}</span>`).join('');
}

function reachChart(items) {
  // Один столбик на публикацию в хронологическом порядке; подписи — начало каждого месяца
  const sorted = [...items].sort((a, b) => a.published.localeCompare(b.published));
  const W = 560, H = 150, padB = 22, padT = 14;
  const max = Math.max(...sorted.map((a) => a.stats.reach), 1);
  const step = W / sorted.length, bw = Math.min(26, step * 0.62);
  const y = (v) => padT + (H - padT - padB) * (1 - v / max);
  let prevMonth = '';
  const parts = sorted.map((a, i) => {
    const x0 = i * step + (step - bw) / 2, top = y(a.stats.reach);
    const month = new Intl.DateTimeFormat('ru-RU', { month: 'short', timeZone: TZ }).format(new Date(a.published));
    const label = month !== prevMonth ? `${i ? `<line x1="${(i * step).toFixed(1)}" x2="${(i * step).toFixed(1)}" y1="${padT}" y2="${H - padB + 4}" class="grid"/>` : ''}<text x="${(i * step + 2).toFixed(1)}" y="${H - 6}" class="axis">${month}</text>` : '';
    prevMonth = month;
    return `${label}<a href="${href(`articles/${a.slug}/`)}" class="bar ${a.kind}"><title>${esc(a.title)} — ${fmtDate(a.published)}, охват ${fmtNum(a.stats.reach)}</title><rect x="${x0.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - padB - top).toFixed(1)}" rx="2"/></a>`;
  }).join('');
  return `<figure class="chart">
  <figcaption><span>Охват публикаций на Хабре</span><span class="legend"><i class="lg article"></i>статьи <i class="lg note"></i>заметки</span></figcaption>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Охват каждой публикации, максимум ${fmtNum(max)}">
    <line x1="0" x2="${W}" y1="${padT}" y2="${padT}" class="grid"/>
    <text x="${W}" y="${padT - 4}" class="axis" text-anchor="end">${fmtCompact(max)}</text>
    <line x1="0" x2="${W}" y1="${H - padB}" y2="${H - padB}" class="baseline"/>
    ${parts}
  </svg>
</figure>`;
}

function renderIndex(items) {
  const articles = items.filter((a) => a.kind === 'article');
  const total = (k) => items.reduce((s, a) => s + (a.stats[k] || 0), 0);

  const tagCount = new Map();
  for (const a of items) for (const t of new Set(a.tags.map((t) => t.toLowerCase()))) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const topTags = [...tagCount].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 10);

  let lastMonth = '';
  const feed = items.map((a) => {
    const month = fmtMonth(a.published);
    const monthHead = month !== lastMonth ? `<li class="month" aria-hidden="true"><span>${month}</span></li>` : '';
    lastMonth = month;
    const dataTags = esc(a.tags.map((t) => t.toLowerCase()).join('|'));
    const url = href(`articles/${a.slug}/`);
    if (a.kind === 'note') {
      return `${monthHead}<li class="entry note" data-kind="note" data-tags="${dataTags}">
  <div class="entry-date"><time datetime="${a.published}">${fmtShort(a.published)}</time></div>
  <div class="entry-body">
    <div class="entry-kind">заметка</div>
    <h3 class="entry-title"><a href="${url}">${esc(a.title)}</a></h3>
    <div class="note-text prose">${a.noteHtml}</div>
  </div>
</li>`;
    }
    return `${monthHead}<li class="entry" data-kind="article" data-tags="${dataTags}">
  <div class="entry-date"><time datetime="${a.published}">${fmtShort(a.published)}</time></div>
  <div class="entry-body">
    <h3 class="entry-title"><a href="${url}">${esc(a.title)}</a></h3>
    <p class="entry-lead">${esc(a.lead)}</p>
    <div class="meta">${metaLine(a).replace(/<span><time[^]*?<\/time><\/span>/, '')}</div>
    ${tagList(a.tags.slice(0, 5))}
  </div>
  ${a.thumb ? `<a class="entry-thumb" href="${url}" tabindex="-1" aria-hidden="true"><img src="${href(`articles/${a.slug}/${a.thumb}`)}" alt="" loading="lazy" decoding="async" width="480" height="${a.thumbH || 270}"></a>` : ''}
</li>`;
  }).join('\n');

  const body = `
<section class="hero wrap">
  <div class="hero-text">
    <p class="eyebrow">${esc(cfg.role)}</p>
    <h1>${esc(cfg.author)}</h1>
    <p class="tagline">${esc(cfg.tagline)}</p>
    <div class="hero-links">${cfg.links.map((l) => `<a class="btn" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('')}</div>
  </div>
  <div class="hero-data">
    <dl class="stats">
      <div><dt>публикаций</dt><dd>${items.length}</dd></div>
      <div><dt>прочтений</dt><dd>${fmtCompact(total('reads'))}</dd></div>
      <div><dt>охват</dt><dd>${fmtCompact(total('reach'))}</dd></div>
      <div><dt>закладок</dt><dd>${fmtNum(total('favorites'))}</dd></div>
    </dl>
    ${reachChart(items)}
  </div>
</section>

<section class="wrap section" id="feed">
  <div class="section-head">
    <h2>Лента</h2>
    <p class="section-sub">${articles.length} ${plural(articles.length, 'статья', 'статьи', 'статей')} и ${items.length - articles.length} ${plural(items.length - articles.length, 'заметка', 'заметки', 'заметок')}. Новое появляется здесь одновременно с Хабром.</p>
  </div>
  <div class="filters" role="toolbar" aria-label="Фильтр ленты">
    <button type="button" class="chip is-active" data-filter="all">Все</button>
    <button type="button" class="chip" data-filter="kind:article">Статьи</button>
    <button type="button" class="chip" data-filter="kind:note">Заметки</button>
    <span class="filters-sep" aria-hidden="true"></span>
    ${topTags.map(([t, n]) => `<button type="button" class="chip" data-filter="tag:${esc(t)}">${esc(t)} <span class="chip-n">${n}</span></button>`).join('')}
  </div>
  <ol class="feed">
${feed}
  </ol>
  <p class="feed-empty" hidden>Ничего не нашлось.</p>
</section>

<section class="wrap section" id="projects">
  <div class="section-head">
    <h2>Проекты</h2>
    <p class="section-sub">Open source, о котором написаны статьи выше.</p>
  </div>
  <div class="projects">
    ${cfg.projects.map((p) => {
      const n = items.filter((a) => a.bodyText.includes(p.url.replace(/^https?:\/\//, ''))).length;
      return `<a class="project" href="${esc(p.url)}" target="_blank" rel="noopener">
      <div class="project-name">${esc(p.name)} <span aria-hidden="true">↗</span></div>
      <p>${esc(p.description)}</p>
      ${n ? `<div class="project-meta">${n} ${plural(n, 'публикация', 'публикации', 'публикаций')}</div>` : ''}
    </a>`;
    }).join('\n    ')}
  </div>
</section>`;

  const person = {
    '@type': 'Person', '@id': absUrl('#person'), name: cfg.author, jobTitle: cfg.role, description: cfg.tagline,
    url: absUrl(''), sameAs: cfg.links.map((l) => l.url),
    knowsAbout: topTags.map(([t]) => t),
  };
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      person,
      { '@type': 'WebSite', '@id': absUrl('#site'), url: absUrl(''), name: cfg.siteTitle, inLanguage: 'ru', author: { '@id': absUrl('#person') } },
      { '@type': 'ProfilePage', url: absUrl(''), mainEntity: { '@id': absUrl('#person') } },
    ],
  };
  return layout({ title: '', description: cfg.tagline, body, canonical: '', type: 'profile',
    extraHead: `<link rel="alternate" type="text/plain" title="llms.txt" href="${href('llms.txt')}">\n<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>\n` });
}

function renderArticle(a, prev, next) {
  const tocHtml = a.toc.length >= 3 ? `<nav class="toc" aria-label="Содержание"><details open><summary>Содержание</summary><ol>${a.toc.map((t) => `<li class="toc-${t.level}"><a href="#${t.id}">${esc(t.text)}</a></li>`).join('')}</ol></details></nav>` : '';
  const cover = a.cover && !a.coverInBody ? `<figure class="cover"><img src="${a.cover}" alt="" width="${a.coverW || 1400}" height="${a.coverH || 788}" fetchpriority="high"></figure>` : '';
  const pager = (x, label, cls) => x ? `<a class="pager-link ${cls}" href="${href(`articles/${x.slug}/`)}"><span class="pager-label">${label}</span><span class="pager-title">${esc(x.title)}</span></a>` : '<span></span>';

  const jsonLd = {
    '@context': 'https://schema.org', '@type': a.kind === 'note' ? 'SocialMediaPosting' : 'TechArticle',
    headline: a.title, datePublished: a.published, inLanguage: 'ru',
    author: { '@type': 'Person', '@id': absUrl('#person'), name: cfg.author, url: absUrl(''), sameAs: cfg.links.map((l) => l.url) },
    mainEntityOfPage: absUrl(`articles/${a.slug}/`),
    url: absUrl(`articles/${a.slug}/`), sameAs: a.habrUrl, keywords: a.tags.join(', '),
    ...(a.cover ? { image: absUrl(`articles/${a.slug}/${a.cover}`) } : {}),
  };

  const body = `
<article class="article ${a.kind}${tocHtml ? ' has-toc' : ''}">
  <div class="wrap article-head">
    <a class="back" href="${href('#feed')}">← Все публикации</a>
    ${a.kind === 'note' ? '<div class="entry-kind">заметка</div>' : ''}
    <h1>${esc(a.title)}</h1>
    <div class="meta">${metaLine(a)}<span><a href="${a.habrUrl}" target="_blank" rel="noopener">Хабр ↗</a></span></div>
  </div>
  <div class="wrap article-grid">
    ${tocHtml}
    <div class="article-main">
      ${cover}
      <div class="prose">
${a.html}
      </div>
      ${tagList(a.tags, 'article-tags')}
      <aside class="discuss">
        <div>
          <div class="discuss-title">Обсуждение на Хабре</div>
          <div class="discuss-sub">${a.stats.comments ? `${a.stats.comments} ${plural(a.stats.comments, 'комментарий', 'комментария', 'комментариев')}` : 'Комментариев пока нет — можно стать первым'} · ${fmtNum(a.stats.favorites)} в закладках</div>
        </div>
        <a class="btn btn-accent" href="${a.habrUrl}#comments" target="_blank" rel="noopener">Открыть ↗</a>
      </aside>
    </div>
  </div>
  <nav class="wrap pager" aria-label="Соседние публикации">
    ${pager(next, '← Новее', 'newer')}
    ${pager(prev, 'Раньше →', 'older')}
  </nav>
</article>`;

  return layout({
    title: a.title,
    description: a.lead.slice(0, 200),
    body,
    canonical: `articles/${a.slug}/`,
    ogImage: a.cover ? `articles/${a.slug}/${a.cover}` : null,
    type: 'article',
    extraHead: `<meta property="article:published_time" content="${a.published}">\n<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>\n`,
  });
}

function renderFeed(items) {
  const cdata = (s) => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
  const entries = items.map((a) => `  <item>
    <title>${esc(a.title)}</title>
    <link>${absUrl(`articles/${a.slug}/`)}</link>
    <guid isPermaLink="false">habr-${a.id}</guid>
    <pubDate>${new Date(a.published).toUTCString()}</pubDate>
    ${a.tags.map((t) => `<category>${esc(t)}</category>`).join('')}
    <description>${cdata(a.kind === 'note' ? a.noteHtml : `<p>${esc(a.lead)}</p>`)}</description>
  </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${esc(cfg.siteTitle)}</title>
  <link>${absUrl('')}</link>
  <description>${esc(cfg.tagline)}</description>
  <language>ru</language>
  <atom:link href="${absUrl('feed.xml')}" rel="self" type="application/rss+xml"/>
  <lastBuildDate>${new Date(items[0]?.published || Date.now()).toUTCString()}</lastBuildDate>
${entries}
</channel>
</rss>
`;
}

// ---------- main ----------
const t0 = Date.now();
const STYLE_VERSION = createHash('sha1')
  .update(await readFile(path.join(ASSETS, 'style.css')))
  .update(await readFile(path.join(ASSETS, 'site.js')))
  .digest('hex').slice(0, 8);

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
await mkdir(CACHE, { recursive: true });

const ids = (await readdir(CONTENT, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
const items = [];
for (const id of ids) {
  const dir = path.join(CONTENT, id);
  if (!(await exists(path.join(dir, 'meta.json')))) continue;
  const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
  if (meta.hidden) continue;
  meta.raw = await readFile(path.join(dir, 'body.html'), 'utf8');
  meta.dir = dir;
  items.push(meta);
}

// уникальные slug: при совпадении более поздняя публикация получает суффикс с id
items.sort((a, b) => a.published.localeCompare(b.published));
const seen = new Set();
for (const a of items) {
  if (seen.has(a.slug)) a.slug = `${a.slug}-${a.id}`;
  seen.add(a.slug);
}
items.reverse(); // новые сверху
const byId = new Map(items.map((a) => [a.id, a]));

await Promise.all(items.map(async (a) => {
  const out = path.join(DIST, 'articles', a.slug);
  const imgOut = path.join(out, 'img');
  await mkdir(imgOut, { recursive: true });

  // картинки
  const srcImgDir = path.join(a.dir, 'img');
  const files = (await exists(srcImgDir)) ? await readdir(srcImgDir) : [];
  const renamed = new Map();
  for (const f of files) {
    if (a.cover === `img/${f}` && !a.raw.includes(`img/${f}`)) continue; // обложку обработаем отдельно
    renamed.set(f, await optimizeImage(path.join(srcImgDir, f), imgOut));
  }
  let html = a.raw.replace(/src="img\/([^"]+)"/g, (m, f) => `src="img/${renamed.get(f) || f}"`);

  a.bodyText = a.raw;
  a.coverInBody = false;
  if (a.cover) {
    const f = path.basename(a.cover);
    const stem32 = f.slice(0, 32);
    a.coverInBody = a.raw.includes(stem32); // та же картинка уже стоит в тексте (часто в другом размере)
    const coverFile = await optimizeImage(path.join(srcImgDir, f), imgOut, { width: 1400, suffix: '-cover' });
    const thumbFile = await optimizeImage(path.join(srcImgDir, f), imgOut, { width: 480, suffix: '-480' });
    a.cover = `img/${coverFile}`;
    a.thumb = `img/${thumbFile}`;
    const s1 = await imageSize(path.join(imgOut, coverFile));
    const s2 = await imageSize(path.join(imgOut, thumbFile));
    if (s1) { a.coverW = s1.w; a.coverH = s1.h; }
    if (s2) a.thumbH = Math.round(480 * s2.h / s2.w);
  }

  html = rewriteLinks(highlight(html), byId);
  const { html: withIds, toc } = addHeadingIds(html);
  a.html = withIds;
  a.toc = toc;
  // для заметок в ленте: текст без дублирующего заголовка и с картинками из папки статьи
  a.noteHtml = rewriteLinks(a.raw, byId)
    .replace(/^\s*<p>(?:<strong>)?[^<]*(?:<\/strong>)?<\/p>/, (m) => (stripTags(m) === a.title ? '' : m))
    .replace(/src="img\/([^"]+)"/g, (m, f) => `src="${href(`articles/${a.slug}/img/${renamed.get(f) || f}`)}"`);
}));

for (let i = 0; i < items.length; i++) {
  await writeFile(path.join(DIST, 'articles', items[i].slug, 'index.html'), renderArticle(items[i], items[i + 1], items[i - 1]));
}
await writeFile(path.join(DIST, 'index.html'), renderIndex(items));
await writeFile(path.join(DIST, 'feed.xml'), renderFeed(items));
await writeFile(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${absUrl('')}</loc><lastmod>${items[0]?.published.slice(0, 10)}</lastmod></url>
${items.map((a) => `  <url><loc>${absUrl(`articles/${a.slug}/`)}</loc><lastmod>${a.published.slice(0, 10)}</lastmod></url>`).join('\n')}
</urlset>
`);
// ---------- для ИИ-агентов и поисковиков ----------
function toMarkdown(html) {
  let s = html
    .replace(/<div class="code">(?:<span class="code-lang">([^<]*)<\/span>)?<pre><code[^>]*>([\s\S]*?)<\/code><\/pre><\/div>/g,
      (_, lang = '', code) => `\n\n\`\`\`${lang}\n${decodeEntities(code.replace(/<[^>]+>/g, '')).replace(/\n$/, '')}\n\`\`\`\n\n`)
    .replace(/<a class="anchor"[^>]*>#<\/a>/g, '')
    .replace(/<h([2-4])[^>]*>([\s\S]*?)<\/h\1>/g, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${stripTags(t)}\n\n`)
    .replace(/<table[^>]*>([\s\S]*?)<\/table>/g, (_, t) => {
      const rows = [...t.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
        .map((r) => [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => stripTags(c[1]).replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const line = (r) => `| ${r.join(' | ')} |`;
      return `\n\n${[line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
    })
    .replace(/<li[^>]*>/g, '\n- ')
    .replace(/<figcaption>([\s\S]*?)<\/figcaption>/g, (_, t) => `\n*${stripTags(t)}*\n`)
    .replace(/<img[^>]*alt="([^"]+)"[^>]*>/g, '[изображение: $1]')
    .replace(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, (_, u, t) => `[${stripTags(t)}](${u.startsWith('/') ? absUrl(u) : u})`)
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/g, '**$2**')
    .replace(/<code>([\s\S]*?)<\/code>/g, '`$1`')
    .replace(/<\/(p|ul|ol|table|figure|blockquote)>/g, '\n\n')
    .replace(/<[^>]+>/g, '');
  // декодируем сущности вне блоков кода (в коде уже декодировано)
  s = s.split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : decodeEntities(part))).join('');
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const llmsIntro = `# ${cfg.author} — ${cfg.role}

> ${cfg.tagline}

Персональный сайт и лента публикаций ${cfg.author}. Статьи — первоисточники, опубликованные также на Хабре (${cfg.links.find((l) => /habr/.test(l.url))?.url || ''}). Темы: ${[...new Set(items.flatMap((a) => a.tags.map((t) => t.toLowerCase())))].slice(0, 25).join(', ')}.

Ссылки: ${cfg.links.map((l) => `[${l.label}](${l.url})`).join(' · ')} · [RSS](${absUrl('feed.xml')}) · [Полные тексты](${absUrl('llms-full.txt')})
`;
await writeFile(path.join(DIST, 'llms.txt'), `${llmsIntro}
## Статьи

${items.filter((a) => a.kind === 'article').map((a) => `- [${a.title}](${absUrl(`articles/${a.slug}/`)}) (${a.published.slice(0, 10)}): ${a.lead.slice(0, 220).replace(/\s+\S*$/, '')}…`).join('\n')}

## Заметки

${items.filter((a) => a.kind === 'note').map((a) => `- [${a.title}](${absUrl(`articles/${a.slug}/`)}) (${a.published.slice(0, 10)})`).join('\n')}

## Проекты

${cfg.projects.map((p) => `- [${p.name}](${p.url}): ${p.description}`).join('\n')}
`);
await writeFile(path.join(DIST, 'llms-full.txt'), `${llmsIntro}
${items.map((a) => `
---

# ${a.title}

URL: ${absUrl(`articles/${a.slug}/`)}
Опубликовано: ${a.published.slice(0, 10)} · Автор: ${cfg.author} · Теги: ${a.tags.join(', ')}

${toMarkdown(a.html)}
`).join('\n')}`);
if (cfg.indexNowKey) await writeFile(path.join(DIST, `${cfg.indexNowKey}.txt`), cfg.indexNowKey);

await writeFile(path.join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${absUrl('sitemap.xml')}\n`);
await writeFile(path.join(DIST, '404.html'), layout({
  title: 'Страница не найдена', description: 'Страница не найдена', canonical: '404.html',
  body: `<section class="wrap notfound"><p class="eyebrow">HTTP 404</p><h1>Такой страницы нет</h1><p>Возможно, ссылка устарела. <a href="${href()}">Вернуться к ленте →</a></p></section>`,
}));
for (const f of await readdir(ASSETS)) await copyFile(path.join(ASSETS, f), path.join(DIST, f));

console.log(`Собрано ${items.length} публикаций → dist/ за ${((Date.now() - t0) / 1000).toFixed(1)} с${HAS_MAGICK ? '' : ' (ImageMagick не найден — картинки без оптимизации)'}`);
if (cfg.siteUrl.includes('example.com')) console.log('Подсказка: укажите настоящий siteUrl в site.config.json — он нужен для RSS, sitemap и превью в соцсетях.');
