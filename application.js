'use strict';
const PLAYER_SCRIPT_URL = '/player.js?v=f3dc04c09e7af7b4';
;
'use strict';

const deploymentConfig = JSON.parse(document.getElementById('deployment-config')?.textContent || '{}');
const BACKEND_ORIGIN = deploymentConfig.backendOrigin ? new URL(deploymentConfig.backendOrigin).origin : location.origin;
const CROSS_ORIGIN_BACKEND = BACKEND_ORIGIN !== location.origin;
let adultConfirmation = null;
try { adultConfirmation = JSON.parse(sessionStorage.getItem('yoru.adult.v1') || 'null'); } catch {}
const adultToken = () => adultConfirmation?.expiresAt > Date.now() ? adultConfirmation.token : '';

function backendURL(route) {
  const url = new URL(route, BACKEND_ORIGIN);
  if (url.origin !== BACKEND_ORIGIN || !/^\/(?:account|data|media)\//.test(url.pathname) && url.pathname !== '/health') throw new Error('Недопустимый адрес запроса.');
  return url.href;
}

function backendHeaders() {
  if (!CROSS_ORIGIN_BACKEND) return {};
  const host = new URL(BACKEND_ORIGIN).hostname;
  if (host.endsWith('.tunnl.gg')) return { 'tunnl-skip-browser-warning': '1' };
  if (host.endsWith('.fxtun.ru')) return { 'X-FxTunnel-Skip-Warning': '1' };
  return {};
}

function backendFetch(route, options = {}) {
  const url = backendURL(route);
  const headers = new Headers(backendHeaders());
  new Headers(options.headers).forEach((value, name) => headers.set(name, value));
  if (adultToken()) headers.set('X-Yoru-Age', adultToken());
  return fetch(url, { ...options, headers, credentials: new URL(url).pathname.startsWith('/account/') ? 'include' : 'omit' });
}

function playbackURL(route) {
  const url = new URL(backendURL(route));
  if (adultToken()) url.searchParams.set('age', adultToken());
  return url.href;
}

function setupMediaRequest(xhr, url) {
  if (new URL(url).origin !== BACKEND_ORIGIN) return;
  for (const [name, value] of Object.entries(backendHeaders())) xhr.setRequestHeader(name, value);
  if (adultToken()) xhr.setRequestHeader('X-Yoru-Age', adultToken());
}

;
'use strict';

// The original HTTP origin has a separate localStorage. Move guest data once.
(() => {
  const guestKey = 'yoru.library.v1';
  const settingsKey = 'yoru.settings.v1';
  const parseStored = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  if (location.protocol === 'http:') {
    const script = document.currentScript;
    const port = script?.dataset.httpsPort;
    if (!/^\d{1,5}$/.test(port || '')) return;
    const destination = new URL(`https://${location.hostname}:${port}/`);
    const library = parseStored(guestKey);
    const settings = parseStored(settingsKey);
    destination.hash = library || settings ? `/_upgrade?${new URLSearchParams({ data: JSON.stringify({ library, settings, route: location.hash.slice(1) || '/' }) })}` : location.hash;
    location.replace(destination);
    return;
  }
  if (!location.hash.startsWith('#/_upgrade?')) return;
  let route = '/';
  try {
    const raw = new URLSearchParams(location.hash.slice('#/_upgrade?'.length)).get('data');
    if (!raw || raw.length > 1_000_000) throw new Error('Invalid guest data');
    const data = JSON.parse(raw);
    if (typeof data.route === 'string' && /^\/(?!\/)[^\r\n#]{0,2000}$/.test(data.route)) route = data.route;
    const text = (value, limit = 250) => typeof value === 'string' ? value.slice(0, limit) : '';
    const number = (value, limit) => Math.max(0, Math.min(limit, Number(value) || 0));
    const image = value => {
      try { const url = new URL(value); return url.protocol === 'https:' && /^(?:cdn\.anilibria\.top|cdn\.aniliberty\.top|anidub\.com|animevost\.org)$/.test(url.hostname) && !url.username && !url.password && !url.port ? url.href : ''; } catch { return ''; }
    };
    const release = item => {
      if (!item || typeof item.alias !== 'string' || !/^[a-z0-9][a-z0-9-]{0,299}$/i.test(item.alias) || !text(item.name)) return null;
      return { alias: item.alias, name: text(item.name), english: text(item.english), year: number(item.year, 2100), type: text(item.type, 40), genres: Array.isArray(item.genres) ? item.genres.slice(0, 12).map(value => text(value, 70)) : [], age: text(item.age, 20), rating: number(item.rating, 10), description: text(item.description, 5000), total: number(item.total, 5000), duration: number(item.duration, 1000), ongoing: Boolean(item.ongoing), poster: image(item.poster), thumbnail: image(item.thumbnail), provider: text(item.provider, 30), voice: text(item.voice, 60) };
    };
    const clean = value => {
      const favorites = Array.isArray(value?.favorites) ? value.favorites.slice(0, 500).map(release).filter(Boolean) : [];
      const history = {};
      for (const entry of Object.values(value?.history && typeof value.history === 'object' ? value.history : {}).slice(0, 300)) {
        const item = release(entry?.release);
        if (!item) continue;
        history[item.alias] = { release: item, episode: number(entry.episode, 5000), position: number(entry.position, 86_400), duration: number(entry.duration, 86_400), completed: Boolean(entry.completed), preview: image(entry.preview), updatedAt: number(entry.updatedAt, Date.now() + 60_000) };
      }
      return { favorites, history };
    };
    const incoming = clean(data.library);
    const current = clean(parseStored(guestKey));
    const favorites = [...new Map([...incoming.favorites, ...current.favorites].map(item => [item.alias, item])).values()].slice(0, 500);
    const history = { ...current.history };
    for (const [alias, entry] of Object.entries(incoming.history)) if (!history[alias] || entry.updatedAt > history[alias].updatedAt) history[alias] = entry;
    localStorage.setItem(guestKey, JSON.stringify({ favorites, history }));
    if (!localStorage.getItem(settingsKey) && data.settings && typeof data.settings === 'object') {
      const settings = {};
      if (['480', '720', '1080'].includes(data.settings.quality)) settings.quality = data.settings.quality;
      if (typeof data.settings.autoNext === 'boolean') settings.autoNext = data.settings.autoNext;
      if (typeof data.settings.volume === 'number' && data.settings.volume >= 0 && data.settings.volume <= 1) settings.volume = data.settings.volume;
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    }
  } catch { /* The old origin retains its data if storage is unavailable. */ }
  history.replaceState(null, '', `${location.pathname}${location.search}#${route}`);
})();

;
'use strict';

const ICONS = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  shuffle: '<path d="m18 3 3 3-3 3M3 18h2c5 0 7-12 12-12h4M18 15l3 3-3 3M3 6h2c2 0 3 2 4 4m6 4c1 2 2 4 4 4h2"/>',
  bookmark: '<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z"/>',
  history: '<path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7M12 7v5l3 2"/>',
  headphones: '<path d="M3 14v-3a9 9 0 0 1 18 0v3"/><rect x="3" y="11" width="4" height="9" rx="2"/><rect x="17" y="11" width="4" height="9" rx="2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  'arrow-right': '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  'arrow-left': '<path d="M20 12H4m6-6-6 6 6 6"/>',
  'chevron-right': '<path d="m9 5 7 7-7 7"/>',
  'chevron-left': '<path d="m15 5-7 7 7 7"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  play: '<path d="m8 4 12 8-12 8Z"/>',
  star: '<path d="m12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1Z"/>',
  sparkles: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3ZM20 2v4m-2-2h4"/>',
  fire: '<path d="M12 3c1 5-4 6-3 10 1-2 3-3 3-3s6 3 5 7a5.6 5.6 0 0 1-10 0C4 12 7 6 12 3Z"/>',
  moon: '<path d="M20.5 13.7A9 9 0 0 1 10.3 3.5a9 9 0 1 0 10.2 10.2Z"/>',
  film: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4m10-8h4m-4 8h4"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  refresh: '<path d="M20 7a9 9 0 1 0 1 7M20 2v6h-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  heart: '<path d="M20.8 4.6a5.4 5.4 0 0 0-7.6 0L12 5.8l-1.2-1.2a5.4 5.4 0 0 0-7.6 7.6L12 21l8.8-8.8a5.4 5.4 0 0 0 0-7.6Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M9 3H4v18h5M9 12h12m-4-4 4 4-4 4"/>',
};

const icon = (name, className = '') => `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.sparkles}</svg>`;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const STORAGE = 'yoru.library.v1';
const SETTINGS = 'yoru.settings.v1';
const CATALOG_VOICE_LABELS = { anilibria: 'AniLibria', dreamcast: 'Dream Cast', anidub: 'AniDUB' };
const isLegacyAlias = alias => /^(?:anidub|animevost)-/.test(alias) && !/^anidub-[1-9]\d{0,6}$/.test(alias);
const main = $('#main');
const detailDialog = $('#detail-dialog');
const aboutDialog = $('#about-dialog');

function readStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}

const initialLibrary = readStorage(STORAGE, {});
const state = {
  home: null,
  library: { favorites: Array.isArray(initialLibrary.favorites) ? initialLibrary.favorites : [], history: initialLibrary.history && typeof initialLibrary.history === 'object' ? initialLibrary.history : {} },
  settings: { quality: '720', autoNext: true, volume: 0.8, speed: 1, ...readStorage(SETTINGS, {}) },
  items: new Map(),
  releases: new Map(),
  releasePending: new Map(),
  catalogs: new Map(),
  catalogPending: new Map(),
  catalogVoiceStatuses: new Map(),
  catalogVoiceController: null,
  catalogSession: null,
  catalogSelections: new Map(),
  detailVoiceController: null,
  releaseRecoveryController: null,
  voiceTransition: null,
  routeId: 0,
  detailId: 0,
  view: '',
  baseRoute: '/',
  detailReturn: '/',
  homeGenre: 'Всё',
  player: null,
  toastTimer: null,
  storageWarning: false,
};

function paintIcons(root = document) {
  $$('[data-icon]', root).forEach(element => { element.innerHTML = icon(element.dataset.icon); });
  $$('[data-progress]', root).forEach(element => { element.style.width = `${Math.max(0, Math.min(100, Number(element.dataset.progress) || 0))}%`; });
}

function remember(items) {
  for (const item of items) if (item?.alias) state.items.set(item.alias, item);
}

remember(state.library.favorites);
remember(Object.values(state.library.history).map(entry => entry.release));

function toast(text) {
  const target = $('#toast');
  target.textContent = text;
  target.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => target.classList.remove('visible'), 3200);
}

function saveStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch {
    if (!state.storageWarning) { state.storageWarning = true; toast('Браузер не разрешает сохранять историю. Она доступна до закрытия страницы.'); }
  }
}

function saveLibrary() {
  libraryChanged();
  updateFavoriteButtons();
}

function isFavorite(alias) {
  return state.library.favorites.some(item => item.alias === alias);
}

function summary(release) {
  const { episodes, members, restriction, stale, voiceContext, voiceContextExpiresAt, analysis, ageConfirmationRequired, ...item } = release;
  return item;
}

function updateFavoriteButtons() {
  const count = $('#favorite-count');
  count.textContent = state.library.favorites.length;
  count.hidden = !state.library.favorites.length;
  $$('[data-action="favorite"]').forEach(button => {
    const saved = isFavorite(button.dataset.alias);
    button.setAttribute('aria-pressed', String(saved));
    if (button.classList.contains('card-bookmark')) {
      button.classList.toggle('saved', saved);
      button.setAttribute('aria-label', saved ? 'Убрать из избранного' : 'Добавить в избранное');
      button.title = saved ? 'Убрать из избранного' : 'Добавить в избранное';
    } else {
      button.innerHTML = `${icon(saved ? 'check' : 'bookmark')}<span>${saved ? 'В избранном' : 'В избранное'}</span>`;
    }
  });
}

function toggleFavorite(alias) {
  const release = state.items.get(alias) || state.releases.get(alias);
  if (!release) return;
  const saved = isFavorite(alias);
  state.library.favorites = saved ? state.library.favorites.filter(item => item.alias !== alias) : [summary(release), ...state.library.favorites];
  saveLibrary();
  toast(saved ? 'Убрали из избранного' : 'Аниме теперь в твоём избранном');
  if (state.view === 'favorites') renderFavorites();
}

async function request(url, { timeout = 20_000, attempts = 2, signal } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      signal?.throwIfAborted();
      const response = await backendFetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const error = new Error(data?.error || 'Сервер не передал данные. Попробуй открыть страницу ещё раз.');
        error.status = response.status;
        error.code = data?.code;
        error.retryable = response.status >= 500 || !data;
        throw error;
      }
      return data;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error.retryable === false || attempt === attempts - 1) {
        if (['TimeoutError', 'AbortError'].includes(error.name) || error instanceof TypeError) throw new Error('Соединение прервалось или сервер отвечает слишком долго. Попробуй ещё раз.');
        throw error;
      }
    }
  }
}

async function loadRelease(alias, refresh = false) {
  if (!refresh && state.releases.has(alias)) return state.releases.get(alias);
  if (!refresh && state.releasePending.has(alias)) return state.releasePending.get(alias);
  const pending = request(`/data/release/${encodeURIComponent(alias)}${refresh ? '?refresh=1' : ''}`).then(release => {
    state.releases.set(alias, release);
    remember([release]);
    return release;
  });
  state.releasePending.set(alias, pending);
  try { return await pending; } finally { if (state.releasePending.get(alias) === pending) state.releasePending.delete(alias); }
}

async function loadCatalog(query) {
  const key = `/data/catalog?${query}`;
  const cached = state.catalogs.get(key);
  if (cached && Date.now() - cached.savedAt < (cached.value.sources?.some(source => source.status !== 'available') ? 15_000 : 120_000)) return cached.value;
  if (state.catalogPending.has(key)) return state.catalogPending.get(key);
  const pending = request(key).then(value => {
    state.catalogs.delete(key);
    state.catalogs.set(key, { value, savedAt: Date.now() });
    while (state.catalogs.size > 12) state.catalogs.delete(state.catalogs.keys().next().value);
    return value;
  });
  state.catalogPending.set(key, pending);
  try { return await pending; } finally { state.catalogPending.delete(key); }
}

async function requestVoice(player, route, options) {
  const renew = async () => {
    player.voiceContextRefresh ||= loadRelease(player.release.alias, true).then(release => {
      player.release.voiceContext = release.voiceContext;
      player.release.voiceContextExpiresAt = release.voiceContextExpiresAt;
    }).finally(() => { player.voiceContextRefresh = null; });
    await player.voiceContextRefresh;
  };
  if (player.release.voiceContext && player.release.voiceContextExpiresAt <= Date.now() + 5000) await renew();
  const url = () => route + (player.release.voiceContext ? `${route.includes('?') ? '&' : '?'}context=${encodeURIComponent(player.release.voiceContext)}` : '');
  try { return await request(url(), options); }
  catch (error) {
    if (error.status !== 409 || !player.release.voiceContext || options?.signal?.aborted) throw error;
    await renew();
    return request(url(), options);
  }
}

function parseRoute() {
  const hash = location.hash.slice(1) || '/';
  const separator = hash.indexOf('?');
  const pathname = (separator === -1 ? hash : hash.slice(0, separator)) || '/';
  return { pathname, params: new URLSearchParams(separator === -1 ? '' : hash.slice(separator + 1)), raw: hash };
}

function navigate(route) {
  const target = `#${route}`;
  if (location.hash === target) routeChanged();
  else location.hash = target;
}

function setNav(view) {
  $$('[data-nav]').forEach(link => {
    const active = link.dataset.nav === view;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  });
}

function pageLoading(text = 'Открываем новую историю…') {
  return `<div class="page-loading"><span class="spinner"></span><p>${escapeHTML(text)}</p></div>`;
}

function emptyState(title, text, symbol = 'search', action = 'catalog', button = 'Открыть каталог', extraAction = '') {
  return `<div class="empty-state"><span class="empty-icon">${icon(symbol)}</span><h2>${escapeHTML(title)}</h2><p>${escapeHTML(text)}</p>${action ? `<button class="button primary" type="button" data-action="${action}">${escapeHTML(button)}${icon('arrow-right')}</button>` : ''}${extraAction}</div>`;
}

function findOtherStudios(alias) {
  return state.items.get(alias)?.name ? `<button class="button secondary" type="button" data-action="find-anime" data-alias="${escapeHTML(alias)}">${icon('search')}Найти у других студий</button>` : '';
}

const releaseTitleKey = value => String(value || '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/\[[^\]]*\]/g, '').replace(/(?:\b(?:season|tv)\s*|сезон\s*)(\d+)/gi, '$1').replace(/[^\p{L}\p{N}]/gu, '');
const releaseSeasonNumber = item => Number(item.season) || Number(`${item.english || ''} ${item.name || ''}`.match(/(?:season\s*|сезон\s*)(\d+)|(\d+)(?:nd|rd|th)?\s+(?:season|сезон)/i)?.slice(1).find(Boolean)) || Number(item.english?.match(/\s([2-9]\d?)$/)?.[1]) || 1;
const releaseTypeKey = value => /фильм|movie/i.test(value || '') ? 'Фильм' : /ova/i.test(value || '') ? 'OVA' : /ona/i.test(value || '') ? 'ONA' : 'ТВ';

function matchingCatalogRelease(original, candidate, provider) {
  if (candidate.provider !== provider || !original.year || original.year !== candidate.year || original.animeId && candidate.animeId && original.animeId !== candidate.animeId) return false;
  if (releaseSeasonNumber(original) !== releaseSeasonNumber(candidate) || original.type && candidate.type && releaseTypeKey(original.type) !== releaseTypeKey(candidate.type)) return false;
  const validAlias = provider === 'anilibria' ? /^[a-z0-9][a-z0-9-]{0,179}$/i.test(candidate.alias) && !/^(?:dreamcast|anidub|animevost)-/.test(candidate.alias) : new RegExp(`^${provider}-[1-9]\\d{0,6}$`).test(candidate.alias);
  const titles = [original.name, original.english].filter(Boolean).map(releaseTitleKey);
  return validAlias && [candidate.name, candidate.english].filter(Boolean).some(title => titles.includes(releaseTitleKey(title)));
}

function renderReleaseRecovery(target, alias, error, { watch = false, episode, current } = {}) {
  state.releaseRecoveryController?.abort();
  const controller = state.releaseRecoveryController = new AbortController();
  const active = () => !controller.signal.aborted && current();
  const item = state.items.get(alias);
  const close = watch ? '' : `<button class="icon-button dialog-close" type="button" data-action="close-detail" aria-label="Закрыть">${icon('x')}</button>`;
  const retry = `<button class="button secondary" type="button" data-action="${watch ? 'retry-route' : 'retry-detail'}">${icon('refresh')}Повторить загрузку</button>`;
  if (!item?.name) {
    target.innerHTML = `${close}${emptyState('Не удалось открыть аниме', error.message, 'refresh', watch ? 'retry-route' : 'retry-detail', 'Попробовать ещё раз')}`;
    return;
  }
  const provider = Object.hasOwn(CATALOG_VOICE_LABELS, item.provider) ? item.provider : 'anilibria';
  document.title = `${item.name} — YORU`;
  if (!watch) target.setAttribute('aria-label', item.name);
  target.innerHTML = `${close}<div class="release-recovery"><div class="detail-hero"><div class="detail-layout">
    <img class="detail-poster" src="${escapeHTML(item.poster || '/assets/favicon.svg')}" alt="${escapeHTML(item.name)}"><div class="detail-copy">
    <span class="eyebrow">${icon('headphones')}ОЗВУЧКА ${escapeHTML(CATALOG_VOICE_LABELS[provider])}</span><h2>${escapeHTML(item.name)}</h2><p class="english-name">${escapeHTML(item.english)}</p>
    <div class="detail-meta"><span>${escapeHTML(item.year || '')}</span><span>${escapeHTML(item.type)}</span><span>Сезон ${escapeHTML(releaseSeasonNumber(item))}</span></div>
    <p class="source-notice" role="status">${escapeHTML(error.message)}</p><div class="detail-actions">${retry}${findOtherStudios(alias)}</div></div></div>
    ${item.description ? `<p class="detail-description">${escapeHTML(item.description)}</p>` : ''}</div>
    <section class="detail-episodes"><div class="detail-episodes-heading"><h3>Другие студии</h3></div><p class="release-recovery-status" role="status"></p><div class="release-alternatives"></div></section></div>`;
  const status = $('.release-recovery-status', target);
  const alternatives = $('.release-alternatives', target);
  if (item.restriction || error.status && error.status < 500 || !item.year) {
    status.textContent = 'Можно повторить загрузку или найти аниме по названию в каталоге.';
    return;
  }
  const providers = Object.keys(CATALOG_VOICE_LABELS).filter(value => value !== provider);
  const results = new Map(providers.map(value => [value, { pending: true, items: [] }]));
  const paint = () => {
    if (!active()) return;
    const values = [...results.values()];
    const candidates = values.flatMap(value => value.items);
    status.textContent = values.some(value => value.pending) ? 'Проверяем это аниме у других студий…' : candidates.length ? 'Нашли тот же сезон у других студий. Выбери озвучку, чтобы открыть описание и список серий.' : values.some(value => value.failed) ? 'Часть студий не ответила. Повтори загрузку или открой поиск по названию.' : 'Совпадающий релиз пока не найден. Можно открыть поиск по названию.';
    const number = Number(episode) || state.library.history[alias]?.episode;
    const requestedEpisode = Number.isFinite(number) && number > 0 && number <= 5000 ? number : '';
    alternatives.innerHTML = candidates.map(candidate => {
      const route = watch ? watchRoute(candidate.alias, requestedEpisode, candidate.provider) : `/anime/${candidate.alias}?voice=${candidate.provider}`;
      return `<a class="button primary release-alternative" href="#${escapeHTML(route)}">${icon(watch ? 'play' : 'headphones')}${watch ? 'Смотреть' : 'Открыть'} · ${escapeHTML(CATALOG_VOICE_LABELS[candidate.provider])}</a>`;
    }).join('');
  };
  paint();
  for (const alternative of providers) {
    const known = item.catalogSources?.filter(source => source.provider === alternative).map(source => ({ ...item, alias: source.alias, provider: alternative })) || [];
    if (known.some(candidate => matchingCatalogRelease(item, candidate, alternative))) {
      const matches = known.filter(candidate => matchingCatalogRelease(item, candidate, alternative));
      remember(matches);
      results.set(alternative, { items: matches });
      paint();
      continue;
    }
    const query = new URLSearchParams({ search: item.english || item.name, year: item.year, provider: alternative, page: '1' });
    request(`/data/catalog?${query}`, { timeout: 14_000, attempts: 1, signal: controller.signal }).then(result => {
      if (!active()) return;
      const matches = (result.items || []).filter(candidate => matchingCatalogRelease(item, candidate, alternative)).slice(0, 2);
      remember(matches);
      results.set(alternative, { items: matches });
    }).catch(() => {
      if (active()) results.set(alternative, { items: [], failed: true });
    }).finally(paint);
  }
}

function catalogVoiceState(alias, provider, at = state.catalogSession?.startedAt || Date.now()) {
  const item = state.releases.get(alias) || state.items.get(alias);
  if (item?.catalogSources?.some(source => source.provider === provider)) return 'available';
  if (provider === (item?.provider || 'anilibria')) return item?.restriction ? 'unavailable' : 'available';
  const cached = state.catalogVoiceStatuses.get(alias)?.[provider];
  return cached && cached.expiresAt > at ? cached.status : 'pending';
}

function cacheCatalogVoice(alias, provider, result) {
  const voice = result.voices?.find(item => item.provider === provider && item.episodes.length);
  const reason = result.unavailable?.find(item => item.provider === provider)?.reason;
  const status = voice ? 'available' : reason === 'unreachable' ? 'unreachable' : 'unavailable';
  const ttl = status === 'available' ? 10 * 60_000 : status === 'unavailable' ? 2 * 60_000 : 15_000;
  const cached = state.catalogVoiceStatuses.get(alias) || {};
  cached[provider] = { status, voice, expiresAt: Date.now() + ttl };
  state.catalogVoiceStatuses.delete(alias);
  state.catalogVoiceStatuses.set(alias, cached);
  while (state.catalogVoiceStatuses.size > 400) state.catalogVoiceStatuses.delete(state.catalogVoiceStatuses.keys().next().value);
}

function voiceStatusSuffix(status) {
  return status === 'pending' ? ' · проверяем…' : status === 'unavailable' ? ' · не найдена' : status === 'unreachable' ? ' · нет ответа' : '';
}

function catalogVoicePicker(item) {
  const preferred = state.catalogSelections.get(item.alias) || state.catalogSession?.options.provider || state.settings.voice;
  const selected = Object.hasOwn(CATALOG_VOICE_LABELS, preferred) && catalogVoiceState(item.alias, preferred) === 'available' ? preferred : item.provider || 'anilibria';
  const providers = state.catalogSession?.independent ? Object.entries(CATALOG_VOICE_LABELS).filter(([provider]) => item.catalogSources?.some(source => source.provider === provider) || provider === item.provider) : Object.entries(CATALOG_VOICE_LABELS);
  return `<div class="card-voice-picker"><label><span>Озвучка</span><select class="catalog-voice-select" data-alias="${escapeHTML(item.alias)}" aria-label="Озвучка для ${escapeHTML(item.name)}">${providers.map(([provider, label]) => {
    const status = catalogVoiceState(item.alias, provider);
    return `<option value="${provider}"${provider === selected ? ' selected' : ''}${status !== 'available' ? ' disabled' : ''}>${label}${voiceStatusSuffix(status)}</option>`;
  }).join('')}</select></label><button class="catalog-watch" type="button" data-action="catalog-watch" data-alias="${escapeHTML(item.alias)}" aria-label="Смотреть: ${escapeHTML(item.name)}" title="Смотреть в выбранной озвучке">${icon('play')}</button></div>`;
}

function animeCard(item, { catalog = false } = {}) {
  const alias = escapeHTML(item.alias);
  const saved = isFavorite(item.alias);
  const legacy = isLegacyAlias(item.alias);
  return `<article class="anime-card"${catalog ? ` data-alias="${alias}"` : ''}>
    <button type="button" class="poster-button" data-action="${legacy ? 'find-anime' : 'details'}" data-alias="${alias}" aria-label="Подробнее: ${escapeHTML(item.name)}">
      <img src="${escapeHTML(legacy ? '/assets/favicon.svg' : item.poster || '/assets/favicon.svg')}" alt="${escapeHTML(item.name)}" loading="lazy" decoding="async" width="350" height="500">
      ${item.rating ? `<span class="card-rating">${icon('star')}${Number(item.rating).toFixed(1)}</span>` : ''}
      ${/18\s*\+|21\s*\+|^R\+|^Rx/i.test(item.age || '') ? '<span class="card-age">18+</span>' : ''}
      <span class="poster-play">${icon('play')}</span>
      <span class="card-episodes">${icon('film')}${item.total ? item.type === 'Фильм' ? 'Полный фильм' : `${escapeHTML(item.total)} ${plural(item.total, ['серия', 'серии', 'серий'])}` : item.ongoing ? 'Онгоинг' : 'Скоро'}</span>
      ${item.ongoing ? '<span class="card-ongoing" title="Онгоинг"></span>' : ''}
    </button>
    <button class="card-bookmark${saved ? ' saved' : ''}" type="button" data-action="favorite" data-alias="${alias}" aria-pressed="${saved}" aria-label="${saved ? 'Убрать из избранного' : 'Добавить в избранное'}" title="${saved ? 'Убрать из избранного' : 'Добавить в избранное'}">${icon('bookmark')}</button>
    <button class="card-name" type="button" data-action="${legacy ? 'find-anime' : 'details'}" data-alias="${alias}">${escapeHTML(item.name)}</button>
     <p class="card-info"><span>${escapeHTML(item.year || '')}</span><i></i><span class="card-genre">${escapeHTML(item.genres?.[0] || item.type)}</span></p>${catalog ? catalogVoicePicker(item) : legacy ? '<p class="card-voice">Найти в AniLibria</p>' : ''}
  </article>`;
}

function progressCard(entry, removable = false) {
  const release = entry.release;
  const alias = escapeHTML(release.alias);
  const position = entry.completed ? 0 : entry.position || 0;
  const progress = entry.duration ? position / entry.duration * 100 : 0;
  const remaining = Math.max(1, Math.ceil(((entry.duration || 1440) - position) / 60));
  const legacy = isLegacyAlias(release.alias);
  const label = legacy ? 'Найти эту историю в AniLibria' : entry.completed ? `Серия ${entry.episode} просмотрена` : `Серия ${entry.episode} · осталось ${remaining} мин`;
  const card = `<button class="continue-card" type="button" data-action="${legacy ? 'find-anime' : 'watch'}" data-alias="${alias}">
    <div class="continue-image"><img src="${escapeHTML(legacy ? '/assets/favicon.svg' : entry.preview || release.poster)}" alt="" loading="lazy"><span>${icon('play')}</span></div>
    <div class="continue-copy"><h3>${escapeHTML(release.name)}</h3><p>${label}</p><div class="progress-track"><span data-progress="${progress}"></span></div></div>
  </button>`;
  return removable ? `<div class="history-item">${card}<button class="remove-history" type="button" data-action="remove-history" data-alias="${alias}" aria-label="Удалить из истории: ${escapeHTML(release.name)}" title="Удалить из истории">${icon('x')}</button></div>` : card;
}

function historyEntries() {
  return Object.values(state.library.history).filter(entry => entry?.release?.alias).sort((a, b) => b.updatedAt - a.updatedAt);
}

function renderHome() {
  state.view = 'home';
  setNav('home');
  document.title = 'YORU — время для аниме';
  const home = state.home;
  if (!home) { main.innerHTML = pageLoading(); return; }
  const featured = home.popular.find(item => item.alias === home.featured) || home.popular[0];
  const genres = ['Всё', 'Приключения', 'Экшен', 'Фэнтези', 'Романтика', 'Комедия'];
  const filtered = home.popular.filter(item => state.homeGenre === 'Всё' || item.genres.includes(state.homeGenre));
  const ongoing = home.latest.filter(item => item.ongoing).slice(0, 6);
  const history = historyEntries().filter(entry => !entry.completed || entry.episode < entry.release.total).slice(0, 3);
  const alias = escapeHTML(featured.alias);
  main.innerHTML = `
    <div class="home-intro"><div><p class="eyebrow">ТВОЁ ВРЕМЯ ДЛЯ АНИМЕ</p><h2>Оставь день за кадром<span class="accent">.</span></h2></div><span class="home-intro-note">Зимние вечера — для аниме</span></div>
    <section class="hero" aria-labelledby="hero-title">
      <picture><source media="(max-width: 760px)" srcset="/assets/frieren-mobile.webp"><img class="hero-image" src="/assets/frieren-hero.webp" alt="Фрирен с волшебным посохом под синим небом" fetchpriority="high" width="1920" height="1080"></picture>
      <img class="hero-garland" src="/assets/winter-garland.svg" width="680" height="180" alt="" aria-hidden="true" decoding="async">
      <div class="hero-voice">${icon('headphones')}AniLibria<span class="online-dot"></span></div>
      <div class="hero-content">
        <p class="eyebrow"><span class="hero-pick">ВЫБОР YORU</span>ИСТОРИЯ, КОТОРАЯ ОСТАНЕТСЯ С ТОБОЙ</p>
        <h1 id="hero-title">${featured.alias === 'sousou-no-frieren' ? '<span class="hero-title-prefix">Провожающая в последний путь</span>Фрирен' : escapeHTML(featured.name)}</h1>
        <div class="hero-meta"><span class="rating">${icon('star')}${Number(featured.rating).toFixed(1)}</span><i class="meta-divider"></i><span>${escapeHTML(featured.year)}</span><span>${escapeHTML(featured.total)} серий</span><span>Фэнтези</span><span class="age-label">${escapeHTML(featured.age)}</span></div>
        <p class="hero-description">Большое путешествие закончилось. Но для эльфийской волшебницы самое важное только начинается — понять тех, кто был рядом.</p>
        <div class="hero-actions"><button class="button primary" type="button" data-action="watch" data-alias="${alias}">${icon('play', 'fill-play')}Смотреть аниме</button><button class="button secondary" type="button" data-action="favorite" data-alias="${alias}" aria-pressed="${isFavorite(featured.alias)}">${icon(isFavorite(featured.alias) ? 'check' : 'bookmark')}<span>${isFavorite(featured.alias) ? 'В избранном' : 'В избранное'}</span></button></div>
      </div>
      <div class="hero-bottom"><span class="hero-label">НЕКОТОРЫЕ ПУТЕШЕСТВИЯ ТОЛЬКО НАЧИНАЮТСЯ</span><span class="hero-counter"><b>01</b><i></i>ВЫБОР НА ВЕЧЕР</span></div>
    </section>
    ${history.length ? `<section class="section"><div class="section-head"><div class="section-title">${icon('history')}<h2>На том же месте</h2></div><a class="section-link" href="#/history">Вся история${icon('arrow-right')}</a></div><div class="continue-grid">${history.map(entry => progressCard(entry)).join('')}</div></section>` : ''}
    <section class="section" id="popular-section" aria-labelledby="popular-title">
      <div class="section-head"><div><p class="eyebrow">СОБРАЛИ ДЛЯ ТЕБЯ</p><div class="section-title"><h2 id="popular-title">Стоит твоего вечера</h2><span>${icon('sparkles')}</span></div><p class="section-subtitle">Истории, к которым хочется возвращаться</p></div><a class="section-link" href="#/catalog">Весь каталог${icon('arrow-right')}</a></div>
      <div class="genre-row" aria-label="Жанры подборки">${genres.map(genre => `<button class="genre-pill${state.homeGenre === genre ? ' active' : ''}" type="button" data-action="home-genre" data-genre="${genre}" aria-pressed="${state.homeGenre === genre}">${genre}</button>`).join('')}</div>
      <div class="anime-grid home-grid">${filtered.slice(0, 6).map(animeCard).join('')}</div>
      ${!filtered.length ? emptyState('Ещё больше историй — в каталоге', 'Выбери жанр в полном каталоге, чтобы найти аниме по настроению.', 'sparkles') : ''}
    </section>
    ${ongoing.length ? `<section class="section" aria-labelledby="ongoing-title"><div class="section-head"><div><div class="section-title"><span class="status-dot"></span><h2 id="ongoing-title">Сейчас в озвучке</h2></div><p class="section-subtitle">Встречаем новые серии вместе</p></div><a class="section-link" href="#/catalog">Все обновления${icon('arrow-right')}</a></div><div class="anime-grid home-grid">${ongoing.map(animeCard).join('')}</div></section>` : ''}`;
  paintIcons(main);
  addMoodCards();
  decorateHome();
}

function renderFavorites() {
  state.view = 'favorites';
  setNav('favorites');
  document.title = 'Избранное — YORU';
  const items = state.library.favorites;
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">ТВОЯ ЛИЧНАЯ КОЛЛЕКЦИЯ</p><h1>Любимое — рядом<span class="accent">.</span></h1><p>${items.length ? `${items.length} ${plural(items.length, ['история', 'истории', 'историй'])}, к которым хочется вернуться` : 'Все твои любимые истории будут здесь'}</p></div></div>${items.length ? `<div class="anime-grid">${items.map(animeCard).join('')}</div>` : emptyState('Здесь поселятся любимые герои', 'Нажми на закладку у любого аниме — и оно останется в твоей коллекции. Без регистрации, в этом браузере.', 'bookmark')}`;
}

function plural(number, words) {
  const n = Math.abs(number) % 100;
  return n > 10 && n < 20 ? words[2] : words[n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2];
}

function renderHistory() {
  state.view = 'history';
  setNav('history');
  document.title = 'История просмотра — YORU';
  const entries = historyEntries();
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">НА ТОМ ЖЕ МЕСТЕ</p><h1>Твоя история<span class="accent">.</span></h1><p>Вернись к героям с той минуты, на которой остановился</p></div>${entries.length ? '<button class="section-link" type="button" data-action="clear-history">Очистить историю</button>' : ''}</div>${entries.length ? `<div class="history-grid">${entries.map(entry => progressCard(entry, true)).join('')}</div>` : emptyState('У каждой истории есть начало', 'Посмотри первую серию, и она появится здесь. Мы запомним место, на котором ты остановишься.', 'history')}`;
  paintIcons(main);
}

function catalogRoute(options) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) if (value && value !== '1' && value !== 'FRESH_AT_DESC') params.set(key, value);
  return `/catalog${params.size ? `?${params}` : ''}`;
}

async function renderCatalog(params, requestId) {
  state.view = 'catalog';
  setNav('catalog');
  state.catalogVoiceController?.abort();
  state.catalogSession = null;
  const options = { q: params.get('q') || '', genre: params.get('genre') || '', year: params.get('year') || '', sort: params.get('sort') || 'FRESH_AT_DESC', page: params.get('page') || '1', provider: Object.hasOwn(CATALOG_VOICE_LABELS, params.get('provider')) ? params.get('provider') : '' };
  $('#global-search').value = options.q;
  document.title = `${options.q ? `Поиск: ${options.q}` : 'Каталог аниме'} — YORU`;
  const genres = state.home?.references?.genres || [];
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: currentYear - 1979 }, (_, index) => currentYear - index);
   main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">КАТАЛОГ YORU</p><h1>${options.q ? `Ищем «${escapeHTML(options.q)}»` : 'Найди свою историю'}<span class="accent">.</span></h1><p>Знакомая классика и новые открытия — в любимой озвучке.</p></div></div>
    <form class="filter-panel" id="catalog-filters">
      <label>Озвучка<select name="provider" aria-label="Озвучка в каталоге"><option value="">Все озвучки</option>${Object.entries(CATALOG_VOICE_LABELS).map(([provider, label]) => `<option value="${provider}"${options.provider === provider ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Жанр<select name="genre" aria-label="Жанр"><option value="">Любой жанр</option>${genres.map(genre => `<option value="${escapeHTML(genre.value)}"${options.genre === String(genre.value) ? ' selected' : ''}>${escapeHTML(genre.title)}</option>`).join('')}</select></label>
      <label>Год<select name="year" aria-label="Год выхода"><option value="">Любой год</option>${years.map(year => `<option value="${year}"${options.year === String(year) ? ' selected' : ''}>${year}</option>`).join('')}</select></label>
      <label class="filter-sort">Показывать<select name="sort" aria-label="Сортировка"><option value="FRESH_AT_DESC"${options.sort === 'FRESH_AT_DESC' ? ' selected' : ''}>Недавно обновлённые</option><option value="RATING_DESC"${options.sort === 'RATING_DESC' ? ' selected' : ''}>По рейтингу</option><option value="YEAR_DESC"${options.sort === 'YEAR_DESC' ? ' selected' : ''}>Сначала новые</option><option value="YEAR_ASC"${options.sort === 'YEAR_ASC' ? ' selected' : ''}>Сначала классика</option></select></label>
      ${options.q || options.genre || options.year || options.provider || options.sort !== 'FRESH_AT_DESC' ? '<button class="filter-reset" type="button" data-action="catalog">Сбросить</button>' : ''}
     </form><div id="catalog-results" aria-live="polite">${pageLoading('Заглядываем в каталог…')}</div>`;
   const query = new URLSearchParams({ search: options.q, genre: options.genre, year: options.year, sort: options.sort, page: options.page });
  try {
    if (options.provider) query.set('provider', options.provider);
    const result = await loadCatalog(query);
    if (requestId !== state.routeId) return;
    remember(result.items);
    const pageSize = result.pageSize || 30;
    const pages = result.pages || Math.max(1, Math.ceil(result.total / pageSize));
    const page = Number(options.page) || 1;
    const pagination = pages > 1 ? `<nav class="pagination" aria-label="Страницы каталога"><button class="button secondary" type="button" data-action="catalog-page" data-page="${page - 1}"${page <= 1 ? ' disabled' : ''}>${icon('chevron-left')}Назад</button><span>${page} из ${pages}</span><button class="button secondary" type="button" data-action="catalog-page" data-page="${page + 1}"${page >= pages ? ' disabled' : ''}>Дальше${icon('chevron-right')}</button></nav>` : '';
    const heading = `${result.totalApproximate ? 'около ' : ''}${result.total.toLocaleString('ru-RU')} аниме`;
    // Cache expiry applies when entering a page. Results stay settled while
    // slower batches finish, so earlier outages never become endless spinners.
    const session = state.catalogSession = { items: result.items, options, independent: result.independent, startedAt: Date.now(), controller: new AbortController() };
    state.catalogVoiceController = session.controller;
    $('#catalog-results').innerHTML = `${result.stale ? '<div class="source-notice">Источник сейчас недоступен. Показываем сохранённый каталог.</div>' : ''}<p class="result-count">Нашлось <strong>${heading}</strong><span>·</span><span>AniLibria · Dream Cast · AniDUB</span></p>${result.items.length ? `<div id="catalog-voice-status" class="catalog-voice-status" role="status"></div><div class="anime-grid">${result.items.map(item => animeCard(item, { catalog: true })).join('')}</div><p id="catalog-voice-empty" class="source-notice" hidden>На этой странице выбранная озвучка не найдена. Попробуй следующую страницу, поиск по названию или другую студию.</p>` : emptyState('Пока не нашлось', 'Попробуй другое название, русский или английский вариант, или убери фильтры.', 'search', 'catalog', 'Сбросить поиск')}${pagination}`;
    if (result.independent) {
      const unavailable = result.sources.filter(source => source.status !== 'available');
      if (unavailable.length) {
        const notice = document.createElement('p'); notice.className = 'source-notice'; notice.setAttribute('role', 'status');
        notice.textContent = unavailable.map(source => `${source.voice}: ${source.status === 'stale' ? 'сохранённый каталог' : 'источник не ответил'}`).join('. ') + '. Остальные результаты доступны. ';
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'section-link'; retry.dataset.action = 'retry-catalog'; retry.textContent = 'Повторить поиск'; notice.append(retry);
        $('#catalog-results').prepend(notice);
      }
      const status = $('#catalog-voice-status');
      if (status) status.textContent = 'Результаты из собственных каталогов студий. Все озвучки аниме можно проверить в описании.';
    } else if (result.items.length) { paintCatalogVoices(session); checkCatalogVoices(session); }
  } catch (error) {
    if (requestId === state.routeId) $('#catalog-results').innerHTML = emptyState('Каталог немного задерживается', error.message, 'refresh', 'retry-route', 'Попробовать ещё раз');
  }
}

function paintCatalogVoices(session) {
  if (state.catalogSession !== session || session.controller.signal.aborted) return;
  const provider = session.options.provider;
  let pending = 0, matched = 0, failed = 0;
  for (const card of $$('#catalog-results .anime-card')) {
    const alias = card.dataset.alias;
    const status = provider ? catalogVoiceState(alias, provider) : 'available';
    card.hidden = Boolean(provider && status === 'unavailable');
    card.classList.toggle('voice-pending', Boolean(provider && status === 'pending'));
    const select = $('.catalog-voice-select', card);
    for (const option of select.options) {
      const value = catalogVoiceState(alias, option.value);
      option.disabled = value !== 'available';
      option.textContent = CATALOG_VOICE_LABELS[option.value] + voiceStatusSuffix(value);
    }
    const preferred = state.catalogSelections.get(alias) || provider || state.settings.voice;
    if (Object.hasOwn(CATALOG_VOICE_LABELS, preferred) && catalogVoiceState(alias, preferred) === 'available') select.value = preferred;
    else if (select.selectedOptions[0]?.disabled) select.value = 'anilibria';
    const button = $('.catalog-watch', card);
    button.disabled = Boolean(provider && status !== 'available');
    button.title = `Смотреть · ${CATALOG_VOICE_LABELS[select.value]}`;
    if (status === 'available') matched++;
    const checks = provider ? [provider] : ['dreamcast', 'anidub'];
    if (checks.some(value => catalogVoiceState(alias, value) === 'pending')) pending++;
    if (checks.some(value => catalogVoiceState(alias, value) === 'unreachable')) failed++;
  }
  const status = $('#catalog-voice-status');
  status.textContent = provider ? `${CATALOG_VOICE_LABELS[provider]}: найдено ${matched} на этой странице.` : 'Озвучки проверяются для аниме на этой странице.';
  if (pending) status.append(` Проверяем ещё: ${pending}.`);
  if (failed) {
    status.append(' Часть источников не ответила. ');
    const retry = document.createElement('button'); retry.type = 'button'; retry.dataset.action = 'retry-catalog-voices'; retry.textContent = 'Повторить проверку'; status.append(retry);
  }
  $('#catalog-voice-empty').hidden = !provider || Boolean(matched || pending || failed);
}

async function checkCatalogVoices(session) {
  const { items, options, controller } = session;
  const current = () => state.catalogSession === session && !controller.signal.aborted;
  await Promise.allSettled(['dreamcast', 'anidub'].map(async provider => {
    const unchecked = items.filter(item => catalogVoiceState(item.alias, provider) === 'pending');
    for (let offset = 0; offset < unchecked.length && current(); offset += 4) {
      const batch = unchecked.slice(offset, offset + 4);
      const query = new URLSearchParams({ search: options.q, genre: options.genre, year: options.year, sort: options.sort, page: options.page, provider });
      batch.forEach(item => query.append('alias', item.alias));
      try {
        const result = await request(`/data/catalog-voices?${query}`, { timeout: 48_000, attempts: 1, signal: controller.signal });
        if (!current()) return;
        for (const item of batch) cacheCatalogVoice(item.alias, provider, result.items?.find(value => value.alias === item.alias) || { unavailable: [{ provider, reason: 'unreachable' }] });
      } catch {
        if (!current()) return;
        for (const item of batch) cacheCatalogVoice(item.alias, provider, { unavailable: [{ provider, reason: 'unreachable' }] });
      }
      paintCatalogVoices(session);
    }
  }));
}

function closeDetail() {
  navigate(state.detailReturn || '/');
}

function chosenCatalogVoice(alias) {
  const selected = state.catalogSelections.get(alias) || state.catalogSession?.options.provider || state.items.get(alias)?.provider;
  return Object.hasOwn(CATALOG_VOICE_LABELS, selected) ? selected : '';
}

function watchRoute(alias, episode, voice = chosenCatalogVoice(alias)) {
  const params = new URLSearchParams();
  if (episode) params.set('episode', episode);
  if (Object.hasOwn(CATALOG_VOICE_LABELS, voice)) params.set('voice', voice);
  return `/watch/${catalogSourceAlias(alias, voice)}${params.size ? `?${params}` : ''}`;
}

function catalogSourceAlias(alias, provider) {
  const known = state.items.get(alias)?.catalogSources?.find(source => source.provider === provider)?.alias;
  if (known) return known;
  const voice = state.catalogVoiceStatuses.get(alias)?.[provider]?.voice;
  try {
    const url = new URL(voice?.sourceUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return alias;
    if (provider === 'dreamcast' && url.hostname === 'dreamerscast.com') {
      const id = url.pathname.match(/^\/home\/release\/([1-9]\d{0,6})-[a-z0-9-]+$/i)?.[1];
      if (id) return `dreamcast-${id}`;
    }
    if (provider === 'anidub' && /^(?:www\.)?anidub\.com$/.test(url.hostname)) {
      const id = url.pathname.match(/^\/([1-9]\d{0,6})-[^/]+\.html$/)?.[1];
      if (id) return `anidub-${id}`;
    }
    if (provider === 'anilibria' && /^(?:www\.)?(?:aniliberty|anilibria)\.top$/.test(url.hostname)) {
      const nativeAlias = url.pathname.match(/^\/anime\/releases\/([a-z0-9][a-z0-9-]{0,179})$/i)?.[1];
      if (nativeAlias && !/^(?:dreamcast|anidub|animevost)-/.test(nativeAlias)) return nativeAlias;
    }
  } catch { /* No independently verified studio identity yet. */ }
  return alias;
}

async function openDetail(alias) {
  const requestId = ++state.detailId;
  state.detailVoiceController?.abort();
  state.releaseRecoveryController?.abort();
  const requestedVoice = parseRoute().params.get('voice');
  if (Object.hasOwn(CATALOG_VOICE_LABELS, requestedVoice)) state.catalogSelections.set(alias, requestedVoice);
  detailDialog.innerHTML = `<button class="icon-button dialog-close" type="button" data-action="close-detail" aria-label="Закрыть">${icon('x')}</button>${pageLoading()}`;
  if (!detailDialog.open) detailDialog.showModal();
  syncDialogBody();
  try {
    const release = await loadRelease(alias);
    if (requestId !== state.detailId || !detailDialog.open) return;
    const saved = state.library.history[alias];
    const available = release.episodes.some(episodeAvailable);
    detailDialog.setAttribute('aria-label', release.name);
    detailDialog.innerHTML = `<button class="icon-button dialog-close" type="button" data-action="close-detail" aria-label="Закрыть">${icon('x')}</button>
      <div class="detail-hero"><div class="detail-layout"><img class="detail-poster" src="${escapeHTML(release.poster)}" alt="${escapeHTML(release.name)}"><div class="detail-copy">
      <span class="eyebrow">${icon('headphones')}ОЗВУЧКА ${escapeHTML(release.voice || 'AniLibria')}</span><h2>${escapeHTML(release.name)}</h2><p class="english-name">${escapeHTML(release.english)}</p>
      <div class="detail-meta">${release.rating ? `<span class="rating">${icon('star')}${release.rating.toFixed(1)}</span>` : ''}<span>${escapeHTML(release.year)}</span><span>${escapeHTML(release.type)}</span><span>${escapeHTML(release.total)} серий</span><span>${escapeHTML(release.duration)} мин</span><span class="age-label">${escapeHTML(release.age)}</span></div>
      <div class="detail-genres">${release.genres.map(genre => `<span>${escapeHTML(genre)}</span>`).join('')}</div><div class="detail-actions"><button class="button primary" type="button" data-action="watch" data-alias="${escapeHTML(alias)}"${!available ? ' hidden' : ''}>${icon('play', 'fill-play')}${saved ? 'Продолжить' : 'Смотреть'}</button><button class="button secondary" type="button" data-action="favorite" data-alias="${escapeHTML(alias)}" aria-pressed="${isFavorite(alias)}">${icon(isFavorite(alias) ? 'check' : 'bookmark')}<span>${isFavorite(alias) ? 'В избранном' : 'В избранное'}</span></button></div></div></div>
      <p class="detail-description">${escapeHTML(release.description)}</p>${release.members.length ? `<p class="detail-members"><strong>Знакомые голоса:</strong> ${release.members.map(escapeHTML).join(', ')}</p>` : ''}${release.stale ? '<p class="source-notice">Показываем сохранённые данные. Источник временно недоступен.</p>' : ''}</div>
      <section class="detail-episodes"><div class="detail-episodes-heading"><h3>Устраивайся поудобнее</h3><span>${release.episodes.length} из ${escapeHTML(release.total)} серий</span></div><div class="episodes-grid">${release.episodes.map(episode => `<button class="episode-number${saved && saved.episode >= episode.number ? ' seen' : ''}" type="button" data-action="watch" data-alias="${escapeHTML(alias)}" data-episode="${escapeHTML(episode.number)}" title="${escapeHTML(episode.number)}. ${escapeHTML(episode.name)}"${!episodeAvailable(episode) ? ' disabled' : ''}>${escapeHTML(episode.number)}</button>`).join('')}</div>
      <p class="source-notice detail-unavailable"${available ? ' hidden' : ''}>${release.restriction ? 'Просмотр этого релиза ограничен источником.' : 'Доступных серий у этой студии пока нет. Проверяем остальные озвучки.'}</p><a class="detail-source" href="${escapeHTML(release.sourceUrl)}" target="_blank" rel="noopener noreferrer">Страница ${escapeHTML(release.voice || 'AniLibria')}${icon('arrow-up-right')}</a></section>`;
    document.title = `${release.name} — YORU`;
    loadDetailVoices(release, requestId);
    $('.dialog-close', detailDialog)?.focus({ preventScroll: true });
  } catch (error) {
    if (requestId !== state.detailId || !detailDialog.open) return;
    renderReleaseRecovery(detailDialog, alias, error, { current: () => requestId === state.detailId && detailDialog.open });
  }
}

async function loadDetailVoices(release, requestId) {
  if (release.restriction) return;
  const controller = state.detailVoiceController = new AbortController();
  const startedAt = Date.now();
  const statusFor = provider => {
    const result = state.catalogVoiceStatuses.get(release.alias)?.[provider];
    return result?.expiresAt > startedAt ? result.status : 'pending';
  };
  const current = () => requestId === state.detailId && detailDialog.open && !controller.signal.aborted;
  const label = document.createElement('label'); label.className = 'detail-voice-picker';
  label.innerHTML = `<span>Озвучка</span><select id="detail-voice-select" data-alias="${escapeHTML(release.alias)}" aria-label="Озвучка аниме"></select>`;
  const status = document.createElement('p'); status.className = 'detail-voice-status'; status.setAttribute('role', 'status');
  const actions = $('.detail-actions', detailDialog);
  actions.before(label, status);
  const select = $('select', label);
  const paint = () => {
    if (!current()) return;
    const available = release.episodes.some(episodeAvailable);
    const primary = release.provider || 'anilibria';
    const preferred = chosenCatalogVoice(release.alias) || state.settings.voice || primary;
    select.innerHTML = Object.entries(CATALOG_VOICE_LABELS).map(([provider, name]) => {
      const value = provider === primary ? available ? 'available' : 'unavailable' : statusFor(provider);
      return `<option value="${provider}"${provider === preferred ? ' selected' : ''}${value !== 'available' ? ' disabled' : ''}>${name}${voiceStatusSuffix(value)}</option>`;
    }).join('');
    if (select.selectedOptions[0]?.disabled) select.value = [...select.options].find(option => !option.disabled)?.value || primary;
    const others = Object.keys(CATALOG_VOICE_LABELS).filter(provider => provider !== primary);
    const pending = others.some(provider => statusFor(provider) === 'pending');
    const failed = others.some(provider => statusFor(provider) === 'unreachable');
    status.textContent = pending ? 'Проверяем остальные студии…' : failed ? 'Часть источников не ответила. Повтори проверку в плеере.' : 'Выбранная озвучка откроется в плеере.';
    const numbers = select.value === primary ? release.episodes.filter(episodeAvailable).map(episode => episode.number) : state.catalogVoiceStatuses.get(release.alias)?.[select.value]?.voice?.episodes || [];
    $('.detail-actions [data-action="watch"]', detailDialog).hidden = !numbers.length;
    $('.detail-unavailable', detailDialog).hidden = Boolean(numbers.length);
    if (!numbers.length) $('.detail-unavailable', detailDialog).textContent = pending ? 'Проверяем серии у остальных студий…' : failed ? 'Часть студий не ответила. Повтори проверку позже или открой страницу источника.' : 'Доступных серий пока нет. Можно открыть страницу источника.';
    $('.episodes-grid', detailDialog).innerHTML = numbers.map(number => `<button class="episode-number" type="button" data-action="watch" data-alias="${escapeHTML(release.alias)}" data-episode="${number}" aria-label="Серия ${number}">${number}</button>`).join('');
    const eyebrow = $('.detail-copy .eyebrow', detailDialog);
    eyebrow.innerHTML = `${icon('headphones')}ВЫБИРАЙ ОЗВУЧКУ`;
  };
  select.addEventListener('change', () => {
    state.catalogSelections.set(release.alias, select.value);
    paint();
  });
  paint();
  await Promise.allSettled(Object.keys(CATALOG_VOICE_LABELS).filter(provider => provider !== (release.provider || 'anilibria') && statusFor(provider) === 'pending').map(async provider => {
    try {
      const result = await requestVoice({ release }, `/data/voices/${encodeURIComponent(release.alias)}?provider=${provider}`, { timeout: 26_000, attempts: 1, signal: controller.signal });
      if (!current()) return;
      cacheCatalogVoice(release.alias, provider, result);
    } catch {
      if (!current()) return;
      cacheCatalogVoice(release.alias, provider, { unavailable: [{ provider, reason: 'unreachable' }] });
    }
    paint();
  }));
}

function syncDialogBody() {
   document.body.classList.toggle('dialog-open', $$('dialog').some(dialog => dialog.open));
}

function savedEpisode(release) {
  const saved = state.library.history[release.alias];
  if (!saved) return release.episodes[0]?.number || 1;
  if (saved.completed) {
    const next = release.episodes.find(episode => episode.number > saved.episode);
    if (next) return next.number;
  }
  return saved.episode;
}

async function renderWatch(alias, params, requestId) {
  state.view = 'watch';
  setNav('');
  if (state.player?.release.alias === alias) {
    const episode = Number(params.get('episode')) || savedEpisode(state.player.release);
    const voice = params.get('voice');
    const provider = Object.hasOwn(CATALOG_VOICE_LABELS, voice) ? voice : state.player.provider;
    if (episode !== state.player.episode?.number || provider !== state.player.provider) selectEpisode(episode, { provider });
    return;
  }
  teardownPlayer();
  main.innerHTML = pageLoading('Готовим следующую серию…');
  try {
    const [release] = await Promise.all([loadRelease(alias), loadPlayerControls()]);
    if (requestId !== state.routeId) return;
    if (release.restriction) {
      main.innerHTML = `${emptyState('Серии ещё не доступны', 'Источник ограничил просмотр этого релиза. Подробности можно посмотреть на странице студии.', 'film', '', '')}<div class="section-head"><a class="button secondary" href="#/anime/${escapeHTML(alias)}">${icon('arrow-left')}К описанию аниме</a><a class="button primary" href="${escapeHTML(release.sourceUrl)}" target="_blank" rel="noopener noreferrer">Открыть ${escapeHTML(release.voice || 'AniLibria')}${icon('arrow-up-right')}</a></div>`;
      return;
    }
    if ((release.ageConfirmationRequired ?? (!release.age || /18\s*\+|21\s*\+|^R\+|^Rx/i.test(release.age))) && !adultToken()) {
      renderAgeConfirmation(release);
      return;
    }
    const transition = state.voiceTransition?.alias === alias && state.voiceTransition.episode === Number(params.get('episode')) ? state.voiceTransition : null;
    state.voiceTransition = null;
    main.innerHTML = watchMarkup(release);
    const video = $('#anime-video');
    video.volume = Number.isFinite(Number(state.settings.volume)) ? Math.max(0, Math.min(1, Number(state.settings.volume))) : 0.8;
    video.muted = Boolean(state.settings.muted);
    video.playbackRate = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].includes(Number(state.settings.speed)) ? Number(state.settings.speed) : 1;
    state.player = { release, video, provider: release.provider || 'anilibria', sourceUrl: release.sourceUrl, voices: null, voiceChanged: false, selection: 0, episode: null, hls: null, generation: 0, lastSaved: 0, mediaRecoveries: 0, networkRecoveries: 0, waitingTimer: null, loadTimer: null, loading: true, metadataListener: null };
    bindPlayerEvents(video);
    bindCustomControls(state.player);
    decoratePlayer();
    const savedVoice = transition?.provider || params.get('voice') || state.library.history[alias]?.release.provider || state.settings.voice || release.provider;
    const preferred = Object.hasOwn(VOICE_LABELS, savedVoice) ? savedVoice : release.provider || 'anilibria';
    state.player.requestedEpisode = Number(params.get('episode')) || savedEpisode(release);
    if (release.episodes.length) selectEpisode(state.player.requestedEpisode, { provider: preferred, defer: preferred !== (release.provider || 'anilibria') || !release.episodes.some(episodeAvailable), ...(transition ? { resume: transition.resume, playing: transition.playing } : {}) });
    else state.player.awaitingVoice = true;
    loadPlayerVoices(state.player, preferred);
  } catch (error) {
    if (requestId === state.routeId) renderReleaseRecovery(main, alias, error, { watch: true, episode: Number(params.get('episode')), current: () => requestId === state.routeId });
  }
}

function playerLoading() {
  return `<span class="spinner"></span><p>Загружаем серию · ${escapeHTML(VOICE_LABELS[state.player?.provider] || 'AniLibria')}…</p>`;
}

function renderAgeConfirmation(release) {
  document.title = `Подтверждение возраста — YORU`;
  main.innerHTML = `<section class="age-confirmation" aria-labelledby="age-title"><span class="age-emblem">18+</span><p class="eyebrow">ПЕРЕД ПРОСМОТРОМ</p><h1 id="age-title">Подтверди свой возраст</h1><p>${/18\s*\+|21\s*\+|^R\+|^Rx|^NC[- ]?17/i.test(release.age || '') ? 'У этого аниме возрастное ограничение 18+.' : 'Возрастной рейтинг выбранной версии не подтверждён. Для просмотра нужно подтвердить совершеннолетие.'}</p><p class="age-release">${escapeHTML(release.name)}</p><form id="age-form"><label>Дата рождения<input type="date" name="birthDate" required min="1900-01-01" max="${new Date().toISOString().slice(0, 10)}" autocomplete="bday"></label><label class="age-checkbox"><input type="checkbox" name="confirmed" required><span>Мне исполнилось 18 лет, подтверждаю верность даты.</span></label><p id="age-error" role="alert"></p><button class="button primary" type="submit">Подтвердить и смотреть${icon('play')}</button></form><a class="section-link" href="#/catalog">Вернуться в каталог</a><small>Подтверждение действует 12 часов в этой вкладке. Дата рождения не сохраняется.</small></section>`;
}

function renewPlayerAge(player) {
  if (state.player !== player) return;
  const route = parseRoute();
  route.params.set('voice', player.provider);
  route.params.set('episode', player.episode.number);
  history.replaceState(null, '', `#${route.pathname}?${route.params}`);
  const release = player.release;
  teardownPlayer();
  adultConfirmation = null;
  try { sessionStorage.removeItem('yoru.adult.v1'); } catch {}
  renderAgeConfirmation(release);
}

document.addEventListener('submit', async event => {
  if (event.target.id !== 'age-form') return;
  event.preventDefault();
  const form = event.target;
  const route = parseRoute().raw;
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  try {
    const response = await backendFetch('/account/age-confirm', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Yoru-Request': '1' }, body: JSON.stringify({ birthDate: form.elements.birthDate.value, confirmed: form.elements.confirmed.checked }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Не удалось подтвердить возраст.');
    adultConfirmation = data;
    try { sessionStorage.setItem('yoru.adult.v1', JSON.stringify(data)); } catch {}
    if (parseRoute().raw === route) routeChanged();
  } catch (error) { if (form.isConnected) $('#age-error', form).textContent = error.message; }
  finally { if (button.isConnected) button.disabled = false; }
});

function showPlayerStatus(html) {
  const overlay = $('#player-status');
  if (!overlay) return;
  overlay.innerHTML = html;
  overlay.hidden = false;
}

function hidePlayerStatus() {
  const overlay = $('#player-status');
  if (overlay) overlay.hidden = true;
  if (state.player) {
    clearTimeout(state.player.waitingTimer);
    clearTimeout(state.player.loadTimer);
    state.player.loadTimer = null;
  }
}

function showPlayerError(message, { stop = true } = {}) {
  const player = state.player;
  const release = player?.release;
  if (!release) return;
  clearTimeout(player.waitingTimer);
  clearTimeout(player.loadTimer);
  player.loadTimer = null;
  if (stop) {
    player.hls?.stopLoad();
    player.video.pause();
  }
  showPlayerStatus(`${icon('film')}<p>${escapeHTML(message)}</p><button class="button primary" type="button" data-action="retry-video">${icon('refresh')}Повторить</button><a class="section-link" href="${escapeHTML(player.sourceUrl || release.sourceUrl)}" target="_blank" rel="noopener noreferrer">Открыть источник${icon('arrow-up-right')}</a>`);
}

async function selectEpisode(number, options = {}) {
  const player = state.player;
  if (!player) return;
  saveProgress(true);
  const base = player.release.episodes.find(item => item.number === number) || player.release.episodes[0];
  if (!base) return;
  const selection = ++player.selection;
  player.episodeRequest?.abort();
  player.episodeRequest = new AbortController();
  const provider = options.provider || player.provider;
  const saved = state.library.history[player.release.alias];
  const resume = options.resume ?? (saved?.episode === base.number && !saved.completed ? saved.position : 0);
  const playing = options.playing ?? true;
  if (!player.loading) player.previousPlayback = { episode: player.episode, provider: player.provider, sourceUrl: player.sourceUrl, quality: $('#quality-select').value, resume: player.video.currentTime, playing: !player.video.paused };
  const previous = player.previousPlayback;
  player.playback = { resume, playing };
  player.sourceRefreshed = Boolean(options.recovering);
  player.awaitingVoice = Boolean(options.defer);
  player.provider = provider;
  player.ageProtected = Boolean(player.release.ageConfirmationRequired);
  const primary = provider === (player.release.provider || 'anilibria');
  clearMediaAnalysis(player);
  player.episode = { ...base, sources: primary ? base.sources : {}, opening: primary ? base.opening : null, ending: primary ? base.ending : null, analysis: null };
  player.loading = true;
  player.generation++;
  player.hls?.destroy(); player.hls = null;
  if (player.metadataListener) player.video.removeEventListener('loadedmetadata', player.metadataListener);
  if (player.nativeStartListener) player.video.removeEventListener('loadedmetadata', player.nativeStartListener);
  player.video.pause();
  player.video.removeAttribute('src'); player.video.load();
  clearTimeout(player.waitingTimer); clearTimeout(player.loadTimer); player.loadTimer = null;
  $('#quality-select').disabled = true;
  paintVoices(player);
  $('#episode-subtitle').textContent = `Серия ${base.number} · ${base.name}`;
  $('#player-episode-label').textContent = `Серия ${base.number}`;
  document.title = `${player.release.name} · Серия ${base.number} — YORU`;
  $$('.playlist-episode').forEach(button => {
    const active = Number(button.dataset.episode) === base.number;
    button.classList.toggle('active', active);
    button.setAttribute('aria-current', active ? 'true' : 'false');
    $('.playlist-index', button).innerHTML = active ? icon('play') : button.dataset.episode;
  });
  $('.skip-opening').hidden = true;
  showPlayerStatus(playerLoading());
  if (options.defer) return;
  if (provider !== 'anilibria' || (player.release.provider && player.release.provider !== 'anilibria')) {
    try {
      const resolved = await requestVoice(player, `/data/voices/${encodeURIComponent(player.release.alias)}/${provider}/${base.number}`, { timeout: 25_000, attempts: 2, signal: player.episodeRequest.signal });
      if (state.player !== player || selection !== player.selection) return;
      player.episode.sources = resolved.sources;
      player.episode.opening = resolved.opening ?? null;
      player.episode.ending = resolved.ending ?? null;
      player.episode.analysis = resolved.analysis || null;
      player.ageProtected ||= !resolved.age || /18\s*\+|21\s*\+|^R\+|^Rx|^NC[- ]?17/i.test(resolved.age);
      player.sourceUrl = resolved.sourceUrl;
    } catch (error) {
      if (state.player !== player || selection !== player.selection) return;
      if (error.code === 'AGE_REQUIRED') {
        renewPlayerAge(player); return false;
      }
      if (previous?.episode && previous.provider !== provider) {
        player.provider = previous.provider; player.episode = previous.episode; player.sourceUrl = previous.sourceUrl;
        paintVoices(player);
        $('#quality-select').disabled = false;
        attachSource(previous.quality, { resume: previous.resume, playing: previous.playing });
        loadMediaAnalysis(player);
        toast(error.message);
      } else showPlayerError(error.message);
      return false;
    }
  } else player.sourceUrl = player.release.sourceUrl;
  const episode = player.episode;
  player.lastSaved = 0;
  const qualities = Object.keys(episode.sources).sort((a, b) => Number(b) - Number(a));
  const quality = episode.sources[state.settings.quality] ? state.settings.quality : qualities[0];
  $('#quality-select').innerHTML = qualities.map(value => `<option value="${value}"${value === quality ? ' selected' : ''}>${value}p${value === '1080' ? ' · Full HD' : ''}</option>`).join('');
  $('#quality-select').disabled = false;
  paintVoices(player);
  player.video.poster = episode.preview || player.release.poster;
  attachSource(quality, { resume, playing });
  loadMediaAnalysis(player);
  return true;
}

let hlsDownload = null;
let playerControlsDownload = null;

function loadPlayerControls() {
  if (typeof watchMarkup === 'function') return Promise.resolve();
  if (playerControlsDownload) return playerControlsDownload;
  playerControlsDownload = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error('Не удалось загрузить управление плеером. Проверь соединение и нажми «Попробовать ещё раз».'));
    };
    const timer = setTimeout(fail, 12_000);
    script.src = PLAYER_SCRIPT_URL;
    script.onload = () => { clearTimeout(timer); if (typeof watchMarkup === 'function') resolve(); else fail(); };
    script.onerror = fail;
    document.head.append(script);
  }).finally(() => { playerControlsDownload = null; });
  return playerControlsDownload;
}

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsDownload) return hlsDownload;
  hlsDownload = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error('Не удалось загрузить видеоплеер. Проверь соединение и нажми «Повторить».'));
    };
    const timer = setTimeout(fail, 12_000);
    script.src = '/vendor/hls.min.js';
    script.onload = () => { clearTimeout(timer); if (window.Hls) resolve(window.Hls); else fail(); };
    script.onerror = fail;
    document.head.append(script);
  }).finally(() => { hlsDownload = null; });
  return hlsDownload;
}

function watchPlayerLoad(player) {
  if (player.loadTimer) return;
  player.loadTimer = setTimeout(() => {
    if (state.player === player) showPlayerError('Загрузка длится больше 20 секунд. Можно повторить попытку или выбрать 480p.', { stop: false });
  }, 20_000);
}

async function refreshPlayerSource(player) {
  if (state.player !== player || player.sourceRefreshed) return false;
  player.sourceRefreshed = true;
  const selection = player.selection;
  const number = player.episode.number;
  const provider = player.provider;
  const resume = player.loading ? player.playback?.resume || 0 : player.video.currentTime;
  const playing = player.loading ? player.playback?.playing ?? true : !player.video.paused;
  player.hls?.stopLoad();
  showPlayerStatus(`<span class="spinner"></span><p>Восстанавливаем соединение · ${escapeHTML(VOICE_LABELS[provider])}…</p>`);
  try {
    if (provider === 'anilibria') {
      const fresh = await loadRelease(player.release.alias, true);
      if (state.player !== player || selection !== player.selection) return true;
      player.release = fresh;
    }
    if (state.player === player && selection === player.selection) await selectEpisode(number, { provider, resume, playing, recovering: true });
  } catch (error) {
    if (state.player === player && selection === player.selection) showPlayerError(error.message);
  }
  return true;
}

async function attachSource(quality, { resume = 0, playing = true } = {}) {
  const player = state.player;
  if (!player?.episode) return;
  player.loading = true;
  player.playback = { resume, playing };
  $('.skip-opening').hidden = true;
  player.generation += 1;
  const generation = player.generation;
  player.hls?.destroy();
  player.hls = null;
  if (player.metadataListener) player.video.removeEventListener('loadedmetadata', player.metadataListener);
  if (player.nativeStartListener) player.video.removeEventListener('loadedmetadata', player.nativeStartListener);
  clearTimeout(player.waitingTimer);
  clearTimeout(player.loadTimer);
  player.loadTimer = null;
  player.networkRecoveries = 0;
  player.mediaRecoveries = 0;
  player.subtitleTracks = [];
  refreshSubtitleMenu(player);
  showPlayerStatus(playerLoading());
  const source = player.episode.sources[quality];
  const url = source ? playbackURL(source) : null;
  if (!url) { showPlayerError('Для этой серии пока нет доступного видео. Попробуй другую серию или выбери другую озвучку.'); return; }
  player.video.pause();
  watchPlayerLoad(player);
  const isCurrent = () => state.player === player && player.generation === generation;
  const startPlayback = async () => {
    if (!isCurrent()) return;
    if (playing) {
      try { await player.video.play(); }
      catch (error) {
        if (!isCurrent()) return;
        clearTimeout(player.loadTimer);
        player.loadTimer = null;
        if (error.name === 'NotAllowedError') showPlayerStatus(`<button class="icon-button" type="button" data-action="play-video" aria-label="Начать просмотр">${icon('play')}</button><p>Всё готово. Нажми, чтобы начать просмотр.</p>`);
        else if (error.name !== 'AbortError') showPlayerError('Не удалось запустить видео. Попробуй повторить загрузку или выбрать другое качество.');
      }
    } else if (player.video.readyState >= 3) {
      player.loading = false;
      player.previousPlayback = null;
      hidePlayerStatus();
      syncOpeningSkip();
    }
  };
  player.metadataListener = () => {
    if (!isCurrent()) return;
    player.video.playbackRate = Number(state.settings.speed) || 1;
    if (resume > 0 && Number.isFinite(player.video.duration)) player.video.currentTime = Math.min(resume, Math.max(0, player.video.duration - 3));
    player.video.removeEventListener('loadedmetadata', player.metadataListener);
    player.metadataListener = null;
  };
  player.video.addEventListener('loadedmetadata', player.metadataListener);
  try { await loadHls(); }
  catch (error) { if (isCurrent()) showPlayerError(error.message); return; }
  if (!isCurrent()) return;
  if (window.Hls?.isSupported()) {
    const hls = new window.Hls({
      startPosition: resume > 0 ? resume : -1, maxBufferLength: 35, maxMaxBufferLength: 70, backBufferLength: 35, enableWorker: true, xhrSetup: setupMediaRequest,
      manifestLoadPolicy: { default: {
        maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 15_000,
        timeoutRetry: { maxNumRetry: 1, retryDelayMs: 250, maxRetryDelayMs: 1000 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 250, maxRetryDelayMs: 1000 },
      } },
    });
    player.hls = hls;
    if (window.Hls.Events.SUBTITLE_TRACKS_UPDATED) hls.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED, (_, data) => {
      if (!isCurrent()) return;
      player.subtitleTracks = data.subtitleTracks || hls.subtitleTracks || [];
      refreshSubtitleMenu(player);
    });
    if (window.Hls.Events.SUBTITLE_TRACK_SWITCH) hls.on(window.Hls.Events.SUBTITLE_TRACK_SWITCH, () => refreshSubtitleMenu(player));
    hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
      if (!isCurrent() || !player.video.paused || !player.video.seeking) return;
      // Some studios start the first decodable frame slightly after a seek.
      // The HLS gap controller only advances it while playing, so do this for a paused switch too.
      const video = player.video;
      for (let i = 0; i < video.buffered.length; i++) {
        const start = video.buffered.start(i);
        if (start > video.currentTime && start - video.currentTime < 0.5) { video.currentTime = start + 0.001; break; }
      }
    });
    hls.on(window.Hls.Events.MANIFEST_PARSED, startPlayback);
    hls.on(window.Hls.Events.ERROR, async (_, data) => {
      if (!isCurrent() || !data.fatal) return;
      if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
        const status = data.response?.code || data.networkDetails?.status;
        if (status === 403 && player.ageProtected && !adultToken()) { renewPlayerAge(player); return; }
        // startLoad only resumes known levels. A failed initial manifest must
        // resolve a fresh provider URL, which may select another healthy CDN.
        const manifestFailed = String(data.details || '').startsWith('manifest');
        if (!manifestFailed && ![401, 403, 404, 410].includes(status) && player.networkRecoveries++ < 2) { hls.startLoad(); return; }
        if (!player.sourceRefreshed) { await refreshPlayerSource(player); return; }
        showPlayerError('Видеосервер выбранной озвучки не ответил. Повтори загрузку или выбери другую студию.');
      } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && player.mediaRecoveries++ < 2) {
        hls.recoverMediaError();
      } else showPlayerError('Видеосервер выбранной озвучки не ответил или серия недоступна. Попробуй повторить загрузку.');
    });
    hls.loadSource(url);
    hls.attachMedia(player.video);
  } else if (player.video.canPlayType('application/vnd.apple.mpegurl')) {
    player.video.src = url;
    player.nativeStartListener = startPlayback;
    player.video.addEventListener('loadedmetadata', player.nativeStartListener, { once: true });
  } else {
    player.loading = false;
    showPlayerError('Этот браузер не поддерживает потоковое видео. Открой сайт в актуальном Chrome, Edge, Firefox или Safari.');
  }
}

function bindPlayerEvents(video) {
  video.addEventListener('canplay', () => {
    const player = state.player;
    if (player?.video !== video || player.awaitingVoice) return;
    player.loading = false;
    player.previousPlayback = null;
    if (video.paused) hidePlayerStatus();
    syncOpeningSkip();
  });
  video.addEventListener('playing', () => {
    if (state.player?.video !== video) return;
    state.player.loading = false;
    hidePlayerStatus();
    syncOpeningSkip();
  });
  video.addEventListener('waiting', () => {
    if (state.player?.video !== video || video.paused) return;
    clearTimeout(state.player.waitingTimer);
    watchPlayerLoad(state.player);
    state.player.waitingTimer = setTimeout(() => { if (!video.paused && video.readyState < 3) showPlayerStatus(playerLoading()); }, 900);
  });
  video.addEventListener('timeupdate', () => {
    const player = state.player;
    if (player?.video !== video || player.loading) return;
    saveProgress();
    syncOpeningSkip();
  });
  video.addEventListener('pause', () => saveProgress(true));
  video.addEventListener('ended', () => {
    saveProgress(true, true);
    if (finishSleepEpisode()) return;
    if (state.settings.autoNext) moveEpisode(1);
  });
  video.addEventListener('volumechange', () => {
    if (state.player?.adMute) return;
    state.settings.volume = video.volume;
    state.settings.muted = video.muted;
    saveStorage(SETTINGS, state.settings);
  });
  video.addEventListener('error', async () => {
    const player = state.player;
    if (player?.video !== video || player.awaitingVoice || !video.error) return;
    if (!player.hls && player.ageProtected && !adultToken()) { renewPlayerAge(player); return; }
    if (!player.hls && !player.sourceRefreshed) { await refreshPlayerSource(player); return; }
    if (!player.hls || !player.loading) showPlayerError('Не удалось воспроизвести серию. Попробуй другое качество или повтори загрузку.');
  });
}

function saveProgress(force = false, completed = false) {
  const player = state.player;
  if (!player?.episode || player.loading || player.video.currentTime < 2 || !Number.isFinite(player.video.duration)) return;
  if (!force && Date.now() - player.lastSaved < 5000) return;
  player.lastSaved = Date.now();
  state.library.history[player.release.alias] = {
    release: summary({ ...player.release, provider: player.provider, voice: VOICE_LABELS[player.provider] }),
    episode: player.episode.number,
    position: player.video.currentTime,
    duration: player.video.duration,
    completed: completed || player.video.duration - player.video.currentTime < 12,
    preview: player.episode.preview,
    updatedAt: Date.now(),
  };
  const newest = historyEntries().slice(0, 100);
  state.library.history = Object.fromEntries(newest.map(entry => [entry.release.alias, entry]));
  libraryChanged();
}

function teardownPlayer() {
  const player = state.player;
  if (!player) return;
  cancelSleepTimer();
  saveProgress(true);
  player.loading = true;
  state.player = null;
  clearTimeout(player.waitingTimer);
  clearTimeout(player.loadTimer);
  player.episodeRequest?.abort();
  player.voiceRequest?.abort();
  player.cleanupUI?.();
  player.hls?.destroy();
  player.video.pause();
  player.video.removeAttribute('src');
  player.video.load();
  document.body.classList.remove('cinema');
}

function moveEpisode(direction) {
  const player = state.player;
  if (!player?.episode) return;
  const episodes = voiceEpisodes(player);
  const index = episodes.findIndex(episode => episode.number === player.episode.number);
  const next = episodes[index + direction];
  if (!next) { if (direction > 0) toast('Ты досмотрел все доступные серии. Самое время для новой истории.'); return; }
  navigate(`/watch/${player.release.alias}?episode=${next.number}`);
}

async function routeChanged() {
  if (!state.home) return;
  const requestId = ++state.routeId;
  state.releaseRecoveryController?.abort();
  const route = parseRoute();
  if (state.voiceTransition && route.pathname !== `/watch/${state.voiceTransition.alias}`) state.voiceTransition = null;
  if (route.pathname !== '/catalog' && !route.pathname.startsWith('/anime/')) { state.catalogVoiceController?.abort(); state.catalogSession = null; }
  if (!route.pathname.startsWith('/anime/')) state.detailVoiceController?.abort();
  closeSearchSuggestions();
  if (route.pathname.startsWith('/watch/')) {
    // Warm independent resources while the account is being checked. Collection
    // selection still waits below, so account and guest history cannot mix.
    loadRelease(route.pathname.slice('/watch/'.length)).catch(() => {});
    loadPlayerControls().catch(() => {});
    loadHls().catch(() => {});
  }
  if (!route.pathname.startsWith('/watch/')) cancelSleepTimer();
  if (state.account.initializing && /^\/(?:watch\/|favorites$|history$|account$)/.test(route.pathname)) {
    main.innerHTML = pageLoading('Открываем твою коллекцию…');
    await state.account.initializing;
    if (requestId !== state.routeId) return;
  }
  if (route.pathname.startsWith('/anime/')) {
    const alias = route.pathname.slice('/anime/'.length);
    if (state.view === 'watch' || !state.view) {
      teardownPlayer();
      renderHome();
      state.detailReturn = '/';
    } else state.detailReturn = state.baseRoute;
    openDetail(alias);
    return;
  }
  ++state.detailId;
  if (detailDialog.open) detailDialog.close();
  syncDialogBody();
  const wasWatch = state.view === 'watch';
  const isWatch = route.pathname.startsWith('/watch/');
  if (!isWatch) teardownPlayer();
  if (route.pathname !== state.baseRoute.split('?')[0] || !isWatch || !wasWatch) window.scrollTo({ top: 0, behavior: 'instant' });
  state.baseRoute = route.raw;
  if (isWatch) {
    await renderWatch(route.pathname.slice('/watch/'.length), route.params, requestId);
    return;
  }
  if (route.pathname === '/catalog') await renderCatalog(route.params, requestId);
  else if (route.pathname === '/favorites') renderFavorites();
  else if (route.pathname === '/history') renderHistory();
  else if (route.pathname === '/account') renderAccount();
  else renderHome();
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const alias = button.dataset.alias;
  switch (button.dataset.action) {
    case 'details': {
      const provider = $('.catalog-voice-select', button.closest('.anime-card') || button)?.value || chosenCatalogVoice(alias);
      navigate(`/anime/${catalogSourceAlias(alias, provider)}${provider ? `?voice=${provider}` : ''}`);
      break;
    }
    case 'find-anime': navigate(catalogRoute({ q: state.items.get(alias)?.name || '' })); break;
    case 'favorite': await state.account.initializing; toggleFavorite(alias); break;
    case 'catalog': navigate('/catalog'); break;
    case 'collection': navigate('/favorites'); break;
    case 'close-detail': closeDetail(); break;
    case 'retry-detail': openDetail(parseRoute().pathname.slice('/anime/'.length)); break;
    case 'watch': navigate(watchRoute(alias, button.dataset.episode, detailDialog.contains(button) ? $('#detail-voice-select', detailDialog)?.value || parseRoute().params.get('voice') || chosenCatalogVoice(alias) : '')); break;
    case 'catalog-watch': {
      const provider = $('.catalog-voice-select', button.closest('.anime-card')).value;
      state.catalogSelections.set(alias, provider);
      state.settings.voice = provider;
      saveStorage(SETTINGS, state.settings);
      navigate(watchRoute(alias, '', provider));
      break;
    }
    case 'retry-catalog-voices': {
      const session = state.catalogSession;
      if (!session) break;
      session.controller.abort();
      session.controller = state.catalogVoiceController = new AbortController();
      for (const item of session.items) for (const provider of ['dreamcast', 'anidub']) {
        if (catalogVoiceState(item.alias, provider) === 'unreachable') delete state.catalogVoiceStatuses.get(item.alias)?.[provider];
      }
      paintCatalogVoices(session); checkCatalogVoices(session);
      break;
    }
    case 'home-genre': state.homeGenre = button.dataset.genre; { const position = window.scrollY; renderHome(); window.scrollTo({ top: position, behavior: 'instant' }); } break;
    case 'random': openDiscovery(); break;
    case 'about': aboutDialog.showModal(); syncDialogBody(); break;
    case 'close-about': aboutDialog.close(); syncDialogBody(); break;
    case 'retry-route': routeChanged(); break;
    case 'retry-catalog': state.catalogs.clear(); routeChanged(); break;
    case 'retry-app': boot(); break;
    case 'catalog-page': {
      const params = parseRoute().params;
      params.set('page', button.dataset.page);
      navigate(catalogRoute(Object.fromEntries(params)));
      break;
    }
    case 'episode': if (state.player) navigate(`/watch/${state.player.release.alias}?episode=${button.dataset.episode}`); break;
    case 'previous-episode': moveEpisode(-1); break;
    case 'next-episode': moveEpisode(1); break;
    case 'retry-voices': if (state.player) loadPlayerVoices(state.player); break;
    case 'retry-video': {
      const player = state.player;
      if (!player) break;
      showPlayerStatus(playerLoading());
      const position = player.video.currentTime;
      const episodeNumber = player.episode?.number;
      if (!episodeNumber) { loadPlayerVoices(player, player.provider); break; }
      if (player.provider !== 'anilibria' || player.release.provider && player.release.provider !== 'anilibria') { selectEpisode(episodeNumber, { resume: position || state.library.history[player.release.alias]?.position || 0, playing: true }); break; }
      try {
        const fresh = await loadRelease(player.release.alias, true);
        if (state.player !== player) break;
        player.release = fresh;
        selectEpisode(episodeNumber, { provider: 'anilibria', resume: position || player.playback?.resume || 0, playing: true });
      } catch (error) { if (state.player === player) showPlayerError(error.message); }
      break;
    }
    case 'play-video': if (state.player) { hidePlayerStatus(); state.player.video.play().catch(() => showPlayerError('Браузер не смог запустить видео. Нажми кнопку воспроизведения в плеере.')); } break;
    case 'skip-opening': skipOpening(); break;
    case 'cinema': {
      const active = document.body.classList.toggle('cinema');
      button.setAttribute('aria-pressed', String(active));
      break;
    }
    case 'remove-history': delete state.library.history[alias]; saveLibrary(); renderHistory(); toast('Убрали из истории'); break;
    case 'clear-history': {
      // Reversible: the current visit keeps a snapshot so accidental clicks can be undone.
      state.historyUndo = state.library.history;
      state.library.history = {};
      saveLibrary();
      renderHistory();
      const target = $('#toast');
      toast('История очищена');
      target.append(' ');
      const undo = document.createElement('button');
      undo.textContent = 'Отменить';
      undo.dataset.action = 'undo-history';
      target.append(undo);
      clearTimeout(state.toastTimer);
      state.toastTimer = setTimeout(() => target.classList.remove('visible'), 8000);
      break;
    }
    case 'undo-history': if (state.historyUndo) { state.library.history = state.historyUndo; state.historyUndo = null; saveLibrary(); if (state.view === 'history') renderHistory(); toast('История восстановлена'); } break;
  }
});

$('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  submitSearch($('#global-search').value);
});

document.addEventListener('change', event => {
  if (event.target.id === 'voice-select' && state.player) {
    state.player.voiceChanged = true;
    switchVoice(event.target.value);
  }
  if (event.target.classList.contains('catalog-voice-select') || event.target.id === 'detail-voice-select') {
    const provider = event.target.value;
    if (Object.hasOwn(CATALOG_VOICE_LABELS, provider)) {
      state.catalogSelections.set(event.target.dataset.alias, provider);
      state.settings.voice = provider;
      saveStorage(SETTINGS, state.settings);
      toast(`${CATALOG_VOICE_LABELS[provider]} выбрана для просмотра`);
    }
  }
  if (event.target.closest('#catalog-filters')) {
    const form = $('#catalog-filters');
    const options = Object.fromEntries(new FormData(form));
    options.q = parseRoute().params.get('q') || '';
    state.catalogSelections.clear();
    if (options.provider) { state.settings.voice = options.provider; saveStorage(SETTINGS, state.settings); }
    navigate(catalogRoute(options));
  }
  if (event.target.id === 'quality-select' && state.player) {
    state.settings.quality = event.target.value;
    saveStorage(SETTINGS, state.settings);
    saveProgress(true);
    const player = state.player;
    attachSource(event.target.value, { resume: player.loading ? player.playback?.resume || 0 : player.video.currentTime, playing: player.loading ? player.playback?.playing ?? true : !player.video.paused });
  }
  if (event.target.id === 'auto-next') {
    state.settings.autoNext = event.target.checked;
    saveStorage(SETTINGS, state.settings);
  }
});

document.addEventListener('keydown', event => {
  if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(event.target.tagName) || event.target.isContentEditable) return;
  if (event.key === '/' && !detailDialog.open && !aboutDialog.open && !accountDialog.open) { event.preventDefault(); $('#global-search').focus(); return; }
  const player = state.player;
  if (!player || detailDialog.open || aboutDialog.open || accountDialog.open) return;
  if (event.code === 'Space' || event.key.toLowerCase() === 'k') { event.preventDefault(); togglePlayback(); }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); seekPlayer(event.key === 'ArrowRight' ? 10 : -10); }
  if (event.key.toLowerCase() === 'm') togglePlayerMute(player);
  if (event.key.toLowerCase() === 'n') moveEpisode(1);
  if (event.key.toLowerCase() === 'f') {
    togglePlayerFullscreen();
  }
});

detailDialog.addEventListener('cancel', event => { event.preventDefault(); closeDetail(); });
for (const dialog of [detailDialog, aboutDialog]) {
  dialog.addEventListener('close', syncDialogBody);
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) return;
    if (dialog === detailDialog) closeDetail(); else { dialog.close(); syncDialogBody(); }
  });
}

window.addEventListener('hashchange', routeChanged);
window.addEventListener('pagehide', () => saveProgress(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(true); });
window.addEventListener('storage', event => {
  if (event.key !== STORAGE || state.account.user) return;
  const next = readStorage(STORAGE, {});
  state.library = { favorites: Array.isArray(next.favorites) ? next.favorites : [], history: next.history || {} };
  remember(state.library.favorites);
  remember(Object.values(state.library.history).map(entry => entry.release));
  updateFavoriteButtons();
  if (state.view === 'favorites') renderFavorites();
  if (state.view === 'history') renderHistory();
});

document.addEventListener('error', event => {
  const img = event.target;
  if (img.tagName !== 'IMG' || img.dataset.fallback) return;
  img.dataset.fallback = 'true';
  img.src = '/assets/favicon.svg';
  img.classList.add('image-fallback');
}, true);

async function boot() {
  paintIcons();
  updateFavoriteButtons();
  const hour = new Date().getHours();
  $('#greeting').textContent = hour >= 5 && hour < 12 ? 'Доброе утро. Хорошая история уже ждёт' : hour >= 12 && hour < 18 ? 'Немного времени для любимых историй' : 'Хороший вечер начинается здесь';
  state.account.initializing = request('/account/me', { timeout: 4_000, attempts: 1 })
    .then(setAccount)
    .catch(() => { setAccount({ user: null }); toast('Аккаунт пока недоступен. Можно смотреть как гость и войти позже.'); })
    .finally(() => { state.account.initializing = null; });
  try {
    let home;
    try { home = JSON.parse($('#home-bootstrap')?.textContent || 'null'); } catch {}
    if (!home?.popular?.length || !Array.isArray(home.latest)) home = await request('/data/home', { timeout: 8_000 });
    state.home = home;
    remember([...state.home.popular, ...state.home.latest]);
    $$('[data-startup-control]').forEach(control => { control.disabled = false; control.removeAttribute('data-startup-control'); });
    document.documentElement.dataset.appReady = 'true';
    $('#startup-loading')?.remove();
    routeChanged();
  } catch (error) {
    main.innerHTML = emptyState('Не получилось открыть кинотеатр', error.message, 'refresh', 'retry-app', 'Попробовать ещё раз');
  }
}


;
'use strict';

const accountDialog = $('#account-dialog');
const cloneLibrary = library => JSON.parse(JSON.stringify(library));
const emptyLibrary = () => ({ favorites: [], history: {} });
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const accountStatuses = { saved: 'Всё сохранено в аккаунте', pending: 'Сохраняем изменения…', syncing: 'Сохраняем изменения…', offline: 'Нет связи. Изменения сохранены в браузере', expired: 'Войди снова, чтобы сохранить изменения' };
state.account = { user: null, csrf: '', revision: 0, base: emptyLibrary(), dirty: false, syncing: false, timer: null, epoch: 0, status: 'guest' };

function libraryKey() { return state.account.user ? `yoru.library.account.${state.account.user.id}` : STORAGE; }

// Apply this browser's edits to a newer server copy. Deletions survive conflicts.
function rebaseLibrary(base, local, remote) {
  const favorites = new Map(remote.favorites.map(item => [item.alias, item]));
  const oldFavorites = new Map(base.favorites.map(item => [item.alias, item]));
  const localFavorites = new Map(local.favorites.map(item => [item.alias, item]));
  for (const alias of oldFavorites.keys()) if (!localFavorites.has(alias)) favorites.delete(alias);
  for (const [alias, item] of localFavorites) if (!oldFavorites.has(alias)) favorites.set(alias, item);
  const history = { ...remote.history };
  for (const alias of new Set([...Object.keys(base.history), ...Object.keys(local.history)])) {
    if (sameValue(base.history[alias], local.history[alias])) continue;
    if (!local.history[alias]) delete history[alias];
    else if (!history[alias] || local.history[alias].updatedAt >= history[alias].updatedAt) history[alias] = local.history[alias];
  }
  return { favorites: [...favorites.values()].slice(0, 500), history };
}

function persistLibrary() {
  saveStorage(libraryKey(), state.library);
  if (state.account.user) saveStorage(`${libraryKey()}.sync`, { base: state.account.base, dirty: state.account.dirty });
}

function libraryChanged() {
  if (state.account.user) {
    state.account.dirty = true;
    state.account.status = 'pending';
    clearTimeout(state.account.timer);
    state.account.timer = setTimeout(syncLibrary, 650);
  }
  persistLibrary();
  updateAccountUI();
}

async function accountRequest(route, data, method = 'POST', options = {}) {
  const response = await backendFetch(`/account/${route}`, {
    method, signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', 'X-Yoru-Request': '1', 'X-CSRF-Token': state.account.csrf },
    ...(data ? { body: JSON.stringify(data) } : {}), ...options,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Не удалось связаться с сервером.');
    error.status = response.status;
    error.data = result;
    throw error;
  }
  return result;
}

function refreshLibraryView({ accountPage = true } = {}) {
  remember(state.library.favorites);
  remember(Object.values(state.library.history).map(entry => entry.release));
  updateFavoriteButtons();
  if (state.view === 'favorites') renderFavorites();
  else if (state.view === 'history') renderHistory();
  else if (state.view === 'account' && accountPage) renderAccount();
  else if (state.view === 'home' && state.home) renderHome();
}

async function syncLibrary({ keepalive = false } = {}) {
  const account = state.account;
  if (!account.user || !account.dirty || account.syncing) return;
  const epoch = account.epoch;
  account.syncing = true;
  account.status = 'syncing';
  updateAccountUI();
  try {
    let retries = 0;
    while (account.dirty && epoch === account.epoch) {
      const submitted = cloneLibrary(state.library);
      let result;
      try { result = await accountRequest('library', { library: submitted, revision: account.revision }, 'PUT', { keepalive }); }
      catch (error) {
        if (epoch !== account.epoch) return;
        if (error.status === 409 && retries++ < 3) {
          state.library = rebaseLibrary(account.base, state.library, error.data.library);
          account.base = cloneLibrary(error.data.library);
          account.revision = error.data.revision;
          continue;
        }
        throw error;
      }
      if (epoch !== account.epoch) return;
      state.library = rebaseLibrary(submitted, state.library, result.library);
      account.base = cloneLibrary(result.library);
      account.revision = result.revision;
      account.dirty = !sameValue(state.library, account.base);
      persistLibrary();
    }
    account.status = 'saved';
  } catch (error) {
    if (epoch === account.epoch) {
      account.status = error.status === 401 ? 'expired' : 'offline';
      persistLibrary();
    }
  } finally {
    if (epoch === account.epoch) {
      account.syncing = false;
      refreshLibraryView({ accountPage: false });
      updateAccountUI();
    }
  }
}

function setAccount(data) {
  if (state.account.user?.id !== data.user?.id) {
    teardownPlayer();
    state.historyUndo = null;
  }
  clearTimeout(state.account.timer);
  state.account.epoch++;
  state.account.user = data.user;
  state.account.csrf = data.csrf || '';
  state.account.revision = data.revision || 0;
  state.account.syncing = false;
  state.account.base = cloneLibrary(data.library || emptyLibrary());
  state.account.dirty = false;
  if (data.user) {
    const local = readStorage(libraryKey(), null);
    const pending = readStorage(`${libraryKey()}.sync`, null);
    state.library = local && pending?.dirty ? rebaseLibrary(pending.base || emptyLibrary(), local, state.account.base) : cloneLibrary(state.account.base);
    state.account.dirty = !sameValue(state.library, state.account.base);
    state.account.status = state.account.dirty ? 'pending' : 'saved';
    persistLibrary();
    if (state.account.dirty) state.account.timer = setTimeout(syncLibrary, 500);
  } else {
    const guest = readStorage(STORAGE, emptyLibrary());
    state.library = { favorites: Array.isArray(guest.favorites) ? guest.favorites : [], history: guest.history || {} };
    state.account.status = 'guest';
  }
  updateAccountUI();
  refreshLibraryView();
}

function updateAccountUI() {
  const user = state.account.user;
  const button = $('#profile-button');
  if (!button) return;
  button.classList.toggle('signed-in', Boolean(user));
  button.setAttribute('aria-label', user ? `Аккаунт ${user.username}` : 'Войти в аккаунт');
  button.title = user ? user.username : 'Войти в аккаунт';
  button.innerHTML = user ? `<span class="profile-initial">${escapeHTML([...user.username][0].toUpperCase())}</span>` : icon('user');
  const navLabel = $('#account-nav-label');
  if (navLabel) navLabel.textContent = user ? user.username : 'Мой аккаунт';
  const status = $('.sync-status');
  if (status) {
    status.className = `sync-status ${state.account.status}`;
    status.replaceChildren(document.createElement('i'), document.createTextNode(accountStatuses[state.account.status] || accountStatuses.saved));
  }
  const reauth = $('[data-action="reauth"]');
  if (reauth) reauth.hidden = state.account.status !== 'expired';
  const favoriteStat = $('.account-stats a[href="#/favorites"] strong');
  const historyStat = $('.account-stats a[href="#/history"] strong');
  if (favoriteStat) favoriteStat.textContent = state.library.favorites.length;
  if (historyStat) historyStat.textContent = historyEntries().length;
}

async function openAccount(mode = 'login') {
  await state.account.initializing;
  if (state.account.user) { navigate('/account'); return; }
  state.player?.video.pause();
  const register = mode === 'register';
  accountDialog.dataset.mode = mode;
  accountDialog.innerHTML = `<button class="icon-button dialog-close" type="button" data-action="close-account" aria-label="Закрыть">${icon('x')}</button>
    <div class="auth-art"><span class="auth-orbit"></span><span class="auth-moon">${icon('moon')}</span><a class="auth-wordmark" href="#/">yoru<span>.</span></a><p>Твои истории.<br>Твой маленький мир.</p><span class="auth-art-caption">ЕЩЁ ОДНА СЕРИЯ — И ДОМОЙ</span></div>
    <div class="auth-content"><p class="eyebrow">РАДЫ ТЕБЯ ВИДЕТЬ</p><h2 id="account-dialog-title">${register ? 'Начнём свою<br>историю' : 'С возвращением'}<span class="accent">.</span></h2><p class="auth-description">${register ? 'Собери любимое в одном месте. Продолжай смотреть с того же момента на другом устройстве.' : 'Любимые герои и недосмотренные серии уже ждут тебя.'}</p>
    <div class="auth-tabs" role="group" aria-label="Вход или регистрация"><button type="button" data-action="auth-mode" data-mode="login" class="${!register ? 'active' : ''}" aria-pressed="${!register}">Вход</button><button type="button" data-action="auth-mode" data-mode="register" class="${register ? 'active' : ''}" aria-pressed="${register}">Регистрация</button></div>
    <form id="auth-form"><label class="form-field">Логин<input name="username" id="auth-username" autocomplete="username" minlength="3" maxlength="32" required placeholder="Как тебя называть?" spellcheck="false"></label><label class="form-field">Пароль<span class="password-field"><input name="password" id="auth-password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" minlength="10" maxlength="128" required placeholder="${register ? 'Не меньше 10 символов' : 'Твой пароль'}"><button type="button" class="password-toggle" data-action="show-password" aria-label="Показать пароль" aria-pressed="false">${icon('eye')}</button></span></label>${register ? '<label class="form-field">Повтори пароль<input name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="128" required placeholder="Ещё раз, чтобы не ошибиться"></label>' : ''}<p class="form-error" id="auth-error" role="alert" hidden></p><button class="button primary auth-submit" type="submit">${register ? 'Создать аккаунт' : 'Войти'}${icon('arrow-right')}</button></form><p class="auth-footnote">${icon('lock')}Защищённое соединение. Пароль хранится только в виде хеша.</p><button class="auth-guest" type="button" data-action="close-account">Пока останусь гостем</button></div>`;
  if (!accountDialog.open) accountDialog.showModal();
  syncDialogBody();
  $('#auth-username').focus({ preventScroll: true });
}

function renderAccount() {
  state.view = 'account';
  setNav('account');
  document.title = 'Мой аккаунт — YORU';
  const user = state.account.user;
  if (!user) {
    main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">ТВОЙ МАЛЕНЬКИЙ МИР</p><h1>Все истории — с тобой<span class="accent">.</span></h1><p>Войди, чтобы избранное и история были доступны на других устройствах.</p></div></div><div class="guest-account"><span class="account-avatar">${icon('moon')}</span><h2>Устраивайся поудобнее</h2><p>Можно смотреть без регистрации. С аккаунтом твоя коллекция всегда будет рядом.</p><button class="button primary" type="button" data-action="account">Войти в аккаунт${icon('arrow-right')}</button><button class="section-link" type="button" data-action="auth-mode" data-mode="register">Создать аккаунт</button></div>`;
    return;
  }
  const guest = readStorage(STORAGE, emptyLibrary());
  const guestCount = (guest.favorites?.length || 0) + Object.keys(guest.history || {}).length;
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">ТВОЙ МАЛЕНЬКИЙ МИР</p><h1>Привет, ${escapeHTML(user.username)}<span class="accent">.</span></h1><p>Здесь живут твои любимые истории.</p></div><button class="section-link" type="button" data-action="logout">${icon('logout')}Выйти</button></div>
    <section class="account-banner"><span class="account-avatar">${escapeHTML([...user.username][0].toUpperCase())}</span><div><h2>${escapeHTML(user.username)}</h2><p>С нами с ${new Date(user.createdAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}</p><span class="sync-status ${state.account.status}" role="status"><i></i>${accountStatuses[state.account.status] || accountStatuses.saved}</span><button class="section-link" type="button" data-action="reauth"${state.account.status !== 'expired' ? ' hidden' : ''}>Войти снова${icon('arrow-right')}</button></div><span class="account-banner-moon">${icon('moon')}</span></section>
    <div class="account-stats"><a href="#/favorites">${icon('bookmark')}<strong>${state.library.favorites.length}</strong><span>В избранном</span>${icon('arrow-up-right')}</a><a href="#/history">${icon('history')}<strong>${historyEntries().length}</strong><span>В истории</span>${icon('arrow-up-right')}</a></div>
    <div class="account-columns"><section class="account-panel"><h2>${icon('lock')}Пароль и безопасность</h2><p>Используй длинный уникальный пароль. После его смены другие сеансы завершатся.</p><form id="password-form"><label class="form-field">Текущий пароль<input name="oldPassword" type="password" autocomplete="current-password" minlength="10" maxlength="128" required></label><label class="form-field">Новый пароль<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required placeholder="Не меньше 10 символов"></label><label class="form-field">Повтори новый пароль<input name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><p class="form-error" role="alert" hidden></p><button class="button secondary" type="submit">Сменить пароль</button></form></section><div class="account-side"><section class="account-panel"><h2>${icon('sparkles')}Продолжай с того же места</h2><p>Избранное и позиция просмотра сохраняются в аккаунте. На другом устройстве открой этот же сайт и войди под своим логином.</p><button class="section-link" type="button" data-action="sync-account">Синхронизировать сейчас${icon('refresh')}</button></section>${guestCount ? `<section class="account-panel import-panel"><h2>${icon('bookmark')}Твоя коллекция в браузере</h2><p>До входа здесь уже было избранное или история. Добавить их к этому аккаунту?</p><button class="button secondary" type="button" data-action="import-library">Добавить в аккаунт${icon('arrow-right')}</button></section>` : ''}<p class="account-note">Запомни логин и пароль: восстановление через почту пока не подключено.</p></div></div>`;
}

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['auth-form', 'password-form'].includes(form.id)) return;
  event.preventDefault();
  const errorElement = $('.form-error', form);
  const submit = $('button[type="submit"]', form);
  const values = Object.fromEntries(new FormData(form));
  errorElement.hidden = true;
  if (values.confirm !== undefined && values.password !== values.confirm) { errorElement.textContent = 'Пароли не совпадают.'; errorElement.hidden = false; return; }
  submit.disabled = true;
  submit.setAttribute('aria-busy', 'true');
  try {
    if (form.id === 'auth-form') {
      const result = await accountRequest(accountDialog.dataset.mode === 'register' ? 'register' : 'login', { username: values.username, password: values.password });
      setAccount(result);
      accountDialog.close();
      navigate('/account');
      toast('Ты дома. Любимые истории рядом.');
    } else {
      const result = await accountRequest('password', { oldPassword: values.oldPassword, password: values.password });
      state.account.csrf = result.csrf;
      form.reset();
      toast('Пароль изменён. Другие сеансы завершены.');
    }
  } catch (error) { errorElement.textContent = error.message; errorElement.hidden = false; }
  finally { submit.disabled = false; submit.removeAttribute('aria-busy'); }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  switch (button.dataset.action) {
    case 'account': openAccount(); break;
    case 'auth-mode': openAccount(button.dataset.mode); break;
    case 'close-account': accountDialog.close(); syncDialogBody(); break;
    case 'reauth': persistLibrary(); setAccount({ user: null }); openAccount(); break;
    case 'show-password': {
      const input = button.previousElementSibling;
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.setAttribute('aria-label', visible ? 'Скрыть пароль' : 'Показать пароль');
      button.setAttribute('aria-pressed', String(visible));
      break;
    }
    case 'logout':
      button.disabled = true;
      try {
        await syncLibrary();
        if (state.account.dirty) { toast('Коллекция ещё не сохранена на сервере. Повтори синхронизацию перед выходом.'); break; }
        await accountRequest('logout', {});
        setAccount({ user: null });
        renderAccount();
        toast('Ты вышел из аккаунта');
      } catch (error) { toast(error.message); }
      finally { button.disabled = false; }
      break;
    case 'import-library': {
      const local = readStorage(STORAGE, emptyLibrary());
      state.library.favorites = [...new Map([...state.library.favorites, ...(local.favorites || [])].map(item => [item.alias, item])).values()];
      for (const [alias, entry] of Object.entries(local.history || {})) if (!state.library.history[alias] || entry.updatedAt > state.library.history[alias].updatedAt) state.library.history[alias] = entry;
      saveLibrary();
      await syncLibrary();
      refreshLibraryView();
      toast(state.account.dirty ? 'Коллекция добавлена. Сохраним, когда появится связь.' : 'Коллекция добавлена в аккаунт');
      break;
    }
    case 'sync-account':
      await syncLibrary();
      if (!state.account.dirty) {
        try {
          const data = await request('/account/me');
          if (data.user?.id === state.account.user?.id) setAccount(data);
          else { state.account.status = 'expired'; renderAccount(); }
        } catch { toast('Не удалось связаться с сервером. Попробуй позже.'); }
      }
      break;
  }
});

accountDialog.addEventListener('close', syncDialogBody);
accountDialog.addEventListener('click', event => {
  if (event.target !== accountDialog) return;
  const rect = accountDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) accountDialog.close();
});
window.addEventListener('online', () => syncLibrary());
window.addEventListener('pagehide', () => { if (state.account.dirty) syncLibrary({ keepalive: true }); });
document.addEventListener('visibilitychange', () => { if (document.hidden) syncLibrary({ keepalive: true }); });
window.addEventListener('storage', event => {
  if (!state.account.user || event.key !== libraryKey()) return;
  const other = readStorage(libraryKey(), null);
  if (!other) return;
  const rebased = rebaseLibrary(state.account.base, state.library, other);
  if (sameValue(state.library, rebased)) return;
  state.library = rebased;
  libraryChanged();
  refreshLibraryView();
});


;
'use strict';

function episodeAvailable(episode) { return Boolean(episode?.available || Object.keys(episode?.sources || {}).length); }

function addMoodCards() {
  const choices = [
    { tag: '01 / НАВСТРЕЧУ НЕИЗВЕСТНОМУ', title: 'За пределами обычного', note: 'Магия, приключения и новые миры', alias: 'sousou-no-frieren', route: '/catalog?genre=29' },
    { tag: '02 / ЧУТЬ БОЛЬШЕ ТЕПЛА', title: 'Поймать свой ритм', note: 'Уютные истории о самом близком', alias: 'bocchi-the-rock', route: '/catalog?genre=1' },
    { tag: '03 / СЕРДЦЕ ЗНАЕТ', title: 'Влюбиться в историю', note: 'Романтика с первой серии', alias: 'gotoubun-no-hanayome', route: '/catalog?q=5%20невест' },
  ];
  const items = [...state.home.popular, ...state.home.latest];
  const section = document.createElement('section');
  section.className = 'section mood-section';
  section.innerHTML = `<div class="section-head"><div><p class="eyebrow">ПОД ТВОЁ НАСТРОЕНИЕ</p><h2>Какой мир выберешь?</h2></div><span class="section-aside">Разные истории. Твои эмоции.</span></div><div class="mood-grid" aria-label="Аниме по настроению">${choices.map(choice => {
    const item = items.find(value => value.alias === choice.alias);
    return `<a class="mood-card" href="#${choice.route}">${item?.poster ? `<img src="${escapeHTML(item.poster)}" alt="" loading="lazy">` : ''}<small>${choice.tag}</small><strong>${choice.title}</strong><span>${choice.note}</span>${icon('arrow-up-right')}</a>`;
  }).join('')}</div>`;
  $('#popular-section')?.after(section);
}

;
'use strict';

const RECENT_SEARCHES = 'yoru.searches.v1';
const discoveryDialog = $('#discovery-dialog');
const discovery = { mood: 'any', unseen: true, alias: '', shown: new Set() };
const discoveryMoods = [
  { id: 'any', title: 'Любое', genres: [] },
  { id: 'cozy', title: 'Уют и смех', genres: ['Комедия', 'Повседневность', 'Музыка'] },
  { id: 'adventure', title: 'Приключения', genres: ['Приключения', 'Фэнтези', 'Экшен'] },
  { id: 'romance', title: 'Романтика', genres: ['Романтика'] },
];
const sleep = { mode: 'off', deadline: 0, timer: null };

function recentSearches() {
  const values = readStorage(RECENT_SEARCHES, []);
  return Array.isArray(values) ? values.filter(value => typeof value === 'string' && value.trim() && value.length <= 150).slice(0, 6) : [];
}

function closeSearchSuggestions() {
  $('#search-suggestions').hidden = true;
  $('#global-search').setAttribute('aria-expanded', 'false');
}

function showSearchSuggestions() {
  const input = $('#global-search');
  const query = input.value.trim().toLocaleLowerCase('ru');
  const recent = recentSearches().filter(value => !query || value.toLocaleLowerCase('ru').includes(query));
  $('#search-form .search-clear').hidden = !input.value;
  if (!recent.length) { closeSearchSuggestions(); return; }
  const panel = $('#search-suggestions');
  panel.innerHTML = `<div class="search-suggestions-head"><span>Недавно искал</span><button type="button" data-action="clear-recent">Очистить</button></div>${recent.map(value => `<button type="button" class="recent-search" data-action="recent-search" data-query="${escapeHTML(value)}">${icon('history')}<span>${escapeHTML(value)}</span>${icon('arrow-up-right')}</button>`).join('')}`;
  panel.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function submitSearch(value) {
  const query = value.trim().slice(0, 150);
  if (query) saveStorage(RECENT_SEARCHES, [query, ...recentSearches().filter(item => item.toLocaleLowerCase('ru') !== query.toLocaleLowerCase('ru'))].slice(0, 6));
  $('#global-search').value = query;
  $('#global-search').blur();
  closeSearchSuggestions();
  navigate(catalogRoute({ q: query }));
}

function decorateHome() {
  const strip = document.createElement('section');
  strip.className = 'evening-card';
  strip.setAttribute('aria-labelledby', 'evening-title');
  strip.innerHTML = `<span class="evening-symbol" aria-hidden="true">${icon('moon')}</span><div><p class="eyebrow">В ТВОЁМ НАСТРОЕНИИ</p><h2 id="evening-title">Что посмотрим сегодня?</h2><p>Немного магии, уюта или той самой романтики.</p></div><button class="button secondary" type="button" data-action="random">${icon('shuffle')}Подобрать на вечер${icon('arrow-right')}</button>`;
  $('.mood-section')?.after(strip);
}

function discoveryItems() {
  const mood = discoveryMoods.find(item => item.id === discovery.mood) || discoveryMoods[0];
  return [...new Map([...state.home.popular, ...state.home.latest].map(item => [item.alias, item])).values()]
    .filter(item => (!mood.genres.length || item.genres?.some(genre => mood.genres.includes(genre))) && (!discovery.unseen || !state.library.history[item.alias]));
}

function pickDiscovery() {
  const items = discoveryItems();
  let choices = items.filter(item => !discovery.shown.has(item.alias));
  if (!choices.length) {
    discovery.shown.clear();
    choices = items.filter(item => item.alias !== discovery.alias);
    if (!choices.length) choices = items;
  }
  const selected = choices[Math.floor(Math.random() * choices.length)];
  discovery.alias = selected?.alias || '';
  if (selected) discovery.shown.add(selected.alias);
  renderDiscovery();
}

function renderDiscovery() {
  const focused = discoveryDialog.contains(document.activeElement) ? document.activeElement : null;
  const action = focused?.dataset.action;
  const mood = focused?.dataset.mood;
  const moodScroll = $('.discovery-moods', discoveryDialog)?.scrollLeft || 0;
  const item = state.items.get(discovery.alias);
  discoveryDialog.innerHTML = `<button class="icon-button dialog-close" type="button" data-action="close-discovery" aria-label="Закрыть подбор">${icon('x')}</button><div class="discovery-heading"><p class="eyebrow">ЕЩЁ ОДНА ХОРОШАЯ ИСТОРИЯ</p><h2 id="discovery-title">Твой выбор на вечер<span class="accent">.</span></h2><p>Выбирай настроение, остальное — за нами.</p></div><div class="discovery-moods" role="group" aria-label="Настроение">${discoveryMoods.map(mood => `<button class="genre-pill${mood.id === discovery.mood ? ' active' : ''}" type="button" data-action="discovery-mood" data-mood="${mood.id}" aria-pressed="${mood.id === discovery.mood}">${mood.title}</button>`).join('')}</div><label class="discovery-unseen"><input id="discovery-unseen" type="checkbox"${discovery.unseen ? ' checked' : ''}>Ещё не смотрел</label><div class="discovery-result" aria-live="polite">${item ? `<div class="discovery-poster"><img src="${escapeHTML(item.poster)}" alt="${escapeHTML(item.name)}" width="350" height="500">${item.rating ? `<span class="card-rating">${icon('star')}${Number(item.rating).toFixed(1)}</span>` : ''}</div><div class="discovery-copy"><span class="discovery-kicker">МОЖЕТ, ЭТА ИСТОРИЯ?</span><h3>${escapeHTML(item.name)}</h3><p class="discovery-meta">${escapeHTML(item.year)} · ${escapeHTML(item.genres?.slice(0, 2).join(' · ') || item.type)}${item.total ? ` · ${escapeHTML(item.total)} ${plural(item.total, ['серия', 'серии', 'серий'])}` : ''}</p><p class="discovery-description">${escapeHTML(String(item.description || 'Открой описание, познакомься с героями и дай этой истории шанс.').replace(/<[^>]*>/g, '').slice(0, 190))}${item.description?.length > 190 ? '…' : ''}</p><div class="discovery-actions"><button class="button primary" type="button" data-action="discovery-watch">${icon('play', 'fill-play')}Смотреть</button><button class="button secondary" type="button" data-action="discovery-detail">Об аниме${icon('arrow-up-right')}</button></div></div>` : `<div class="discovery-empty">${icon('moon')}<h3>Здесь ты уже всё посмотрел</h3><p>Выбери другое настроение или отключи «Ещё не смотрел».</p></div>`}</div><button class="discovery-again" type="button" data-action="discovery-pick">${icon('shuffle')}Ещё вариант${icon('arrow-right')}</button>`;
  const actions = $('.discovery-actions', discoveryDialog);
  if (actions) $('.discovery-result', discoveryDialog).append(actions);
  $('.discovery-moods', discoveryDialog).scrollLeft = moodScroll;
  if (action) $$('[data-action]', discoveryDialog).find(button => button.dataset.action === action && button.dataset.mood === mood)?.focus({ preventScroll: true });
}

async function openDiscovery() {
  if (!state.home) return;
  discoveryDialog.innerHTML = `<button class="icon-button dialog-close" type="button" data-action="close-discovery" aria-label="Закрыть подбор">${icon('x')}</button><div class="discovery-heading"><h2 id="discovery-title">Твой выбор на вечер<span class="accent">.</span></h2></div>${pageLoading('Сверяем твою коллекцию…')}`;
  if (!discoveryDialog.open) discoveryDialog.showModal();
  syncDialogBody();
  await state.account.initializing;
  if (!discoveryDialog.open) return;
  discovery.shown.clear();
  pickDiscovery();
}

function closeDiscovery() {
  discoveryDialog.close();
  syncDialogBody();
}

function decoratePlayer() {
  $('.auto-next')?.insertAdjacentHTML('afterend', `<div class="player-extras"><label class="sleep-control" for="sleep-select">${icon('moon')}<span>Таймер сна</span><select id="sleep-select"><option value="off">Выключен</option><option value="15">15 минут</option><option value="30">30 минут</option><option value="45">45 минут</option><option value="episode">До конца серии</option></select></label><button class="player-pip" type="button" data-action="picture-in-picture"${document.pictureInPictureEnabled ? '' : ' hidden'}>${icon('monitor')}В отдельном окне</button><span id="sleep-status" class="sleep-status"></span></div>`);
  updateSleepStatus();
}

function updateSleepStatus(message = '') {
  const label = $('#sleep-status');
  if (label) label.textContent = message || (sleep.mode === 'episode' ? 'Остановимся после этой серии' : sleep.deadline ? `Пауза через ${Math.max(1, Math.ceil((sleep.deadline - Date.now()) / 60_000))} мин` : '');
  const select = $('#sleep-select');
  if (select) select.value = sleep.mode;
}

function cancelSleepTimer() {
  clearInterval(sleep.timer);
  sleep.timer = null;
  sleep.deadline = 0;
  sleep.mode = 'off';
  updateSleepStatus();
}

function setSleepTimer(mode) {
  cancelSleepTimer();
  if (!state.player || !['15', '30', '45', 'episode'].includes(mode)) return;
  sleep.mode = mode;
  if (mode !== 'episode') {
    sleep.deadline = Date.now() + Number(mode) * 60_000;
    sleep.timer = setInterval(checkSleepTimer, 1000);
  }
  updateSleepStatus();
  toast(mode === 'episode' ? 'После этой серии сделаем паузу. Спокойной ночи.' : `Таймер сна: пауза через ${mode} мин`);
}

function finishSleepTimer() {
  state.player?.video.pause();
  saveProgress(true);
  cancelSleepTimer();
  updateSleepStatus('Таймер завершён. Спокойной ночи.');
  toast('Таймер сна завершён. Продолжишь с этого места.');
}

function checkSleepTimer() {
  if (sleep.deadline && Date.now() >= sleep.deadline) { finishSleepTimer(); return true; }
  updateSleepStatus();
  return false;
}

function finishSleepEpisode() {
  if (checkSleepTimer()) return true;
  if (sleep.mode !== 'episode') return false;
  finishSleepTimer();
  return true;
}

const searchInput = $('#global-search');
searchInput.addEventListener('focus', showSearchSuggestions);
searchInput.addEventListener('input', showSearchSuggestions);
$('#search-form').addEventListener('focusout', () => {
  setTimeout(() => { if (!$('#search-form').contains(document.activeElement)) closeSearchSuggestions(); }, 0);
});
$('#search-form').addEventListener('keydown', event => {
  if (event.key === 'Escape') { closeSearchSuggestions(); searchInput.blur(); }
  if (!['ArrowDown', 'ArrowUp'].includes(event.key) || $('#search-suggestions').hidden) return;
  event.preventDefault();
  const choices = $$('.recent-search');
  const current = choices.indexOf(document.activeElement);
  choices[(current + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length]?.focus();
});

document.addEventListener('click', async event => {
  if (!event.target.closest('#search-form')) closeSearchSuggestions();
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  switch (button.dataset.action) {
    case 'clear-search': searchInput.value = ''; searchInput.focus(); showSearchSuggestions(); break;
    case 'recent-search': submitSearch(button.dataset.query); break;
    case 'clear-recent': saveStorage(RECENT_SEARCHES, []); closeSearchSuggestions(); searchInput.focus(); break;
    case 'close-discovery': closeDiscovery(); break;
    case 'discovery-mood': discovery.mood = button.dataset.mood; discovery.shown.clear(); pickDiscovery(); break;
    case 'discovery-pick': pickDiscovery(); break;
    case 'discovery-watch':
    case 'discovery-detail':
      closeDiscovery();
      navigate(`/${button.dataset.action === 'discovery-watch' ? 'watch' : 'anime'}/${discovery.alias}`);
      break;
    case 'picture-in-picture':
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else if (state.player?.video.readyState >= 1) await state.player.video.requestPictureInPicture();
        else toast('Подожди, пока загрузится серия');
      } catch { toast('Браузер пока не разрешил отдельное окно. Попробуй после начала просмотра.'); }
      break;
  }
});

document.addEventListener('change', event => {
  if (event.target.id === 'discovery-unseen') { discovery.unseen = event.target.checked; discovery.shown.clear(); pickDiscovery(); }
  if (event.target.id === 'sleep-select') setSleepTimer(event.target.value);
});
document.addEventListener('visibilitychange', checkSleepTimer);
discoveryDialog.addEventListener('close', syncDialogBody);
discoveryDialog.addEventListener('click', event => {
  if (event.target !== discoveryDialog) return;
  const rect = discoveryDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDiscovery();
});
if (window.visualViewport) {
  const syncKeyboard = () => document.body.classList.toggle('keyboard-open', window.visualViewport.height < document.documentElement.clientHeight - 150);
  window.visualViewport.addEventListener('resize', syncKeyboard);
}

boot();
