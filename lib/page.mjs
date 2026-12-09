import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const hash = value => `'sha256-${createHash('sha256').update(value).digest('base64')}'`;
const play = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m8 4 12 8-12 8Z"/></svg>';
const navigationIcons = {
  home: '<path d="m3 10 9-7 9 7v10H14v-7h-4v7H3Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bookmark: '<path d="M6 4h12v17l-6-4-6 4Z"/>',
  history: '<path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7M12 7v5l3 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
};

// Deliver the first screen in the document, including its styles and catalog data.
// A stalled stylesheet, font or follow-up JSON request cannot hide this screen.
export async function createPage(publicDirectory) {
  const [template, guard, ...styles] = await Promise.all([
    readFile(path.join(publicDirectory, 'index.html'), 'utf8'),
    readFile(path.join(publicDirectory, 'startup.js'), 'utf8'),
    ...['styles.css', 'enhancements.css', 'experience.css', 'neon.css', 'festive.css'].map(file => readFile(path.join(publicDirectory, file), 'utf8')),
  ]);
  const css = styles.join('\n');
  return {
    styleHash: hash(css),
    scriptHash: hash(guard),
    render(home, deployment = null) {
      const featured = home?.popular?.find(item => item.alias === home.featured) || home?.popular?.[0];
      const alias = escape(featured?.alias || 'sousou-no-frieren');
      const name = escape(featured?.name || 'Провожающая в последний путь Фрирен');
      const preview = featured ? `<div class="home-intro"><div><p class="eyebrow">ТВОЁ ВРЕМЯ ДЛЯ АНИМЕ</p><h2>Оставь день за кадром<span class="accent">.</span></h2></div><span class="home-intro-note">Зимние вечера — для аниме</span></div><section class="hero" aria-labelledby="hero-title">
        <picture><source media="(max-width: 760px)" srcset="/assets/frieren-mobile.webp"><img class="hero-image" src="/assets/frieren-hero.webp" alt="Фрирен под синим небом" width="1920" height="1080" fetchpriority="high"></picture>
        <img class="hero-garland" src="/assets/winter-garland.svg" width="680" height="180" alt="" aria-hidden="true" decoding="async">
        <div class="hero-voice">AniLibria<span class="online-dot"></span></div>
        <div class="hero-content"><p class="eyebrow"><span class="hero-pick">ВЫБОР YORU</span>ИСТОРИЯ, КОТОРАЯ ОСТАНЕТСЯ С ТОБОЙ</p>
        <h1 id="hero-title">${featured.alias === 'sousou-no-frieren' ? '<span class="hero-title-prefix">Провожающая в последний путь</span>Фрирен' : name}</h1>
        <div class="hero-meta"><span class="rating">★ ${Number(featured.rating).toFixed(1)}</span><i class="meta-divider"></i><span>${escape(featured.year)}</span><span>${escape(featured.total)} серий</span><span>Фэнтези</span><span class="age-label">${escape(featured.age)}</span></div>
        <p class="hero-description">Большое путешествие закончилось. Но для эльфийской волшебницы самое важное только начинается — понять тех, кто был рядом.</p>
        <div class="hero-actions"><a class="button primary" href="#/watch/${alias}">${play}Смотреть аниме</a><a class="button secondary" href="#/anime/${alias}">Об аниме</a></div></div>
        <div class="hero-bottom"><span class="hero-label">НЕКОТОРЫЕ ПУТЕШЕСТВИЯ ТОЛЬКО НАЧИНАЮТСЯ</span><span class="hero-counter"><b>01</b><i></i>ВЫБОР НА ВЕЧЕР</span></div></section>
        <section class="section"><div class="section-head"><div><p class="eyebrow">СОБРАЛИ ДЛЯ ТЕБЯ</p><h2>Стоит твоего вечера</h2><p class="section-subtitle">Истории, к которым хочется возвращаться</p></div><a class="section-link" href="#/catalog">Весь каталог →</a></div><div class="anime-grid home-grid">${home.popular.slice(0, 6).map(item => `<article class="anime-card"><a class="poster-button" href="#/anime/${escape(item.alias)}"><img src="${escape(item.poster)}" alt="${escape(item.name)}" width="350" height="500" loading="lazy" decoding="async"></a><a class="card-name" href="#/anime/${escape(item.alias)}">${escape(item.name)}</a><p class="card-info">${escape(item.year)} · ${escape(item.genres?.[0] || item.type)}</p></article>`).join('')}</div></section>` : '';
      const compact = home ? { ...home, popular: home.popular.map(compactItem), latest: home.latest.map(compactItem) } : null;
      const data = JSON.stringify(compact).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
      const connection = (deployment ? `<script id="deployment-config" type="application/json">${JSON.stringify(deployment).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')}</script><link rel="preconnect" href="${escape(deployment.backendOrigin)}"><link rel="preconnect" href="${escape(deployment.backendOrigin)}" crossorigin>` : '')
        + '<link rel="preconnect" href="https://cdn.anilibria.top">';
      return template.replace('<!--yoru:connection-->', connection)
        .replace('<!--yoru:styles-->', `<style>${css}</style>`)
        .replace('<!--yoru:home-->', preview)
        .replace('<!--yoru:bootstrap-->', `<script id="home-bootstrap" type="application/json">${data}</script>`)
        .replace('<!--yoru:guard-->', `<script>${guard}</script>`)
        .replace(/<span([^>]*data-icon="(home|grid|bookmark|history|search|user)"[^>]*)><\/span>/g, (_, attributes, name) => `<span${attributes}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${navigationIcons[name]}</svg></span>`);
    },
  };
}

function compactItem(item) {
  const { members, ...rest } = item;
  return { ...rest, description: String(item.description || '').slice(0, 240) };
}
