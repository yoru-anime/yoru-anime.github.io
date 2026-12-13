'use strict';

// A timed-out script can finish after a retry. Install the controls once.
(() => {
if (typeof window.watchMarkup === 'function') return;

Object.assign(ICONS, {
  pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>',
  volume: '<path d="m11 4-6 5H2v6h3l6 5V4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  muted: '<path d="m11 4-6 5H2v6h3l6 5V4Zm5 5 6 6m0-6-6 6"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  collapse: '<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5"/>',
  next: '<path d="m5 4 11 8-11 8V4ZM19 4v16"/>',
  rewind: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/><text x="12" y="16" text-anchor="middle" font-size="9" stroke="none" fill="currentColor">10</text>',
  forward: '<path d="M21 10a9 9 0 1 0-2 8M21 4v6h-6"/><text x="12" y="16" text-anchor="middle" font-size="9" stroke="none" fill="currentColor">10</text>',
  captions: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h4m-4 4h3m4-4h3m-3 4h3"/>',
  upload: '<path d="M12 15V3m-4 4 4-4 4 4"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  settings: '<path d="m10 3-.6 2.2-2 .8-2-1.1-2 3.4L5 10v2l-1.6 1.7 2 3.4 2-1.1 2 .8.6 2.2h4l.6-2.2 2-.8 2 1.1 2-3.4L19 12v-2l1.6-1.7-2-3.4-2 1.1-2-.8L14 3Z"/><circle cx="12" cy="11" r="3"/>',
});

function watchMarkup(release) {
  const alias = escapeHTML(release.alias);
  return `<div class="watch-header">
    <a class="watch-back" href="#/anime/${alias}">${icon('chevron-left')}Об аниме</a>
    <span class="watch-release-name">${escapeHTML(release.name)}</span>
    <button class="watch-cinema" type="button" data-action="cinema" aria-pressed="false">${icon('monitor')}Кинотеатральный режим</button>
  </div>
  <div class="watch-layout">
    <section class="watch-main" aria-label="Видеоплеер YORU">
      <div class="player-frame is-paused" tabindex="0" aria-label="Плеер. Пробел — пауза, стрелки — перемотка">
        <div class="player-viewport">
        <video id="anime-video" playsinline preload="metadata" aria-label="Аниме в озвучке ${escapeHTML(release.voice || 'AniLibria')}"></video>
        <div class="player-topline"><span class="player-wordmark">yoru<span>.</span></span><div class="player-context"><span id="player-voice-label">${escapeHTML(release.voice || 'AniLibria')}</span><span class="player-context-divider">/</span><span id="player-episode-label"></span><button class="player-control player-settings-toggle" type="button" data-action="player-settings" aria-label="Качество и озвучка" aria-expanded="false" aria-controls="player-settings" title="Качество и озвучка">${icon('settings')}</button></div></div>
        <div class="player-settings" id="player-settings" hidden><p>Твой просмотр</p><label>Качество<select id="fullscreen-quality" aria-label="Качество видео в плеере"></select></label><label>Озвучка<select id="fullscreen-voice" aria-label="Студия озвучки в плеере"></select></label><small>Настройки применяются без выхода из полного экрана</small></div>
        <button class="player-big-play" type="button" data-action="player-play" aria-label="Воспроизвести">${icon('play')}</button>
        <span class="player-feedback" id="player-feedback" role="status" aria-live="polite"></span>
        <div class="player-status" id="player-status" role="status">${playerLoading()}</div>
        <button class="skip-opening" type="button" data-action="skip-opening" hidden><span class="skip-opening-label">Пропустить опенинг</span>${icon('chevron-right')}</button>
        <div class="player-controls" role="group" aria-label="Управление воспроизведением">
          <div class="player-seek"><div class="player-buffer" id="player-buffer"></div><input id="seek-input" type="range" min="0" max="1" step="0.1" value="0" disabled aria-label="Позиция воспроизведения"><output id="seek-preview" hidden></output></div>
          <div class="player-control-row">
            <button class="player-control" type="button" data-action="player-play" id="play-toggle" aria-label="Воспроизвести" title="Воспроизвести (Пробел)">${icon('play')}</button>
            <button class="player-control player-skip" type="button" data-action="player-rewind" aria-label="Назад на 10 секунд" title="Назад на 10 секунд (←)">${icon('rewind')}</button>
            <button class="player-control player-skip" type="button" data-action="player-forward" aria-label="Вперёд на 10 секунд" title="Вперёд на 10 секунд (→)">${icon('forward')}</button>
            <button class="player-control" type="button" data-action="player-next" aria-label="Следующая серия" title="Следующая серия (N)">${icon('next')}</button>
            <div class="player-volume"><button class="player-control" id="mute-toggle" type="button" data-action="player-mute" aria-label="Выключить звук" title="Выключить звук (M)">${icon('volume')}</button><input id="volume-input" type="range" min="0" max="1" step="0.05" value="0.8" aria-label="Громкость"></div>
            <span class="player-time"><output id="current-time">0:00</output><span>/</span><output id="duration-time">0:00</output></span>
            <label class="player-speed" title="Скорость воспроизведения"><select id="speed-select" aria-label="Скорость воспроизведения">${[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(speed => `<option value="${speed}">${speed}×</option>`).join('')}</select></label>
            <div class="player-subtitles"><button class="player-control" type="button" data-action="subtitle-menu" aria-label="Субтитры" aria-expanded="false" aria-controls="subtitle-menu" title="Субтитры">${icon('captions')}</button><div class="subtitle-menu" id="subtitle-menu" hidden><label>Субтитры<select id="subtitle-select" aria-label="Дорожка субтитров" title="Субтитры источника" disabled><option value="-1">Нет дорожек</option></select></label><button class="subtitle-upload" type="button" data-action="subtitle-file">${icon('upload')}Загрузить .vtt или .srt</button><input id="subtitle-file" type="file" accept=".vtt,.srt,text/vtt,application/x-subrip" hidden></div></div>
            <button class="player-control" id="fullscreen-toggle" type="button" data-action="player-fullscreen" aria-label="Полный экран" title="Полный экран (F)">${icon('expand')}</button>
          </div>
        </div>
        </div>
      </div>
      <div class="player-toolbar"><label class="voice-label">${icon('headphones')}<span>Озвучка</span><select class="quality-select voice-select" id="voice-select" aria-label="Студия озвучки"><option value="${escapeHTML(release.provider || 'anilibria')}">${escapeHTML(release.voice || 'AniLibria')}</option></select></label><label class="quality-label">Качество<select class="quality-select" id="quality-select" aria-label="Качество видео"></select></label></div>
      <p class="voice-status is-checking" id="voice-status" role="status">Проверяем остальные озвучки…</p>
      <h1 class="player-title">${escapeHTML(release.name)}</h1><p class="episode-subtitle" id="episode-subtitle"></p>
      <div class="watch-actions">
        <button class="button secondary" type="button" data-action="previous-episode" id="previous-episode">${icon('chevron-left')}Предыдущая</button>
        <button class="button secondary" type="button" data-action="favorite" data-alias="${alias}" aria-pressed="${isFavorite(release.alias)}">${icon(isFavorite(release.alias) ? 'check' : 'bookmark')}<span>${isFavorite(release.alias) ? 'В избранном' : 'В избранное'}</span></button>
        <button class="button primary next-button" type="button" data-action="next-episode" id="next-episode">Следующая${icon('chevron-right')}</button>
      </div>
      <label class="auto-next"><input id="auto-next" type="checkbox"${state.settings.autoNext ? ' checked' : ''}>Следующая серия автоматически</label>
      <p class="player-shortcuts"><kbd>Пробел</kbd> пауза <kbd>←</kbd><kbd>→</kbd> 10 секунд <kbd>F</kbd> полный экран <kbd>M</kbd> звук <kbd>N</kbd> следующая серия</p>
      ${release.stale ? '<p class="source-notice">Используем сохранённые ссылки на серии. Если видео не загрузится, попробуй позже.</p>' : ''}
    </section>
    <aside class="episode-playlist" aria-label="Список серий"><div class="playlist-head"><div><p class="eyebrow">ПРОДОЛЖАЕМ ИСТОРИЮ</p><h2>Серии</h2></div><span>${release.episodes.length}</span></div><div class="playlist-scroll">${release.episodes.map(episode => `<button class="playlist-episode" type="button" data-action="episode" data-episode="${escapeHTML(episode.number)}" aria-label="Серия ${escapeHTML(episode.number)}. ${escapeHTML(episode.name)}"${!episodeAvailable(episode) ? ' disabled' : ''}><span class="playlist-index">${escapeHTML(String(episode.number).padStart(2, '0'))}</span>${episode.preview ? `<img class="playlist-preview" src="${escapeHTML(episode.preview)}" alt="" loading="lazy">` : ''}<span class="playlist-copy"><strong>${escapeHTML(episode.name)}</strong><small>Серия ${escapeHTML(episode.number)} · ${escapeHTML(Math.ceil(episode.duration / 60))} мин</small></span></button>`).join('')}</div></aside>
  </div>`;
}

const VOICE_LABELS = { anilibria: 'AniLibria', dreamcast: 'Dream Cast', anidub: 'AniDUB' };

function voiceEpisodes(player = state.player) {
  if (!player) return [];
  const numbers = player.voices?.voices.find(voice => voice.provider === player.provider)?.episodes || (player.provider === (player.release.provider || 'anilibria') ? player.release.episodes.filter(episodeAvailable).map(episode => episode.number) : []);
  return player.release.episodes.filter(episode => numbers.includes(episode.number));
}

function paintVoices(player) {
  if (state.player !== player || !player.episode) return;
  const select = $('#voice-select');
  const current = player.episode.number;
  select.innerHTML = Object.entries(VOICE_LABELS).map(([provider, label]) => {
    const voice = player.voices?.voices.find(item => item.provider === provider);
    const available = voice?.episodes.includes(current) || provider === (player.release.provider || 'anilibria') && episodeAvailable(player.release.episodes.find(e => e.number === current));
    const unavailable = player.voices?.unavailable.find(item => item.provider === provider);
    const note = available ? '' : player.voices?.pending?.includes(provider) || !player.voices ? ' · ищем…' : unavailable?.reason === 'unreachable' ? ' · источник не отвечает' : voice ? ' · нет этой серии' : ' · не найдена';
    return `<option value="${provider}"${provider === player.provider ? ' selected' : ''}${!available ? ' disabled' : ''}>${escapeHTML(label + note)}</option>`;
  }).join('');
  $('#fullscreen-voice').innerHTML = select.innerHTML;
  const available = voiceEpisodes(player);
  const index = available.findIndex(e => e.number === current);
  $('#previous-episode').disabled = index <= 0;
  $('#next-episode').disabled = index < 0 || index >= available.length - 1;
  $('[data-action="player-next"]').disabled = $('#next-episode').disabled;
  $$('.playlist-episode').forEach(button => { button.disabled = !available.some(e => e.number === Number(button.dataset.episode)); });
  player.video.setAttribute('aria-label', `Аниме в озвучке ${VOICE_LABELS[player.provider]}`);
  $('#player-voice-label').textContent = VOICE_LABELS[player.provider];
}

async function loadPlayerVoices(player, preferred = 'anilibria') {
  const lookup = player.voiceLookup = (player.voiceLookup || 0) + 1;
  player.voiceRequest?.abort();
  const controller = player.voiceRequest = new AbortController();
  const primary = player.release.provider || 'anilibria';
  const providers = Object.keys(VOICE_LABELS).filter(provider => provider !== primary);
  const output = $('#voice-status');
  player.voices ||= { voices: player.release.episodes.some(episodeAvailable) ? [{ provider: primary, voice: VOICE_LABELS[primary], episodes: player.release.episodes.filter(episodeAvailable).map(episode => episode.number) }] : [], unavailable: [] };
  player.voices.pending = [...providers];
  const current = () => state.player === player && player.voiceLookup === lookup && !controller.signal.aborted;
  const paint = () => {
    if (!current()) return;
    paintVoices(player);
    const result = player.voices;
    output.classList.toggle('is-checking', result.pending.length > 0);
    output.textContent = result.pending.length ? `Доступно студий: ${result.voices.length}. Проверяем остальные…` : result.voices.length > 1 ? `Доступно студий: ${result.voices.length}. Выбирай озвучку в своём ритме.` : result.voices.length ? `Для этого аниме пока найдена озвучка ${VOICE_LABELS[result.voices[0].provider]}.` : 'Доступных серий пока не найдено.';
    if (!result.pending.length && result.unavailable.some(item => item.reason === 'unreachable')) {
      output.append(' Часть источников не ответила.');
      const retry = document.createElement('button'); retry.type = 'button'; retry.dataset.action = 'retry-voices'; retry.textContent = 'Проверить ещё раз'; output.append(' ', retry);
    }
  };
  paint();
  await Promise.allSettled(providers.map(async provider => {
    let voice;
    try {
      const result = await requestVoice(player, `/data/voices/${encodeURIComponent(player.release.alias)}?provider=${provider}`, { timeout: 26_000, attempts: 1, signal: controller.signal });
      if (!current()) return;
      voice = result.voices.find(item => item.provider === provider);
      cacheCatalogVoice(player.release.alias, provider, result);
      player.voices.voices = player.voices.voices.filter(item => item.provider !== provider);
      player.voices.unavailable = player.voices.unavailable.filter(item => item.provider !== provider);
      if (voice) {
        player.voices.voices.push(voice);
        for (const number of voice.episodes) if (!player.release.episodes.some(episode => episode.number === number)) {
          player.release.episodes.push({ number, name: `Серия ${number}`, duration: (player.release.duration || 24) * 60, sources: {} });
          const button = document.createElement('button'); button.className = 'playlist-episode'; button.type = 'button'; button.dataset.action = 'episode'; button.dataset.episode = number; button.setAttribute('aria-label', `Серия ${number}`);
          button.innerHTML = `<span class="playlist-index">${number}</span><span class="playlist-copy"><strong>Серия ${number}</strong></span>`;
          const before = $$('.playlist-episode').find(item => Number(item.dataset.episode) > number);
          $('.playlist-scroll').insertBefore(button, before || null);
        }
        player.release.episodes.sort((a, b) => a.number - b.number);
        $('.playlist-head > span').textContent = player.release.episodes.length;
      }
      else player.voices.unavailable.push(result.unavailable.find(item => item.provider === provider) || { provider, reason: 'not-found' });
    } catch {
      if (!current()) return;
      player.voices.unavailable = player.voices.unavailable.filter(item => item.provider !== provider);
      player.voices.unavailable.push({ provider, reason: 'unreachable' });
    }
    if (!current()) return;
    player.voices.pending = player.voices.pending.filter(item => item !== provider);
    paint();
    if (!player.awaitingVoice || player.voiceChanged || player.voices.pending.includes(preferred)) return;
    const number = player.requestedEpisode || player.episode?.number || 1;
    const selected = player.voices.voices.find(item => item.provider === preferred && item.episodes.includes(number)) || player.voices.voices.find(item => item.episodes.includes(number));
    if (selected) {
      if (selected.provider !== preferred) toast(`${VOICE_LABELS[preferred]} сейчас недоступна для этой серии. Выбрана ${VOICE_LABELS[selected.provider]}.`);
      await switchVoice(selected.provider, number);
    } else if (!player.voices.pending.length) {
      const first = player.voices.voices.find(item => item.episodes.length);
      if (first) await switchVoice(first.provider, first.episodes[0]);
      else { player.awaitingVoice = false; showPlayerError('Доступных серий пока нет. Попробуй позже или открой страницу источника.'); }
    }
  }));
}

async function switchVoice(provider, requestedNumber) {
  const player = state.player;
  const number = requestedNumber || player?.episode?.number;
  if (!player || !number || provider === player.provider && !player.awaitingVoice && number === player.episode?.number) return;
  if (!player.voices?.voices.some(voice => voice.provider === provider && voice.episodes.includes(number))) return;
  const change = player.voiceSwitch = (player.voiceSwitch || 0) + 1;
  const selection = player.selection;
  const alias = catalogSourceAlias(player.release.alias, provider);
  if (alias !== player.release.alias) {
    try { await loadRelease(alias); }
    catch (error) { if (state.player === player && player.voiceSwitch === change && player.selection === selection) { if (player.awaitingVoice) showPlayerError(error.message); else toast(error.message); } return; }
    if (state.player !== player || player.voiceSwitch !== change || player.selection !== selection) return;
    state.voiceTransition = { alias, provider, episode: number, resume: player.loading ? player.playback?.resume || 0 : player.video.currentTime, playing: player.loading ? player.playback?.playing ?? true : !player.video.paused };
    state.settings.voice = provider;
    saveStorage(SETTINGS, state.settings);
    navigate(watchRoute(alias, number, provider));
    return;
  }
  const resume = player.loading ? player.playback?.resume || 0 : player.video.currentTime;
  const playing = player.loading ? player.playback?.playing ?? true : !player.video.paused;
  const selected = await selectEpisode(number, { provider, resume, playing });
  if (selected && state.player === player && player.provider === provider) {
    state.settings.voice = provider;
    saveStorage(SETTINGS, state.settings);
    const route = parseRoute();
    if (route.pathname === `/watch/${player.release.alias}`) {
      route.params.set('voice', provider);
      state.baseRoute = `${route.pathname}?${route.params}`;
      history.replaceState(null, '', `#${state.baseRoute}`);
    }
  }
}

function playerTime(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(value / 3600);
  return `${hours ? `${hours}:` : ''}${hours ? String(Math.floor(value / 60) % 60).padStart(2, '0') : Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function playerFeedback(message) {
  const player = state.player;
  if (!player) return;
  const output = $('#player-feedback');
  output.textContent = message;
  output.classList.add('visible');
  clearTimeout(player.feedbackTimer);
  player.feedbackTimer = setTimeout(() => output.classList.remove('visible'), 900);
}

function refreshSubtitleMenu(player = state.player) {
  const select = $('#subtitle-select');
  if (!select || !player || state.player !== player) return;
  const hlsTracks = player.subtitleTracks || [];
  const nativeTracks = [...player.video.textTracks].filter(track => ['captions', 'subtitles'].includes(track.kind));
  const choices = [
    ...hlsTracks.map((track, index) => ({ type: 'hls', index, track, value: `hls:${index}`, label: track.name || track.lang || `Дорожка ${index + 1}` })),
    ...nativeTracks.map((track, index) => ({ type: 'native', index, track, value: `native:${index}`, label: track.label || track.language || `Субтитры ${index + 1}` })),
  ];
  player.subtitleChoices = choices;
  select.replaceChildren(new Option(choices.length ? 'Выкл.' : 'Нет дорожек', '-1'));
  for (const choice of choices) select.add(new Option(choice.label, choice.value));
  select.disabled = choices.length === 0;
  select.title = choices.length ? 'Выбрать дорожку субтитров' : 'В источнике нет дорожек. Можно загрузить файл .vtt или .srt.';
  const activeHls = player.hls?.subtitleTrack ?? -1;
  const activeNative = choices.find(choice => choice.type === 'native' && choice.track.mode === 'showing');
  select.value = activeHls >= 0 && hlsTracks[activeHls] ? `hls:${activeHls}` : activeNative?.value || '-1';
}

function selectPlayerSubtitles(player, value) {
  const choice = player.subtitleChoices?.find(item => item.value === value);
  if (player.hls && (value === '-1' || choice?.type === 'hls')) {
    for (const track of player.video.textTracks) if (['captions', 'subtitles'].includes(track.kind)) track.mode = 'disabled';
    player.hls.subtitleDisplay = true;
    player.hls.subtitleTrack = choice?.type === 'hls' ? choice.index : -1;
  } else {
    if (player.hls) player.hls.subtitleTrack = -1;
    for (const track of player.video.textTracks) {
      if (['captions', 'subtitles'].includes(track.kind)) track.mode = 'disabled';
    }
    if (choice?.type === 'native') choice.track.mode = 'showing';
  }
  refreshSubtitleMenu(player);
}

function toWebVtt(filename, contents) {
  let text = String(contents).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (/\.srt$/i.test(filename)) {
    text = text.replace(/(\d{2}:)?\d{2}:\d{2},\d{3}/g, timestamp => timestamp.replace(',', '.'));
    text = `WEBVTT\n\n${text}`;
  } else if (!/^WEBVTT(?:\s|$)/.test(text)) {
    throw new Error('Файл не похож на WebVTT. Выбери .vtt или .srt.');
  }
  if (!/^WEBVTT(?:\s|$)/.test(text) || !/\d{2}:\d{2}:\d{2}\.\d{3}\s+-->\s+/.test(text)) {
    throw new Error('В файле не найдены корректные таймкоды субтитров.');
  }
  return `${text}\n`;
}

async function addLocalSubtitle(player, file) {
  if (!file || file.size > 5 * 1024 * 1024) throw new Error('Файл субтитров должен быть не больше 5 МБ.');
  const contents = toWebVtt(file.name, await file.text());
  if (state.player !== player) return;
  const track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = file.name.replace(/\.(?:vtt|srt)$/i, '').slice(0, 100) || 'Мои субтитры';
  track.srclang = 'und';
  track.src = URL.createObjectURL(new Blob([contents], { type: 'text/vtt' }));
  player.subtitleObjectURLs ||= new Set();
  player.subtitleObjectURLs.add(track.src);
  track.addEventListener('load', () => {
    if (state.player !== player) return;
    const added = [...player.video.textTracks].find(item => item.label === track.label && item.kind === 'subtitles');
    if (added) {
      for (const item of player.video.textTracks) if (['captions', 'subtitles'].includes(item.kind)) item.mode = 'disabled';
      added.mode = 'showing';
    }
    refreshSubtitleMenu(player);
  }, { once: true });
  player.video.append(track);
  const nativeTrack = track.track;
  for (const item of player.video.textTracks) if (item !== nativeTrack && ['captions', 'subtitles'].includes(item.kind)) item.mode = 'disabled';
  nativeTrack.mode = 'showing';
  refreshSubtitleMenu(player);
}

async function togglePlayback() {
  const player = state.player;
  if (!player) return;
  if (!player.video.paused) { player.video.pause(); return; }
  try { await player.video.play(); }
  catch (error) { if (state.player === player && error.name !== 'AbortError') toast('Нажми «Повторить», если серия ещё не загрузилась.'); }
}

function seekPlayer(offset) {
  const video = state.player?.video;
  if (!video || !Number.isFinite(video.duration)) return;
  video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + offset));
  playerFeedback(`${offset > 0 ? '+' : '−'}${Math.abs(offset)} с`);
}

function openingSkip(player = state.player) {
  if (!player?.episode || player.loading || !Number.isFinite(player.video.duration) || player.video.duration <= 0) return null;
  const { currentTime, duration } = player.video;
  for (const type of ['opening', 'ending']) {
    if (player.analysisMarkers?.has(type) && Math.abs(duration - player.episode.analysis.duration) > 1) continue;
    const { startAt, endAt } = player.episode[type] || {};
    if (Number.isFinite(startAt) && Number.isFinite(endAt) && startAt >= 0 && endAt > startAt + 2 && endAt <= duration && currentTime >= startAt && currentTime < endAt - 0.3) return { target: endAt, type };
  }
  return null;
}

function syncOpeningSkip() {
  const button = $('.skip-opening');
  if (!button) return;
  const skip = openingSkip();
  button.hidden = !skip;
  if (!skip) return;
  button.dataset.mode = skip.type;
  $('.skip-opening-label', button).textContent = skip.type === 'opening' ? 'Пропустить опенинг' : 'Пропустить эндинг';
  button.title = skip.type === 'opening' ? 'Перейти к концу опенинга' : 'Перейти к концу эндинга';
}

function skipOpening() {
  const skip = openingSkip();
  if (!skip) return;
  state.player.video.currentTime = skip.target;
  playerFeedback(skip.type === 'opening' ? 'Опенинг пропущен' : 'Эндинг пропущен');
  syncOpeningSkip();
}

function clearMediaAnalysis(player) {
  clearTimeout(player.analysisTimer);
  player.analysisRequest?.abort();
  for (const type of player.analysisMarkers || []) if (player.episode) delete player.episode[type];
  player.analysisMarkers = new Set();
  if (player.adMute) { player.video.muted = player.adMute.previous; player.adMute = null; }
  player.analysisTrack?.remove();
  player.analysisTrack = null;
  player.analysisTrackRequest = null;
  if (player.analysisTrackURL) { URL.revokeObjectURL(player.analysisTrackURL); player.analysisTrackURL = null; }
}

async function syncAnalysisSubtitles(player) {
  const result = player.episode?.analysis;
  const duration = player.video.duration;
  const aligned = result?.status === 'ready' && Number.isFinite(duration) && Math.abs(duration - result.duration) <= 1;
  if (!aligned) {
    if (player.analysisTrack) {
      player.analysisTrack.remove();
      player.analysisTrack = null;
      if (player.analysisTrackURL) URL.revokeObjectURL(player.analysisTrackURL);
      player.analysisTrackURL = null;
      refreshSubtitleMenu(player);
    }
    return;
  }
  if (!result.subtitles || player.analysisTrack || player.analysisTrackRequest) return;
  const request = player.analysisTrackRequest = {};
  const selection = player.selection;
  const current = () => state.player === player && player.selection === selection && player.episode?.analysis === result && Number.isFinite(player.video.duration) && Math.abs(player.video.duration - result.duration) <= 1;
  try {
    const response = await backendFetch(result.subtitles, { signal: player.analysisRequest?.signal });
    if (!response.ok) return;
    const contents = await response.text();
    if (!current()) return;
    const track = document.createElement('track');
    track.kind = 'subtitles'; track.label = 'Русский · распознано сервером'; track.srclang = 'ru';
    track.src = player.analysisTrackURL = URL.createObjectURL(new Blob([contents], { type: 'text/vtt' }));
    player.analysisTrack = track;
    player.video.append(track);
    refreshSubtitleMenu(player);
  } catch { /* Subtitles are optional and may be retried with analysis. */ }
  finally { if (player.analysisTrackRequest === request) player.analysisTrackRequest = null; }
}

async function loadMediaAnalysis(player) {
  const selection = player.selection;
  player.analysisRequest?.abort();
  const controller = player.analysisRequest = new AbortController();
  const current = () => state.player === player && player.selection === selection && !controller.signal.aborted;
  try {
    const route = `/data/analysis/${encodeURIComponent(player.release.alias)}/${player.provider}/${player.episode.number}`;
    const result = player.episode.analysis?.status === 'ready' ? player.episode.analysis : await requestVoice(player, route, { timeout: 12000, attempts: 1, signal: controller.signal });
    if (!current()) return;
    player.episode.analysis = result;
    if (result.status === 'ready') {
      for (const type of ['opening', 'ending']) if (result[type]?.endAt > result[type]?.startAt + 2 && !(player.episode[type]?.endAt > player.episode[type]?.startAt + 2)) {
        player.episode[type] = result[type];
        player.analysisMarkers.add(type);
      }
      syncAdFiltering(player);
      syncOpeningSkip();
      await syncAnalysisSubtitles(player);
    } else if (['queued', 'processing'].includes(result.status)) player.analysisTimer = setTimeout(() => { if (current()) loadMediaAnalysis(player); }, 60000);
  } catch {
    // Keep an outage from permanently stopping analysis updates for this series.
    if (current()) player.analysisTimer = setTimeout(() => { if (current()) loadMediaAnalysis(player); }, 60000);
  }
}

function togglePlayerMute(player) {
  if (player.adMute) { player.adMute.previous = !player.adMute.previous; return; }
  if (player.video.muted || player.video.volume === 0) { if (player.video.volume === 0) player.video.volume = 0.8; player.video.muted = false; }
  else player.video.muted = true;
}

function syncAdFiltering(player) {
  const video = player.video;
  const data = player.episode?.analysis;
  const duration = video.duration;
  const aligned = data?.status === 'ready' && Number.isFinite(duration) && Math.abs(duration - data.duration) <= 1;
  const ad = aligned && data.ads?.find(ad => video.currentTime >= ad.startAt && video.currentTime < ad.endAt && ad.endAt <= duration);
  if (ad?.action === 'skip' && !player.loading) {
    video.currentTime = ad.endAt;
    playerFeedback('Рекламная вставка пропущена');
  }
  if (ad?.action === 'mute') {
    if (!player.adMute) player.adMute = { previous: video.muted };
    if (!video.muted) video.muted = true;
  } else if (player.adMute) {
    const previous = player.adMute.previous;
    video.muted = previous;
    player.adMute = null;
  }
}

async function togglePlayerFullscreen() {
  const player = state.player;
  const frame = $('.player-frame');
  if (!player || !frame) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    else if (frame.requestFullscreen) await frame.requestFullscreen();
    else if (frame.webkitRequestFullscreen) frame.webkitRequestFullscreen();
    else if (player.video.webkitEnterFullscreen) player.video.webkitEnterFullscreen();
    else toast('Полный экран недоступен в этом браузере');
  } catch { toast('Браузер не разрешил полный экран. Попробуй ещё раз.'); }
}

function bindCustomControls(player) {
  const { video } = player;
  const frame = $('.player-frame');
  const seek = $('#seek-input');
  const volume = $('#volume-input');
  const controller = new AbortController();
  const on = (element, type, handler) => element.addEventListener(type, handler, { signal: controller.signal });
  let hideTimer;
  let fullscreenSession = 0;
  let orientationOwned = false;
  let inFullscreen = false;
  const touchScreen = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  const full = () => document.fullscreenElement === frame || document.webkitFullscreenElement === frame;
  const syncLandscapeCanvas = () => {
    frame.classList.toggle('fullscreen-portrait', full() && touchScreen() && innerHeight > innerWidth);
  };
  const unlockOrientation = () => {
    if (!orientationOwned) return;
    orientationOwned = false;
    try { screen.orientation?.unlock?.(); } catch {}
  };
  const syncFullscreen = () => {
    const active = full();
    const button = $('#fullscreen-toggle');
    button.innerHTML = icon(active ? 'collapse' : 'expand');
    button.setAttribute('aria-label', active ? 'Выйти из полного экрана' : 'Полный экран');
    syncLandscapeCanvas();
    if (active !== inFullscreen) {
      inFullscreen = active;
      const session = ++fullscreenSession;
      if (active && touchScreen() && screen.orientation?.lock) {
        orientationOwned = true;
        // The canvas rotates immediately if the browser declines the OS lock.
        Promise.resolve().then(() => screen.orientation.lock('landscape')).then(() => {
          if (state.player !== player || !full()) {
            orientationOwned = false;
            try { screen.orientation.unlock(); } catch {}
          }
          else if (session !== fullscreenSession) return;
          else syncLandscapeCanvas();
        }).catch(() => { if (session === fullscreenSession) { orientationOwned = false; syncLandscapeCanvas(); } });
      } else if (!active) unlockOrientation();
    }
    reveal();
  };
  const reveal = () => {
    frame.classList.remove('controls-hidden');
    clearTimeout(hideTimer);
    if (!video.paused && !player.scrubbing) hideTimer = setTimeout(() => {
      const fullscreen = document.fullscreenElement === frame || document.webkitFullscreenElement === frame;
      if ((!frame.contains(document.activeElement) || fullscreen) && $('#subtitle-menu').hidden && $('#player-settings').hidden && !player.scrubbing && $('#player-status').hidden) frame.classList.add('controls-hidden');
    }, 3000);
  };
  const paintRange = (input, value, maximum) => input.style.setProperty('--range-progress', `${maximum ? Math.max(0, Math.min(100, value / maximum * 100)) : 0}%`);
  const syncTime = () => {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    seek.disabled = !duration;
    seek.max = String(duration || 1);
    $('#duration-time').value = playerTime(duration);
    if (!player.scrubbing) {
      seek.value = String(video.currentTime);
      $('#current-time').value = playerTime(video.currentTime);
      seek.setAttribute('aria-valuetext', `${playerTime(video.currentTime)} из ${playerTime(duration)}`);
      paintRange(seek, video.currentTime, duration);
    }
    let buffered = 0;
    for (let index = 0; index < video.buffered.length; index++) {
      if (video.buffered.start(index) <= video.currentTime + 0.5) buffered = video.buffered.end(index);
    }
    $('#player-buffer').style.width = `${duration ? Math.min(100, buffered / duration * 100) : 0}%`;
  };
  const syncPlayback = () => {
    frame.classList.toggle('is-paused', video.paused);
    const button = $('#play-toggle');
    const label = video.paused ? 'Воспроизвести' : 'Пауза';
    button.innerHTML = icon(video.paused ? 'play' : 'pause');
    button.setAttribute('aria-label', label);
    button.title = `${label} (Пробел)`;
    reveal();
  };
  const syncVolume = () => {
    const muted = video.muted || video.volume === 0;
    $('#mute-toggle').innerHTML = icon(muted ? 'muted' : 'volume');
    $('#mute-toggle').setAttribute('aria-label', muted ? 'Включить звук' : 'Выключить звук');
    volume.value = String(video.muted ? 0 : video.volume);
    volume.setAttribute('aria-valuetext', `${Math.round(Number(volume.value) * 100)}%`);
    paintRange(volume, Number(volume.value), 1);
  };
  on(frame, 'pointermove', reveal);
  on(frame, 'pointerdown', reveal);
  on(frame, 'focusin', reveal);
  on(frame, 'focusout', reveal);
  on(video, 'click', togglePlayback);
  on(video, 'dblclick', togglePlayerFullscreen);
  on($('#fullscreen-quality'), 'change', event => {
    const select = $('#quality-select');
    select.value = event.target.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    $('#player-settings').hidden = true;
    $('[data-action="player-settings"]').setAttribute('aria-expanded', 'false');
    reveal();
  });
  on($('#fullscreen-voice'), 'change', event => {
    const select = $('#voice-select');
    select.value = event.target.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    $('#player-settings').hidden = true;
    $('[data-action="player-settings"]').setAttribute('aria-expanded', 'false');
    reveal();
  });
  for (const event of ['play', 'pause', 'ended']) on(video, event, syncPlayback);
  for (const event of ['timeupdate', 'durationchange', 'loadedmetadata', 'progress', 'emptied']) on(video, event, syncTime);
  for (const event of ['timeupdate', 'seeking', 'seeked', 'canplay', 'playing', 'loadedmetadata']) on(video, event, () => { syncAdFiltering(player); syncOpeningSkip(); });
  for (const event of ['loadedmetadata', 'durationchange']) on(video, event, () => { syncAnalysisSubtitles(player); });
  let videoFrame;
  const filterFrame = () => { syncAdFiltering(player); videoFrame = video.requestVideoFrameCallback(filterFrame); };
  if (video.requestVideoFrameCallback) videoFrame = video.requestVideoFrameCallback(filterFrame);
  on(video, 'volumechange', syncVolume);
  on(video.textTracks, 'addtrack', () => refreshSubtitleMenu(player));
  on(video.textTracks, 'removetrack', () => refreshSubtitleMenu(player));
  on($('#subtitle-select'), 'change', event => {
    selectPlayerSubtitles(player, event.target.value);
    $('#subtitle-menu').hidden = true;
    $('[data-action="subtitle-menu"]').setAttribute('aria-expanded', 'false');
  });
  on($('#subtitle-file'), 'change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      await addLocalSubtitle(player, file);
      toast(`Субтитры «${file.name.replace(/[<>]/g, '').slice(0, 80)}» подключены.`);
      $('#subtitle-menu').hidden = true;
      $('[data-action="subtitle-menu"]').setAttribute('aria-expanded', 'false');
    } catch (error) { toast(error.message); }
  });
  on(video, 'ratechange', () => { $('#speed-select').value = String(video.playbackRate); });
  on(seek, 'input', () => {
    player.scrubbing = true;
    reveal();
    $('#current-time').value = playerTime(seek.value);
    $('#seek-preview').value = playerTime(seek.value);
    $('#seek-preview').hidden = false;
    paintRange(seek, Number(seek.value), Number(seek.max));
  });
  on(seek, 'change', () => {
    if (Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration, Number(seek.value));
    player.scrubbing = false;
    $('#seek-preview').hidden = true;
    syncTime();
    saveProgress(true);
    reveal();
  });
  on(seek, 'pointercancel', () => { player.scrubbing = false; $('#seek-preview').hidden = true; syncTime(); });
  on(volume, 'input', () => { video.volume = Number(volume.value); if (player.adMute) player.adMute.previous = video.volume === 0; else video.muted = video.volume === 0; });
  on($('#speed-select'), 'change', event => {
    video.playbackRate = Number(event.target.value);
    state.settings.speed = video.playbackRate;
    saveStorage(SETTINGS, state.settings);
    playerFeedback(`${video.playbackRate}×`);
  });
  on(document, 'fullscreenchange', syncFullscreen);
  on(document, 'webkitfullscreenchange', syncFullscreen);
  on(window, 'resize', syncLandscapeCanvas);
  if (screen.orientation) on(screen.orientation, 'change', syncLandscapeCanvas);
  on(frame, 'click', event => {
    const button = event.target.closest('[data-action]');
    if (!event.target.closest('#player-settings, [data-action="player-settings"]')) {
      $('#player-settings').hidden = true;
      $('[data-action="player-settings"]').setAttribute('aria-expanded', 'false');
    }
    if (!button || button.disabled) return;
    switch (button.dataset.action) {
      case 'player-play': togglePlayback(); break;
      case 'player-rewind': seekPlayer(-10); break;
      case 'player-forward': seekPlayer(10); break;
      case 'player-next': moveEpisode(1); break;
      case 'player-mute':
        togglePlayerMute(player);
        break;
      case 'player-fullscreen': togglePlayerFullscreen(); break;
      case 'player-settings': {
        const menu = $('#player-settings');
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) {
          $('#fullscreen-quality').innerHTML = $('#quality-select').innerHTML;
          $('#fullscreen-quality').value = $('#quality-select').value;
          $('#fullscreen-quality').disabled = $('#quality-select').disabled;
          $('#fullscreen-voice').innerHTML = $('#voice-select').innerHTML;
          $('#subtitle-menu').hidden = true;
          $('[data-action="subtitle-menu"]').setAttribute('aria-expanded', 'false');
        }
        break;
      }
      case 'subtitle-menu': {
        const menu = $('#subtitle-menu');
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
        break;
      }
      case 'subtitle-file': $('#subtitle-file').click(); break;
    }
    if (button.matches('button') && event.detail !== 0) button.blur();
    reveal();
  });
  on(video, 'webkitbeginfullscreen', () => frame.classList.remove('controls-hidden'));
  on(video, 'webkitendfullscreen', () => frame.classList.remove('controls-hidden'));
  $('#speed-select').value = String(video.playbackRate);
  syncTime();
  syncPlayback();
  syncVolume();
  player.cleanupUI = () => {
    clearMediaAnalysis(player);
    if (videoFrame !== undefined) video.cancelVideoFrameCallback?.(videoFrame);
    ++fullscreenSession;
    unlockOrientation();
    if (full()) {
      try {
        const exiting = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen?.();
        exiting?.catch?.(() => {});
      } catch {}
    }
    controller.abort(); clearTimeout(hideTimer); clearTimeout(player.feedbackTimer);
    for (const url of player.subtitleObjectURLs || []) URL.revokeObjectURL(url);
  };
  refreshSubtitleMenu(player);
}

Object.assign(window, { watchMarkup, VOICE_LABELS, voiceEpisodes, paintVoices, loadPlayerVoices, switchVoice, refreshSubtitleMenu, togglePlayback, seekPlayer, syncOpeningSkip, skipOpening, clearMediaAnalysis, loadMediaAnalysis, togglePlayerMute, togglePlayerFullscreen, bindCustomControls });
})();
