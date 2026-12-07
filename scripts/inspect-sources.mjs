import { writeFile, mkdir } from 'node:fs/promises';
await mkdir('verification/sources', { recursive: true });
const pages = [
  ['anilibria-catalog', 'https://www.aniliberty.top/anime/catalog'],
  ['anilibria-brides', 'https://www.aniliberty.top/anime/releases/gotoubun-no-hanayome'],
  ['anilibria-frieren', 'https://www.aniliberty.top/anime/releases/sousou-no-frieren'],
];
await Promise.all(pages.map(async ([name, url]) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    const html = await response.text();
    await writeFile(`verification/sources/${name}.html`, html);
    const links = [...html.matchAll(/href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].filter(match => /(?:nevest|hanayome|невест)/i.test(match[0])).map(match => ({ href: match[1], text: match[2].replace(/<[^>]+>/g, '').trim().slice(0, 150) }));
    console.log(JSON.stringify({ name, status: response.status, url: response.url, size: html.length, links, nuxtData: /id=["']__NUXT_DATA__["']/.test(html) }));
  } catch (error) { console.log(JSON.stringify({ name, error: error.message })); }
}));
