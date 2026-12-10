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
