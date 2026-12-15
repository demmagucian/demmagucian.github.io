// Verse -> site sync. Runs on GitHub (Actions), nothing to install.
//  1. saves the list of your Verse artworks to verse-catalog.json (the admin page shows it)
//  2. for the artworks picked in the admin, downloads the image into roomart/roomart1.jpg, 2, 3
import fs from 'node:fs';

const API = process.env.VERSE_API || 'https://api.verse.works/query';
const ARTIST = process.env.VERSE_ARTIST || 'demmagucian';   // your Verse profile name: verse.works/demmagucian
const THUMB = 'w480', ART = 'w1400', FMT = 'jpeg';           // picture sizes: thumbnail in the admin / image on the 3D screen

const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

async function gql(query, variables = {}) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    if (r.status === 429 || r.status >= 500) { await sleep(Math.max(+r.headers.get('retry-after') || 0, 1) * 1000 * (i + 1)); continue; }
    const j = await r.json();
    if (j.errors) throw new Error('Verse API: ' + JSON.stringify(j.errors).slice(0, 600));
    await sleep(250);   // Verse allows 5 requests per second
    return j.data;
  }
  throw new Error('Verse API did not answer');
}
async function all(run) {   // follows the pages (100 at a time)
  const out = []; let after = null;
  for (let p = 0; p < 40; p++) { const { nodes, pageInfo } = await run(after); out.push(...nodes); if (!pageInfo.hasNextPage) break; after = pageInfo.endCursor; }
  return out;
}

const ARTWORKS = `query($f: ArtworksPageFilter, $after: Cursor) {
  artworksPage(request: { filter: $f, first: 100, after: $after }) {
    nodes { id title year artist { slug } collection { name }
      cover { __typename
        ... on ImageAsset { baseUrlTemplate width height }
        ... on VideoAsset { previewImageUrlTemplate }
        ... on IFrameAsset { previewImageUrlTemplate }
        ... on SVGAsset { previewImageUrlTemplate } } }
    pageInfo { endCursor hasNextPage } } }`;

// 1. your artworks
const person = (await gql(`query($s: [String!]) { personsPage(request: { filter: { slugs: $s }, first: 1 }) { nodes { id name slug } } }`, { s: [ARTIST] })).personsPage.nodes[0];
if (!person) throw new Error(`No Verse profile with the name "${ARTIST}"`);

const cols = await all(async after => (await gql(`query($a: [PersonID!], $after: Cursor) { explore(filter: { artistIds: $a }, first: 100, after: $after) { nodes { id } pageInfo { endCursor hasNextPage } } }`, { a: [person.id], after })).explore);
let works = [];
for (let i = 0; i < cols.length; i += 50) {
  const ids = cols.slice(i, i + 50).map(c => c.id);
  works.push(...await all(async after => (await gql(ARTWORKS, { f: { collectionIds: ids }, after })).artworksPage));
}
if (!works.length) works = await all(async after => (await gql(ARTWORKS, { f: { search: ARTIST }, after })).artworksPage);   // fallback: search by name

const resolve = (t, size) => t.replace('{{SIZE}}', size).replace('{{FORMAT}}', FMT);
const seen = new Set(), items = [];
for (const a of works) {
  if (seen.has(a.id) || (a.artist && a.artist.slug !== ARTIST) || !a.cover) continue;
  const t = a.cover.__typename === 'ImageAsset' ? a.cover.baseUrlTemplate : a.cover.previewImageUrlTemplate;
  if (!t) continue;
  seen.add(a.id);
  items.push({ id: a.id, title: a.title || 'Untitled', year: a.year || '', collection: (a.collection && a.collection.name) || '', thumb: resolve(t, THUMB), art: resolve(t, ART), w: a.cover.width || 0, h: a.cover.height || 0 });
}
if (!items.length) throw new Error(`Found no artworks for "${ARTIST}"`);

const old = readJson('verse-catalog.json');
if (!old || JSON.stringify(old.items) !== JSON.stringify(items)) fs.writeFileSync('verse-catalog.json', JSON.stringify({ artist: ARTIST, updated: new Date().toISOString(), items }));
console.log(`${items.length} artworks`);

// 2. the images picked in the admin
const settings = readJson('room-settings.json'), state = readJson('verse-state.json') || {};
let changed = false;
if (settings && Array.isArray(settings.verse)) {
  for (let i = 0; i < 3; i++) {
    const id = settings.verse[i]; if (!id) continue;
    const it = items.find(x => x.id === id);
    if (!it) { console.warn(`Screen ${i + 1}: artwork ${id} is not in your list any more`); continue; }
    const file = `roomart/roomart${i + 1}.jpg`, key = id + '|' + ART;
    if (state[i + 1] === key && fs.existsSync(file)) continue;
    const r = await fetch(it.art);
    if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) throw new Error(`Could not download the image for screen ${i + 1} (${r.status})`);
    fs.mkdirSync('roomart', { recursive: true });
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    state[i + 1] = key; changed = true; console.log(`Screen ${i + 1}: ${it.title}`);
  }
}
if (changed) {   // a new version number makes visitors' browsers fetch the new pictures
  settings.artV = Date.now();
  fs.writeFileSync('room-settings.json', JSON.stringify(settings));
  fs.writeFileSync('verse-state.json', JSON.stringify(state));
}
