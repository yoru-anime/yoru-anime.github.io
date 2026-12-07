'use strict';

Object.assign(ICONS, {
  pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>',
  volume: '<path d="m11 4-6 5H2v6h3l6 5V4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  muted: '<path d="m11 4-6 5H2v6h3l6 5V4Zm5 5 6 6m0-6-6 6"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  collapse: '<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5"/>',
  next: '<path d="m5 4 11 8-11 8V4ZM19 4v16"/>',
  rewind: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/><text x="12" y="16" text-anchor="middle" font-size="9" stroke="none" fill="currentColor">10</text>',
  forward: '<path d="M21 10a9 9 0 1 0-2 8M21 4v6h-6"/><text x="12" y="16" text-anchor="middle" font-size="9" stroke="none" fill="currentColor">10</text>',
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
        <video id="anime-video" playsinline preload="metadata" aria-label="Аниме в озвучке AniLibria"></video>
        <div class="player-topline"><span class="player-wordmark">yoru<span>.</span></span><span id="player-episode-label"></span></div>
        <button class="player-big-play" type="button" data-action="player-play" aria-label="Воспроизвести">${icon('play')}</button>
        <span class="player-feedback" id="player-feedback" role="status" aria-live="polite"></span>
        <div class="player-status" id="player-status" role="status">${playerLoading()}</div>
        <button class="skip-opening" type="button" data-action="skip-opening" hidden>Пропустить опенинг${icon('chevron-right')}</button>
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
            <button class="player-control" id="fullscreen-toggle" type="button" data-action="player-fullscreen" aria-label="Полный экран" title="Полный экран (F)">${icon('expand')}</button>
          </div>
        </div>
      </div>
      <div class="player-toolbar"><span class="player-dub"><span class="online-dot"></span>Озвучка AniLibria</span><span class="player-toolbar-note">Смотри в своём ритме</span><label class="quality-label">Качество<select class="quality-select" id="quality-select" aria-label="Качество видео"></select></label></div>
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
    <aside class="episode-playlist" aria-label="Список серий"><div class="playlist-head"><div><p class="eyebrow">ПРОДОЛЖАЕМ ИСТОРИЮ</p><h2>Серии</h2></div><span>${release.episodes.length}</span></div><div class="playlist-scroll">${release.episodes.map(episode => `<button class="playlist-episode" type="button" data-action="episode" data-episode="${episode.number}" aria-label="Серия ${episode.number}. ${escapeHTML(episode.name)}"${!episodeAvailable(episode) ? ' disabled' : ''}><span class="playlist-index">${String(episode.number).padStart(2, '0')}</span>${episode.preview ? `<img class="playlist-preview" src="${escapeHTML(episode.preview)}" alt="" loading="lazy">` : ''}<span class="playlist-copy"><strong>${escapeHTML(episode.name)}</strong><small>Серия ${episode.number} · ${Math.ceil(episode.duration / 60)} мин</small></span></button>`).join('')}</div></aside>
  </div>`;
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

async function togglePlayerFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if ($('.player-frame')?.requestFullscreen) await $('.player-frame').requestFullscreen();
    else if (state.player?.video.webkitEnterFullscreen) state.player.video.webkitEnterFullscreen();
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
  const reveal = () => {
    frame.classList.remove('controls-hidden');
    clearTimeout(hideTimer);
    if (!video.paused && !player.scrubbing) hideTimer = setTimeout(() => {
      if (!frame.contains(document.activeElement) && !player.scrubbing && $('#player-status').hidden) frame.classList.add('controls-hidden');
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
  for (const event of ['play', 'pause', 'ended']) on(video, event, syncPlayback);
  for (const event of ['timeupdate', 'durationchange', 'loadedmetadata', 'progress', 'emptied']) on(video, event, syncTime);
  on(video, 'volumechange', syncVolume);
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
  on(volume, 'input', () => { video.volume = Number(volume.value); video.muted = video.volume === 0; });
  on($('#speed-select'), 'change', event => {
    video.playbackRate = Number(event.target.value);
    state.settings.speed = video.playbackRate;
    saveStorage(SETTINGS, state.settings);
    playerFeedback(`${video.playbackRate}×`);
  });
  on(document, 'fullscreenchange', () => {
    const full = document.fullscreenElement === frame;
    $('#fullscreen-toggle').innerHTML = icon(full ? 'collapse' : 'expand');
    $('#fullscreen-toggle').setAttribute('aria-label', full ? 'Выйти из полного экрана' : 'Полный экран');
    reveal();
  });
  on(frame, 'click', event => {
    const button = event.target.closest('[data-action]');
    if (!button || button.disabled) return;
    switch (button.dataset.action) {
      case 'player-play': togglePlayback(); break;
      case 'player-rewind': seekPlayer(-10); break;
      case 'player-forward': seekPlayer(10); break;
      case 'player-next': moveEpisode(1); break;
      case 'player-mute':
        if (video.muted || video.volume === 0) { if (video.volume === 0) video.volume = 0.8; video.muted = false; }
        else video.muted = true;
        break;
      case 'player-fullscreen': togglePlayerFullscreen(); break;
    }
    reveal();
  });
  $('#speed-select').value = String(video.playbackRate);
  syncTime();
  syncPlayback();
  syncVolume();
  player.cleanupUI = () => { controller.abort(); clearTimeout(hideTimer); clearTimeout(player.feedbackTimer); };
}
