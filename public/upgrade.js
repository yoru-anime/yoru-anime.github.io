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
