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
  const response = await fetch(`/account/${route}`, {
    method, credentials: 'same-origin', signal: AbortSignal.timeout(20_000),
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

