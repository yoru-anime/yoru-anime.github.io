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
