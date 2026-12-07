import { buildPages } from '../lib/pages.mjs';

console.log(JSON.stringify(await buildPages(), null, 2));
