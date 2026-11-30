# Сайт performance-инженера

Статьи с Хабра ([@fedotov-dev](https://habr.com/ru/users/fedotov-dev/)) превращаются в статический сайт: лента статей и заметок, страницы статей, RSS.

## Команды

```bash
npm install          # один раз: highlight.js для подсветки кода при сборке
npm run update       # забрать новое с Хабра и пересобрать сайт
npm run dev          # собрать и открыть на http://localhost:4321
```

По отдельности: `npm run sync` (только выгрузка), `npm run build` (только сборка).
Перекачать всё заново: `node scripts/sync-habr.mjs --force`. Одну статью: `node scripts/sync-habr.mjs 1113818`.

## Как устроено

```
site.config.json        имя, роль, ссылки, проекты, siteUrl
content/articles/<id>/  выгрузка с Хабра: meta.json, body.html, img/ (оригиналы)
scripts/sync-habr.mjs   Хабр → content/ (новые и изменённые; у старых обновляет статистику)
scripts/build.mjs       content/ → dist/ (HTML, RSS, sitemap, WebP-картинки)
site/                   style.css, site.js, favicon — копируются в dist/ как есть
dist/                   готовый сайт, его и деплоим
```

- Публикации короче ~2500 символов и посты Хабра считаются **заметками**: в ленте они показываются целиком.
- Ссылки на свои статьи на Хабре внутри текстов переписываются на страницы сайта.
- Картинки сжимаются в WebP через ImageMagick (`convert`), результат кэшируется в `.cache/`. Без ImageMagick копируются как есть.
- Чтобы скрыть публикацию с сайта, добавьте `"hidden": true` в её `meta.json`.
- `slug` выставляется один раз при первой выгрузке и потом не меняется, поэтому ссылки не ломаются.

## Перед публикацией

Укажите настоящий домен в `siteUrl` в `site.config.json`. Он нужен для RSS, sitemap и превью ссылок в соцсетях.

## Индексация

- `robots.txt` + `sitemap.xml`, canonical, Open Graph, JSON-LD (Person/WebSite на главной, TechArticle на статьях).
- `llms.txt` — краткая карта сайта для ИИ-агентов, `llms-full.txt` — все тексты в Markdown.
- IndexNow: после каждого деплоя с изменениями `scripts/indexnow.mjs` отправляет адреса в Bing/Яндекс. Ключ — `indexNowKey` в конфиге, файл `/<ключ>.txt` кладётся в `dist/` при сборке.
