# Источники и сторонние компоненты

- **Каталог, описания, постеры, превью серий, таймкоды и русская озвучка:** AniLibria / AniLiberty, <https://www.aniliberty.top/>. Используются публичные страницы `/anime/catalog` и `/anime/releases/...`. Видео поступает с CDN `*.libria.fun`; оно не включено в исходники проекта и не скачивается целиком.
- **Дополнительная озвучка Dream Cast:** <https://dreamerscast.com/>, публичные страницы релизов и предоставленные ими HLS-потоки `play.dreamerscast.com`.
- **Дополнительная озвучка AniDUB:** <https://www.anidub.com/>, публичные страницы релизов и данные их видеоплеера; подписанные HLS-потоки и ключи запрашиваются при просмотре.
- **Дополнительная озвучка Студийной Банды:** публичные страницы <https://www.studiobandme.ru/> используются для сопоставления идентификатора аниме, <https://kodikplayer.com/> — только для дорожек с явной подписью Studio Band. Название сайта само по себе не считается подтверждением озвучки. Видео поступает с CDN `*.solodcdn.com` и не включается в репозиторий.
- **Изображение Фрирен на главной:** <https://wall.alphacoders.com/big.php?i=1344011>, исходный файл <https://images2.alphacoders.com/134/1344011.png>. Локальный оригинал `public/assets/frieren-hero.png`, версия WebP — `public/assets/frieren-hero.webp`. Персонаж и иллюстрация принадлежат соответствующим авторам и правообладателям.
- **Мобильная версия иллюстрации:** `public/assets/frieren-mobile.webp` получена уменьшением того же оригинала; самостоятельная новая иллюстрация не создавалась.
- **Шрифт Onest:** Google Fonts, <https://github.com/google/fonts/tree/main/ofl/onest>, SIL Open Font License 1.1. Локальные подмножества WOFF2 для кириллицы и латиницы получены через `fonts.gstatic.com` (Onest v11); лицензия — `public/assets/onest-OFL.txt`.
- **Шрифт Manrope:** Google Fonts, <https://github.com/google/fonts/tree/main/ofl/manrope>, SIL Open Font License 1.1. Текст лицензии: `public/assets/manrope-OFL.txt`.
- **hls.js 1.7.4:** <https://github.com/video-dev/hls.js>, Apache-2.0. Подключается локально из `node_modules/hls.js/dist/hls.min.js`; лицензия поставляется в npm-пакете и копируется в сборку Pages как `vendor/hls.js-LICENSE.txt`.
- **devalue 6.0.4:** <https://github.com/sveltejs/devalue>, MIT. Используется на сервере для безопасного декодирования данных Nuxt.
- **Playwright 1.65.2:** <https://github.com/microsoft/playwright>, Apache-2.0. Используется только при проверке интерфейса.
- **selfsigned 5.5.0:** <https://github.com/jfromaniello/selfsigned>, MIT. Создание собственного HTTPS-сертификата для домашнего сервера.

Название YORU, оформление интерфейса, логотип и SVG-иконки подготовлены для этого проекта. При публикации проекта изображения и материалы команды озвучки сохраняют права своих авторов.
