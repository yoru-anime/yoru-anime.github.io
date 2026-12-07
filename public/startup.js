'use strict';

// This guard also works if the main application fails to download or execute.
(() => {
  function showFailure() {
    const loading = document.getElementById('startup-loading');
    if (!loading) return;
    loading.className = 'startup-notice failed';
    loading.replaceChildren();
    const text = document.createElement('p');
    text.textContent = 'Не удалось подключить поиск и плеер. Проверь интернет и открой сайт ещё раз.';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button primary';
    retry.textContent = 'Открыть заново';
    retry.addEventListener('click', () => location.reload());
    loading.append(text, retry);
  }
  setTimeout(showFailure, 15_000);
  document.addEventListener('error', event => {
    if (event.target instanceof HTMLScriptElement && new URL(event.target.src).pathname === '/application.js') showFailure();
  }, true);
})();
