const KEY = '0b04475e20dc2f8dec2a38959950ab31';
const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const APP_VERSION = '2.0.0';
const TODAY = new Date(); TODAY.setHours(0,0,0,0);

/* ── HELPERS ── */
function loadJSON(key, fallback = {}){
  try{ return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch(e){ console.error('localStorage corrupto:', key, e); return fallback; }
}
function saveJSON(key, val){
  try{ localStorage.setItem(key, JSON.stringify(val)); }
  catch(e){ console.error('No se pudo guardar:', key, e); }
}
async function tmdb(path, extra = ''){
  const r = await fetch(`${API}${path}?api_key=${KEY}&language=es-ES${extra}`);
  if(!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const mapCast = (cast = []) => cast.map(c => ({ id: c.id, name: c.name, character: c.character || c.known_for_department || '', photo: c.profile_path || null }));
const mapEpisodes = (eps = []) => eps.map(({episode_number, name, air_date}) => ({episode_number, name, air_date}));
const escHTML = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// Estado global
let mediaType = 'series';   // series | movies
let statusView = 'watching'; // watching | watched
let stype = 'series';
let stimer = null;
let lib = loadJSON('watchy_lib');
let seaCache = loadJSON('watchy_sea');
let castCache = loadJSON('watchy_cast');
let detailId = null, dSeason = 1;

function saveCast(){ saveJSON('watchy_cast', castCache); }

function save(){ saveJSON('watchy_lib', lib); }
function saveSea(){ saveJSON('watchy_sea', seaCache); }

/* ── DATE HELPERS ── */
function airStatus(ds){
  if(!ds) return 'unknown';
  const d = new Date(ds); d.setHours(0,0,0,0);
  return d > TODAY ? 'future' : 'past';
}
function fmtDate(ds){
  if(!ds) return '';
  return new Date(ds).toLocaleDateString('es-ES',{day:'numeric',month:'short',year:'numeric'});
}
function relDate(ds){
  if(!ds) return '';
  const d = new Date(ds); d.setHours(0,0,0,0);
  const diff = Math.round((d - TODAY) / 86400000);
  if(diff === 0) return 'Hoy';
  if(diff === 1) return 'Mañana';
  if(diff > 0 && diff < 8) return `En ${diff} días`;
  if(diff < 0 && diff > -8) return `Hace ${-diff} días`;
  return fmtDate(ds);
}

/* ── COUNTS ── */
function countSeen(item){
  if(!item.seasons) return 0;
  let c = 0;
  Object.values(item.seasons).forEach(s => Object.values(s).forEach(v => { if(v) c++; }));
  return c;
}

function autoComplete(item){
  if(!item.totalEps || item.totalEps === 0) return;
  const seen = countSeen(item);
  if(item.totalEps > 0 && seen >= item.totalEps && !hasFutureEps(item)) item.status = 'watched';
  else if(seen > 0 && item.status === 'watched') item.status = 'watching';
}

/* ── Episodios futuros / completar serie ── */
function hasFutureEps(item){
  const sd = seaCache[item.tmdbId];
  if(!sd) return false;
  return Object.values(sd).some(eps => eps.some(e => airStatus(e.air_date) === 'future'));
}
function markAiredSeen(item){
  const sd = seaCache[item.tmdbId];
  if(!sd) return;
  item.seasons ??= {};
  Object.entries(sd).forEach(([s, eps]) => {
    item.seasons[s] ??= {};
    eps.forEach(e => { if(airStatus(e.air_date) !== 'future') item.seasons[s][e.episode_number] = true; });
  });
  item.watchedEps = countSeen(item);
}
async function setStatus(item, status){
  if(item.type === 'series' && status === 'watched'){
    if(!seaCache[item.tmdbId]) await fetchAllSeasons(item.tmdbId, item.id);
    markAiredSeen(item);
    if(hasFutureEps(item)){
      item.status = 'watching';
      showToast('📺 Quedan episodios por salir: sigue en Viendo');
      return;
    }
  }
  item.status = status;
}

/* Temporada que se está viendo: la primera con episodios emitidos sin ver; si está al día, la última emitida */
function currentSeasonFor(item, sd){
  const nums = Object.keys(sd).map(Number).sort((a,b) => a-b);
  const seen = item.seasons || {};
  let lastAired = null;
  for(const n of nums){
    const aired = (sd[n] || []).filter(e => airStatus(e.air_date) !== 'future');
    if(!aired.length) continue;
    lastAired = n;
    if(aired.some(e => !seen[n]?.[e.episode_number])) return n;
  }
  return lastAired ?? nums[0];
}

/* ── RENDER ── */
function getNextAirDate(item){
  return getNextEp(item)?.ep.air_date || null;
}

function getItems(){
  const list = Object.values(lib).filter(i => i.type === mediaType && i.status === statusView);
  return list.sort((a,b) => {
    if(mediaType === 'series'){
      const da = getNextAirDate(a);
      const db = getNextAirDate(b);
      if(!da && !db) return 0;
      if(!da) return 1;
      if(!db) return -1;
      return new Date(da) - new Date(db);
    } else {
      // Películas: por fecha de estreno, más antigua primero
      const da = a.releaseDate || a.year || '';
      const db = b.releaseDate || b.year || '';
      if(!da && !db) return 0;
      if(!da) return 1;
      if(!db) return -1;
      return new Date(da) - new Date(db);
    }
  });
}

function render(){
  const list = getItems();
  const el = document.getElementById('content');
  if(!list.length){
    const labels = {
      watching: mediaType === 'series' ? 'No hay series que estés viendo' : 'No hay películas pendientes',
      watched:  mediaType === 'series' ? 'No hay series terminadas' : 'No hay películas vistas'
    };
    el.innerHTML = `<div class="empty">
      <div class="empty-icon">${mediaType==='series'?'📺':'🎬'}</div>
      <h3>${labels[statusView]}</h3>
      <p>Pulsa + para añadir títulos a tu lista.</p>
    </div>`;
    return;
  }
  el.innerHTML = `<div class="card-list">${list.map(i => mediaType === 'series' ? seriesCardHTML(i) : movieCardHTML(i)).join('')}</div>`;
}

/* ── EVENTOS (delegación): un solo oyente para casi todos los botones ── */
const ACTIONS = {
  detail: d => openDetail(d.id),
  toggle: d => toggleWatched(d.id),
  delete: d => delItem(d.id),
  ep: d => quickEp(d.id, +d.season, +d.ep),
  search: () => openSearch(),
  backup: () => openBackup(),
  type: d => switchType(d.value),
  status: d => switchStatus(d.value),
  stype: d => setSType(d.value),
  'close-search': () => closeSearch(),
  'close-backup': () => closeBackup(),
  'close-detail': () => tryCloseDetail(),
  'close-actor': () => closeActor(),
  export: () => exportJSON(),
  import: () => document.getElementById('import-input').click(),
  'd-status': d => dSetStatus(d.value),
  'd-refresh': () => refreshSerie(),
  'd-remove': () => dRemove(),
  'd-season': d => dSwitchSeason(+d.value),
  'd-ep': d => dToggleEp(+d.season, +d.ep),
  'd-markall': d => dMarkAll(+d.season, d.value === 'true'),
  'open-person': d => {
    const p = searchResults[d.id];
    if(p) openActor(p.id, p.name, p.profile_path || '', '');
  },
  'open-lib': d => { closeSearch(); openDetail(d.id); },
  'add-result': d => {
    const it = searchResults[d.id];
    if(!it) return;
    const date = it.release_date || it.first_air_date || '';
    addItem(it.id, it.title || it.name || '?', it.poster_path || '', date.substring(0,4),
            it.vote_average || 0, it.backdrop_path || '', it.overview || '', date);
  },
  actor: d => {
    const c = castCache[lib[detailId]?.tmdbId]?.find(x => String(x.id) === d.id);
    if(c) openActor(c.id, c.name, c.photo || '', c.biography || '');
  },
  'actor-tab': d => {
    const a = currentActor;
    if(a) switchActorTab(a.personId, a.name, a.photo, a.bio, d.value);
  },
  'add-film': d => {
    const list = actorCache[currentActor?.personId]?.[d.type === 'series' ? 'series' : 'movies'];
    const it = list?.find(x => String(x.id) === d.id);
    if(it) addFromActor(d.type, it.id, it.title, it.poster || '', it.year, it.vote,
                        it.backdrop || '', it.overview || '', it.releaseDate || '');
  }
};
document.addEventListener('click', e => {
  const ov = e.target.dataset?.overlay;
  if(ov){ ovClick(e, ov); return; }
  const el = e.target.closest('[data-action]');
  if(el) ACTIONS[el.dataset.action]?.(el.dataset);
});

/* ── SERIES CARD ── */
function seriesCardHTML(item){
  const poster = item.poster
    ? `<img src="${IMG}w92${item.poster}" alt="" loading="lazy">`
    : `<div class="sc-poster-ph">📺</div>`;

  const nextEp = getNextEp(item);
  const isComplete = item.status === 'watched';

  let epCode, epName, dateLabel, dateCls;
  if(isComplete){
    epCode = 'Completa'; epName = '✓ Serie terminada'; dateLabel = ''; dateCls = '';
  } else if(nextEp){
    epCode = `S${String(nextEp.season).padStart(2,'0')} | E${String(nextEp.ep.episode_number).padStart(2,'0')}`;
    epName = nextEp.ep.name || '';
    const as = airStatus(nextEp.ep.air_date);
    dateLabel = nextEp.ep.air_date ? relDate(nextEp.ep.air_date) : '';
    dateCls = as === 'future' ? 'future' : 'past';
  } else {
    epCode = '—'; epName = 'Sin datos de episodios'; dateLabel = ''; dateCls = '';
  }

  const seenCount = countSeen(item);
  const total = item.totalEps || 0;
  const pct = total > 0 ? Math.round(seenCount / total * 100) : 0;
  const progHTML = total > 0
    ? `<div class="sc-progress"><div class="prog-bar"><div class="prog-fill" style="width:${pct}%"></div></div><div class="prog-text">${seenCount}/${total}</div></div>`
    : '';

  const pillsHTML = buildEpPills(item);

  return `<div class="series-card">
    <div class="sc-top">
      <div class="sc-poster" data-action="detail" data-id="${item.id}">${poster}</div>
      <div class="sc-mid" data-action="detail" data-id="${item.id}">
        <div class="sc-show">${escHTML(item.title)}</div>
        <div class="sc-epcode">${epCode}</div>
        <div class="sc-epname">${escHTML(epName)}</div>
        ${dateLabel ? `<div class="sc-date ${dateCls}">${dateCls==='future'?'🔮 ':''}${dateLabel}</div>` : ''}
      </div>
      <div class="sc-right">
        <button class="check-btn ${isComplete?'checked':''}" data-action="toggle" data-id="${item.id}" title="${isComplete?'Marcar como viendo':'Marcar como vista'}">✓</button>
        <button class="del-btn" data-action="delete" data-id="${item.id}">🗑</button>
      </div>
    </div>
    ${(progHTML || pillsHTML) ? `<div class="sc-bottom">${progHTML}${pillsHTML}</div>` : ''}
  </div>`;
}

function getNextEp(item){
  if(!seaCache[item.tmdbId]) return null;
  const seasons = Object.keys(seaCache[item.tmdbId]).map(Number).sort((a,b)=>a-b);
  for(const s of seasons){
    for(const ep of (seaCache[item.tmdbId][s]||[])){
      if(!item.seasons?.[s]?.[ep.episode_number]) return {season:s, ep};
    }
  }
  return null;
}

function buildEpPills(item){
  if(!seaCache[item.tmdbId]) return '';
  const seasons = Object.keys(seaCache[item.tmdbId]).map(Number).sort((a,b)=>a-b);
  let pills = [], found = false;
  for(const s of seasons){
    for(const ep of (seaCache[item.tmdbId][s]||[])){
      const seen = item.seasons?.[s]?.[ep.episode_number];
      if(!found && !seen) found = true;
      if(found){
        const as = airStatus(ep.air_date);
        const cls = as === 'future' ? 'ep-future' : 'ep-unseen';
        const airLabel = ep.air_date ? relDate(ep.air_date) : '';
        // Para futuros mostrar fecha, para pasados nada
        const showDate = as === 'future' && airLabel;
        pills.push(`<div class="ep-pill ${cls}" data-action="ep" data-id="${item.id}" data-season="${s}" data-ep="${ep.episode_number}" title="T${s}·E${ep.episode_number}: ${ep.name||''}">
          <span class="ep-pill-num">E${ep.episode_number}</span>
          ${showDate ? `<span class="ep-pill-air">${airLabel}</span>` : ''}
        </div>`);
        if(pills.length >= 8) break;
      }
    }
    if(pills.length >= 8) break;
  }
  return pills.length ? `<div class="sc-eps-row">${pills.join('')}</div>` : '';
}

function quickEp(id, season, epNum){
  const item = lib[id];
  if(!item) return;
  if(!item.seasons) item.seasons = {};
  if(!item.seasons[season]) item.seasons[season] = {};
  item.seasons[season][epNum] = !item.seasons[season][epNum];
  item.currentSeason = season; item.currentEpisode = epNum;
  item.watchedEps = countSeen(item);
  if(item.status === 'watched') item.status = 'watching';
  autoComplete(item);
  save(); render();
}

/* ── MOVIE CARD ── */
function movieCardHTML(item){
  const poster = item.poster
    ? `<img src="${IMG}w92${item.poster}" alt="" loading="lazy">`
    : `<div class="mc-poster-ph">🎬</div>`;
  const isWatched = item.status === 'watched';
  const vote = item.vote ? `★ ${item.vote.toFixed(1)}` : '';
  const releaseDate = item.releaseDate ? fmtDate(item.releaseDate) : (item.year || '');

  return `<div class="movie-card">
    <div class="mc-poster" data-action="detail" data-id="${item.id}">${poster}</div>
    <div class="mc-info" data-action="detail" data-id="${item.id}">
      <div class="mc-title">${escHTML(item.title)}</div>
      <div class="mc-meta">${vote}</div>
      ${releaseDate ? `<div class="mc-release">📅 ${releaseDate}</div>` : ''}
    </div>
    <div class="mc-right">
      <button class="check-btn ${isWatched?'checked':''}" data-action="toggle" data-id="${item.id}" title="${isWatched?'Marcar como pendiente':'Marcar como vista'}">✓</button>
      <button class="del-btn" data-action="delete" data-id="${item.id}">🗑</button>
    </div>
  </div>`;
}

async function toggleWatched(id){
  const item = lib[id];
  if(!item) return;
  await setStatus(item, item.status === 'watched' ? 'watching' : 'watched');
  save(); render();
}

function delItem(id){
  if(!confirm('¿Eliminar de tu lista?')) return;
  delete lib[id]; save(); render();
}

/* ── TABS ── */
function switchType(t){
  mediaType = t;
  document.getElementById('tab-series').classList.toggle('active', t==='series');
  document.getElementById('tab-movies').classList.toggle('active', t==='movies');
  stype = t;
  render();
}

function switchStatus(s){
  statusView = s;
  const tw = document.getElementById('stab-watching');
  const td = document.getElementById('stab-watched');
  tw.className = 'stab-main' + (s==='watching' ? ' active-watching' : '');
  td.className = 'stab-main' + (s==='watched'  ? ' active-watched'  : '');
  render();
}

/* ── SEARCH ── */
function openSearch(){
  stype = mediaType;
  document.getElementById('stype-series').classList.toggle('active', stype==='series');
  document.getElementById('stype-movies').classList.toggle('active', stype==='movies');
  document.getElementById('ov-search').style.display = 'flex';
  setTimeout(() => document.getElementById('sinput').focus(), 120);
}
function closeSearch(){
  document.getElementById('ov-search').style.display = 'none';
  document.getElementById('sinput').value = '';
  document.getElementById('rlist').innerHTML = '<div style="text-align:center;padding:32px;color:var(--text3);font-size:13px;">Escribe para buscar</div>';
}
function setSType(t){
  stype = t;
  document.getElementById('stype-series').classList.toggle('active', t==='series');
  document.getElementById('stype-movies').classList.toggle('active', t==='movies');
  document.getElementById('stype-person').classList.toggle('active', t==='person');
  document.getElementById('sinput').placeholder = t === 'person' ? 'Busca un actor o actriz…' : 'Busca por nombre…';
  const q = document.getElementById('sinput').value.trim();
  if(q.length > 1) doSearch(q);
}
function onSInput(){
  clearTimeout(stimer);
  const q = document.getElementById('sinput').value.trim();
  if(q.length < 2){ document.getElementById('rlist').innerHTML='<div style="text-align:center;padding:32px;color:var(--text3);font-size:13px;">Escribe para buscar</div>'; return; }
  stimer = setTimeout(() => doSearch(q), 380);
}
const searchResults = {}; // resultados de la última búsqueda, por clave
async function doSearch(q){
  const el = document.getElementById('rlist');
  el.innerHTML = '<div class="loading"><div class="spinner"></div><br>Buscando…</div>';
  const ep = stype === 'series' ? 'tv' : stype === 'person' ? 'person' : 'movie';
  try{
    const d = await tmdb(`/search/${ep}`, `&query=${encodeURIComponent(q)}`);
    if(!d.results?.length){ el.innerHTML=`<div class="nores">Sin resultados para "${escHTML(q)}"</div>`; return; }
    const shown = d.results.slice(0,12);
    shown.forEach(it => { searchResults[`${stype}-${it.id}`] = it; });
    el.innerHTML = shown.map(stype === 'person' ? personHTML : resHTML).join('');
  }catch(e){ console.error('doSearch:', e); el.innerHTML='<div class="nores">Error de conexión</div>'; }
}
function personHTML(p){
  const photo = p.profile_path
    ? `<img class="rposter" src="${IMG}w92${p.profile_path}" alt="" loading="lazy">`
    : `<div class="rph">👤</div>`;
  const known = (p.known_for || []).map(k => k.title || k.name).filter(Boolean).slice(0, 3).join(', ');
  return `<div class="ritem">
    ${photo}
    <div class="rinfo">
      <div class="rtitle">${escHTML(p.name)}</div>
      <div class="rmeta">${escHTML(known || 'Actor / actriz')}</div>
    </div>
    <button class="radd" data-action="open-person" data-id="person-${p.id}">🎭 Filmografía</button>
  </div>`;
}
function resHTML(item){
  const title = item.title || item.name || '?';
  const year = (item.release_date || item.first_air_date || '').substring(0,4);
  const poster = item.poster_path
    ? `<img class="rposter" src="${IMG}w92${item.poster_path}" alt="" loading="lazy">`
    : `<div class="rph">🎞️</div>`;
  const k = `${stype}-${item.id}`;
  const inLib = !!lib[k];
  return `<div class="ritem">
    ${poster}
    <div class="rinfo">
      <div class="rtitle">${escHTML(title)}</div>
      <div class="rmeta">${year}${item.vote_average?` · ★${item.vote_average.toFixed(1)}`:''}</div>
    </div>
    <button class="radd ${inLib?'done':''}" id="radd-${k}"
      data-action="${inLib ? 'open-lib' : 'add-result'}" data-id="${k}">
      ${inLib ? '👁 Ver detalle' : '+ Añadir'}
    </button>
  </div>`;
}

async function addItem(id, title, poster, year, vote, backdrop, overview, releaseDate){
  const k = `${stype}-${id}`;
  if(!lib[k]){
    lib[k] = { id:k, tmdbId:id, type:stype, title, poster, year, vote, backdrop, overview,
               releaseDate, status:'watching', added:Date.now(),
               seasons:{}, watchedEps:0, totalEps:0 };
    save();
    if(stype === 'series') fetchAllSeasons(id, k);
    fetchCast(id, stype);
  }
  const btn = document.getElementById('radd-'+k);
  if(btn){ btn.textContent='Añadido'; btn.classList.add('done'); }
  closeSearch();
  openDetail(k);
}

/* ── SEASON FETCH ── */
async function fetchAllSeasons(tmdbId, libKey){
  const item = lib[libKey];
  if(!item) return;
  try{
    const d = await tmdb(`/tv/${tmdbId}`);
    item.numSeasons = d.number_of_seasons || 1;
    item.totalEps   = d.number_of_episodes || 0;
    save();
    seaCache[tmdbId] ??= {};
    const missing = Array.from({length: item.numSeasons}, (_, i) => i + 1)
      .filter(s => !seaCache[tmdbId][s]);
    await Promise.all(missing.map(async s => {
      try{
        const sd = await tmdb(`/tv/${tmdbId}/season/${s}`);
        seaCache[tmdbId][s] = mapEpisodes(sd.episodes);
      }catch(e){ console.error(`Temporada ${s} (${tmdbId}):`, e); }
    }));
    saveSea();
    render();
  }catch(e){ console.error('fetchAllSeasons:', e); }
}

/* ── CAST ── */
async function fetchCast(tmdbId, type){
  if(castCache[tmdbId]) return;
  const ep = type === 'series' ? 'tv' : 'movie';
  try{
    const d = await tmdb(`/${ep}/${tmdbId}/credits`);
    castCache[tmdbId] = (d.cast || []).map(c => ({
      id: c.id, name: c.name, character: c.character, photo: c.profile_path || null
    }));
    saveCast();
  }catch(e){ console.error('fetchCast:', e); }
}

/* ── DETAIL ── */
async function openDetail(id){
  detailId = id;
  const item = lib[id];
  if(!item) return;
  detailSnap = userState(item);
  dSeason = item.currentSeason || 1;
  dSeasonAuto = true;
  buildDetailUI();
  document.getElementById('ov-detail').style.display = 'flex';
  centerSeasonTab();
  // Cargar datos en paralelo
  const loads = [];
  if(item.type === 'series' && !seaCache[item.tmdbId])
    loads.push(fetchAllSeasons(item.tmdbId, id));
  if(!castCache[item.tmdbId])
    loads.push(fetchCast(item.tmdbId, item.type));
  if(loads.length){
    await Promise.all(loads);
    buildDetailUI();
  }
}

function buildDetailUI(){
  const item = lib[detailId];
  if(!item) return;
  const back = item.backdrop
    ? `<img class="dback" src="${IMG}w780${item.backdrop}" alt="">`
    : `<div class="dback-ph"></div>`;
  const p = item.poster
    ? `<img class="dposter" src="${IMG}w185${item.poster}" alt="">`
    : `<div class="dph">🎞️</div>`;
  const vote = item.vote ? `★${item.vote.toFixed(1)}` : '';
  const releaseLabel = item.releaseDate ? ` · 📅 ${fmtDate(item.releaseDate)}` : (item.year ? ` · ${item.year}` : '');
  const meta = [item.type==='series'?'Serie':'Película', vote].filter(Boolean).join(' · ') + releaseLabel;

  // 2 status buttons
  const opts = item.type === 'series'
    ? [{k:'watching',e:'▶️',l:'Viendo'},{k:'watched',e:'✅',l:'Completa'}]
    : [{k:'watching',e:'⏳',l:'Pendiente'},{k:'watched',e:'✅',l:'Vista'}];
  const stBtn = o => `
    <div class="d-st-btn ${item.status===o.k?'sel-'+o.k:''}" data-action="d-status" data-value="${o.k}">
      <span>${o.e}</span><span>${o.l}</span>
    </div>`;
  const stRow = stBtn(opts[0])
    + (item.type === 'series' ? `<div class="d-st-btn act-upd" data-action="d-refresh"><span>🔄</span><span>Actualizar</span></div>` : '')
    + stBtn(opts[1])
    + `<div class="d-st-btn act-del" data-action="d-remove"><span>🗑️</span><span>Eliminar</span></div>`;

  const epSection = item.type === 'series' ? buildEpSection(item) : '';
  const castSection = buildCastSection(item.tmdbId);

  document.getElementById('dsheet-content').innerHTML = `
    <div style="position:relative;flex-shrink:0">
      ${back}
      <button class="dclose" data-action="close-detail">✕</button>
    </div>
    <div class="dbody">
      <div class="dtop">
        ${p}
        <div class="dhead">
          <div class="dtitle">${escHTML(item.title)}</div>
          <div class="dmeta">${meta}</div>
        </div>
      </div>
      <div class="dsec">Estado</div>
      <div class="d-status-row" id="d-strow">${stRow}</div>
      ${castSection}
      ${epSection}
    </div>`;
  centerSeasonTab();
}
function centerSeasonTab(){
  const tab = document.querySelector('.sea-tab.active'), bar = tab?.parentElement;
  if(bar) bar.scrollLeft += tab.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - tab.offsetWidth) / 2;
}

function buildCastSection(tmdbId){
  const cast = castCache[tmdbId];
  if(!cast) return `<div class="dsec">Reparto</div><div class="ep-loading"><div class="spinner"></div></div>`;
  if(!cast.length) return '';
  const cards = cast.map(c => {
    const photo = c.photo
      ? `<img class="cast-photo" src="${IMG}w185${c.photo}" alt="" loading="lazy">`
      : `<div class="cast-photo-ph">👤</div>`;
    return `<div class="cast-card" data-action="actor" data-id="${c.id}">
      ${photo}
      <div class="cast-name">${escHTML(c.name)}</div>
      ${c.character ? `<div class="cast-char">${escHTML(c.character)}</div>` : ''}
    </div>`;
  }).join('');
  return `<div class="dsec">Reparto</div><div class="cast-row">${cards}</div>`;
}

function buildEpSection(item){
  const sd = seaCache[item.tmdbId];
  if(!sd) return `<div class="dsec">Episodios</div><div class="ep-loading"><div class="spinner"></div></div>`;
  const seasons = Object.keys(sd).map(Number).sort((a,b)=>a-b);
  if(!seasons.length) return '';
  if(dSeasonAuto){ dSeason = currentSeasonFor(item, sd); dSeasonAuto = false; }
  if(!seasons.includes(dSeason)) dSeason = seasons[0];

  const tabs = seasons.map(s =>
    `<div class="sea-tab ${s===dSeason?'active':''}" data-action="d-season" data-value="${s}">T${s}</div>`
  ).join('');

  const eps = sd[dSeason] || [];
  const seenMap = item.seasons?.[dSeason] || {};
  const seenCount = Object.values(seenMap).filter(Boolean).length;
  const aired = eps.filter(e => airStatus(e.air_date) !== 'future');
  const allSeen = aired.length > 0 && aired.every(e => seenMap[e.episode_number]);

  const rows = eps.map(ep => {
    const seen = !!seenMap[ep.episode_number];
    const as = airStatus(ep.air_date);
    const fut = as === 'future';
    const dateStr = ep.air_date ? (fut ? `🔮 ${relDate(ep.air_date)}` : `📅 ${fmtDate(ep.air_date)}`) : '';
    return `<div class="ep-row ${seen?'ep-r-seen':''} ${fut?'ep-r-future':''}">
      <div class="ep-num">E${ep.episode_number}</div>
      <div class="ep-info">
        <div class="ep-title">${escHTML(ep.name || 'Episodio '+ep.episode_number)}</div>
        ${dateStr ? `<div class="ep-air ${fut?'fut':''}">${dateStr}</div>` : ''}
      </div>
      <button class="ep-check ${seen?'done':''}"
        ${fut ? 'style="opacity:0.3;cursor:default" title="Aún no ha salido"' : `data-action="d-ep" data-season="${dSeason}" data-ep="${ep.episode_number}"`}>✓</button>
    </div>`;
  }).join('');

  return `
    <div class="dsec">Episodios · T${dSeason} &mdash; ${seenCount}/${eps.length} vistos</div>
    <div class="sea-tabs">${tabs}</div>
    <button class="markall" data-action="d-markall" data-season="${dSeason}" data-value="${!allSeen}">
      ${allSeen ? '✕ Desmarcar todos' : '✅ Marcar todos como vistos'}
    </button>
    <div class="ep-list">${rows}</div>`;
}

let dSeasonAuto = false;
function dSwitchSeason(s){ dSeason = s; dSeasonAuto = false; buildDetailUI(); }

function dToggleEp(season, epNum){
  const item = lib[detailId];
  if(!item) return;
  if(!item.seasons) item.seasons = {};
  if(!item.seasons[season]) item.seasons[season] = {};
  item.seasons[season][epNum] = !item.seasons[season][epNum];
  item.currentSeason = season; item.currentEpisode = epNum;
  item.watchedEps = countSeen(item);
  if(item.status === 'watched') item.status = 'watching';
  autoComplete(item);
  save(); buildDetailUI();
}

function dMarkAll(season, seen){
  const item = lib[detailId];
  if(!item) return;
  if(!item.seasons) item.seasons = {};
  if(!item.seasons[season]) item.seasons[season] = {};
  (seaCache[item.tmdbId]?.[season]||[]).forEach(ep => {
    if(airStatus(ep.air_date) !== 'future') item.seasons[season][ep.episode_number] = seen;
  });
  item.watchedEps = countSeen(item);
  autoComplete(item);
  save(); buildDetailUI();
}

async function dSetStatus(s){
  const item = lib[detailId];
  if(!item) return;
  await setStatus(item, s);
  save(); buildDetailUI();
}

let detailSnap = null; // lo que el usuario puede cambiar, al abrir el detalle
const userState = it => JSON.stringify({ status: it.status, seasons: it.seasons, watchedEps: it.watchedEps, currentSeason: it.currentSeason, currentEpisode: it.currentEpisode });
function tryCloseDetail(){
  const item = lib[detailId];
  if(item && detailSnap && userState(item) !== detailSnap){
    if(confirm('¿Guardar los cambios?\n\nAceptar = guardar\nCancelar = descartar')){
      save();
    } else {
      const old = JSON.parse(detailSnap);
      item.status = old.status; item.seasons = old.seasons || {}; item.watchedEps = old.watchedEps || 0;
      item.currentSeason = old.currentSeason; item.currentEpisode = old.currentEpisode;
      save();
    }
  }
  closeDetail();
}
function dRemove(){
  if(confirm('¿Eliminar de tu lista?')){ delete lib[detailId]; save(); closeDetail(); }
}

/* Núcleo de actualización (reparto + temporadas). Devuelve true si hay episodios nuevos */
async function refreshItemData(item){
  const id = item.tmdbId;
  const prevTotal = item.totalEps || 0;
  try{ castCache[id] = mapCast((await tmdb(`/tv/${id}/credits`)).cast); }
  catch(e){ console.error('Reparto:', e); }
  const d = await tmdb(`/tv/${id}`);
  item.numSeasons = d.number_of_seasons || item.numSeasons || 1;
  item.totalEps = d.number_of_episodes || item.totalEps || 0;
  const old = seaCache[id] || {}, fresh = {};
  await Promise.all(Array.from({length: item.numSeasons}, (_, i) => i + 1).map(async n => {
    try{ fresh[n] = mapEpisodes((await tmdb(`/tv/${id}/season/${n}`)).episodes); }
    catch(e){ if(old[n]) fresh[n] = old[n]; }
  }));
  seaCache[id] = fresh;
  item.updatedAt = Date.now();
  const grew = prevTotal > 0 && item.totalEps > prevTotal;
  if(item.status === 'watched' && grew) item.status = 'watching';
  else if(item.status === 'watching') autoComplete(item);
  return grew;
}

async function refreshSerie(){
  const item = lib[detailId];
  if(!item) return;
  showToast('🔄 Actualizando...');
  try{
    await refreshItemData(item);
    save(); saveSea(); saveCast();
    showToast('✅ Serie actualizada');
    buildDetailUI();
  }catch(e){
    showToast('❌ Error: ' + e.message);
  }
}

/* Al abrir la app: actualizar series cuyo dato esté viejo (viendo: 6 h, completas: 3 días) */
const REFRESH_WATCHING = 6 * 3600e3, REFRESH_WATCHED = 3 * 24 * 3600e3;
async function autoRefresh(){
  if(navigator.onLine === false) return;
  const now = Date.now();
  const due = Object.values(lib)
    .filter(i => i.type === 'series' && (!seaCache[i.tmdbId] || now - (i.updatedAt || 0) > (i.status === 'watched' ? REFRESH_WATCHED : REFRESH_WATCHING)))
    .sort((a, b) => (a.status === 'watched') - (b.status === 'watched'));
  if(!due.length) return;
  showToast(`🔄 Actualizando ${due.length} serie${due.length > 1 ? 's' : ''}…`);
  let news = 0, fails = 0, next = 0;
  const worker = async () => {
    while(next < due.length){
      const it = due[next++];
      try{ if(await refreshItemData(it)) news++; }
      catch(e){ fails++; console.error('Auto-actualizar:', it.title, e); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  save(); saveSea(); saveCast(); render();
  showToast(news ? `📺 ${news} serie${news > 1 ? 's' : ''} con episodios nuevos` : fails ? '⚠️ Algunas series no se pudieron actualizar' : '✅ Series al día');
}

function closeDetail(){
  document.getElementById('ov-detail').style.display = 'none';
  detailId = null; render();
}

/* ── ACTOR ── */
let actorCache = loadJSON('watchy_actor'); // {personId: {bio, series:[], movies:[]}}
let actorFilmTab = 'series'; // tab activo en filmografía
let currentActor = null;     // actor que se está mostrando

function saveActor(){ saveJSON('watchy_actor', actorCache); }

async function openActor(personId, name, photo, bio){
  // Mostrar sheet inmediatamente con lo que tengamos
  renderActorSheet(personId, name, photo, bio || '');
  document.getElementById('ov-actor').style.display = 'flex';

  // Si no tenemos datos, los pedimos
  if(!actorCache[personId]){
    try{
      // Detalles del actor (bio)
      const [detR, credR] = await Promise.all([
        fetch(`${API}/person/${personId}?api_key=${KEY}&language=es-ES`),
        fetch(`${API}/person/${personId}/combined_credits?api_key=${KEY}&language=es-ES`)
      ]);
      const det  = await detR.json();
      const cred = await credR.json();

      // Series: ordenar por popularidad, quitar duplicados
      const seriesMap = {};
      (cred.cast||[]).filter(c=>c.media_type==='tv').forEach(c=>{
        if(!seriesMap[c.id] || (c.vote_count||0) > (seriesMap[c.id].vote_count||0))
          seriesMap[c.id] = c;
      });
      // Películas
      const moviesMap = {};
      (cred.cast||[]).filter(c=>c.media_type==='movie').forEach(c=>{
        if(!moviesMap[c.id] || (c.vote_count||0) > (moviesMap[c.id].vote_count||0))
          moviesMap[c.id] = c;
      });

      actorCache[personId] = {
        bio: det.biography || '',
        photo: det.profile_path || photo,
        series: Object.values(seriesMap)
          .sort((a,b)=>(b.popularity||0)-(a.popularity||0))
          .map(c=>({id:c.id,title:c.name||c.title||'?',poster:c.poster_path||null,year:(c.first_air_date||'').substring(0,4),vote:c.vote_average||0,overview:c.overview||'',backdrop:c.backdrop_path||null,releaseDate:c.first_air_date||''})),
        movies: Object.values(moviesMap)
          .sort((a,b)=>(b.popularity||0)-(a.popularity||0))
          .map(c=>({id:c.id,title:c.title||c.name||'?',poster:c.poster_path||null,year:(c.release_date||'').substring(0,4),vote:c.vote_average||0,overview:c.overview||'',backdrop:c.backdrop_path||null,releaseDate:c.release_date||''}))
      };
      saveActor();
      renderActorSheet(personId, name, actorCache[personId].photo, actorCache[personId].bio);
    }catch(e){ console.error("openActor:", e); }
  }
}

function renderActorSheet(personId, name, photo, bio){
  const data = actorCache[personId];
  const photoEl = photo
    ? `<img class="actor-photo-big" src="${IMG}w185${photo}" alt="">`
    : `<div class="actor-photo-big-ph">👤</div>`;
  const bioText = (data?.bio || bio || '').trim();
  currentActor = { personId, name, photo, bio: bioText };
  const bioHTML = bioText ? `<div class="actor-bio">${escHTML(bioText)}</div>` : `<div class="actor-bio" style="color:var(--text3);font-style:italic">Sin biografía disponible</div>`;

  const seriesCount = data?.series?.length || 0;
  const moviesCount = data?.movies?.length || 0;

  const filmogHTML = data ? buildFilmogGrid(personId) : `<div class="ep-loading"><div class="spinner"></div></div>`;

  document.getElementById('actor-content').innerHTML = `
    <div class="handle" style="margin-top:10px"></div>
    <div class="actor-header">
      ${photoEl}
      <div class="actor-info">
        <div class="actor-name">${escHTML(name)}</div>
        ${bioHTML}
      </div>
      <button class="actor-close" data-action="close-actor">✕</button>
    </div>
    <div class="actor-tabs">
      <div class="actor-tab ${actorFilmTab==='series'?'active':''}" data-action="actor-tab" data-value="series">
        📺 Series ${seriesCount>0?`(${seriesCount})`:''}
      </div>
      <div class="actor-tab ${actorFilmTab==='movies'?'active':''}" data-action="actor-tab" data-value="movies">
        🎬 Películas ${moviesCount>0?`(${moviesCount})`:''}
      </div>
    </div>
    <div class="actor-body">${filmogHTML}</div>`;
}

function switchActorTab(personId, name, photo, bio, tab){
  actorFilmTab = tab;
  renderActorSheet(personId, name, photo, bio);
}

function buildFilmogGrid(personId){
  const data = actorCache[personId];
  if(!data) return `<div class="ep-loading"><div class="spinner"></div></div>`;
  const items = actorFilmTab === 'series' ? data.series : data.movies;
  const type  = actorFilmTab === 'series' ? 'series' : 'movies';
  if(!items?.length) return `<div class="actor-empty">Sin ${actorFilmTab==='series'?'series':'películas'} encontradas</div>`;

  const cards = items.map(item => {
    const k = `${type}-${item.id}`;
    const inLib = !!lib[k];
    const poster = item.poster
      ? `<img class="fg-poster" src="${IMG}w185${item.poster}" alt="" loading="lazy">`
      : `<div class="fg-poster-ph">🎞️</div>`;
    const badge = inLib ? `<div class="fg-badge">✓</div>` : '';
    const addBtn = inLib
      ? `<div class="fg-add-btn"><span class="fg-add done">✓ Añadido</span></div>`
      : `<div class="fg-add-btn"><button class="fg-add" data-action="add-film" data-type="${type}" data-id="${item.id}">+ Añadir</button></div>`;
    return `<div class="fg-card ${inLib?'in-lib':''}" data-action="add-film" data-type="${type}" data-id="${item.id}">
      ${poster}
      ${badge}
      ${addBtn}
      <div class="fg-info">
        <div class="fg-title">${escHTML(item.title)}</div>
        ${item.year ? `<div class="fg-year">${item.year}${item.vote>0?` · ★${item.vote.toFixed(1)}`:''}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  return `<div class="filmog-grid">${cards}</div>`;
}

function addFromActor(type, id, title, poster, year, vote, backdrop, overview, releaseDate){
  const k = `${type}-${id}`;
  if(!lib[k]){
    lib[k] = { id:k, tmdbId:id, type, title, poster, year, vote:parseFloat(vote)||0, backdrop, overview,
               releaseDate, status:'watching', added:Date.now(),
               seasons:{}, watchedEps:0, totalEps:0 };
    save();
    if(type === 'series') fetchAllSeasons(id, k);
    fetchCast(id, type);
    showToast(`✅ "${title}" añadido`);
  } else {
    showToast(`Ya está en tu lista`);
  }
  // Refrescar grid para mostrar badge ✓
  const data = actorCache[Object.keys(actorCache).find(pid => {
    const d = actorCache[pid];
    return d && (d.series||[]).concat(d.movies||[]).some(i=>String(i.id)===String(id));
  })];
  // Re-render el grid actual
  const body = document.querySelector('.actor-body');
  if(body){
    const pid = Object.keys(actorCache).find(pid => {
      const d = actorCache[pid];
      return d && (d[actorFilmTab]||[]).some(i=>String(i.id)===String(id));
    });
    if(pid) body.innerHTML = buildFilmogGrid(pid);
  }
}

function closeActor(){
  document.getElementById('ov-actor').style.display = 'none';
  actorFilmTab = 'series';
}

function ovClick(e, id){
  if(e.target === document.getElementById(id)){
    if(id === 'ov-search') closeSearch();
    else if(id === 'ov-backup') closeBackup();
    else if(id === 'ov-actor') closeActor();
    else tryCloseDetail();
  }
}

/* ── BACKUP ── */
function openBackup(){
  // Calcular stats
  const all = Object.values(lib);
  const series = all.filter(i=>i.type==='series');
  const movies = all.filter(i=>i.type==='movies');
  const seriesVistas = series.filter(i=>i.status==='watched').length;
  const pelisVistas  = movies.filter(i=>i.status==='watched').length;
  let totalEps = 0;
  series.forEach(i=>{ totalEps += i.watchedEps||0; });

  document.getElementById('bk-stats').innerHTML = `
    <div class="bk-stat">
      <div class="bk-stat-num">${series.length}</div>
      <div class="bk-stat-label">Series</div>
    </div>
    <div class="bk-divider"></div>
    <div class="bk-stat">
      <div class="bk-stat-num">${movies.length}</div>
      <div class="bk-stat-label">Películas</div>
    </div>
    <div class="bk-divider"></div>
    <div class="bk-stat">
      <div class="bk-stat-num">${totalEps}</div>
      <div class="bk-stat-label">Eps vistos</div>
    </div>
    <div class="bk-divider"></div>
    <div class="bk-stat">
      <div class="bk-stat-num">${seriesVistas+pelisVistas}</div>
      <div class="bk-stat-label">Completos</div>
    </div>`;
  document.getElementById('bk-version').textContent = `Watchy v${APP_VERSION}`;
  document.getElementById('ov-backup').style.display = 'flex';
}

function closeBackup(){
  document.getElementById('ov-backup').style.display = 'none';
}

async function exportJSON(){
  const backup = {
    version: 1,
    date: new Date().toISOString(),
    lib,
    seaCache
  };
  const json = JSON.stringify(backup, null, 2);
  const dateStr = new Date().toLocaleDateString('es-ES').replace(/\//g,'-');
  const fileName = `watchy-respaldo-${dateStr}.json`;

  // 1️⃣ APK (Capacitor): guardar en caché y abrir el menú Compartir (Drive, Archivos, WhatsApp...)
  if(window.Capacitor?.isNativePlatform?.()){
    try{
      const { Filesystem, Share } = window.Capacitor.Plugins;
      await Filesystem.writeFile({ path: fileName, data: json, directory: 'CACHE', encoding: 'utf8' });
      const { uri } = await Filesystem.getUri({ path: fileName, directory: 'CACHE' });
      await Share.share({ title: 'Watchy — Respaldo', url: uri, dialogTitle: 'Guardar respaldo' });
    }catch(e){
      if(/cancel/i.test(String(e?.message || e))) return;
      console.error('Exportar (APK):', e);
      showToast('❌ No se pudo exportar el respaldo');
    }
    return;
  }

  // 2️⃣ Web Share API (Chrome móvil)
  const blob = new Blob([json], {type:'application/json'});
  if(navigator.canShare && navigator.canShare({files:[new File([blob], fileName, {type:'application/json'})]})){
    try{
      const file = new File([blob], fileName, {type:'application/json'});
      await navigator.share({title:'Watchy — Respaldo', files:[file]});
      showToast('✅ Respaldo compartido');
      return;
    }catch(e){
      if(e.name === 'AbortError') return;
    }
  }

  // 3️⃣ Descarga directa (navegador escritorio)
  try{
    const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(json);
    const a = document.createElement('a');
    a.href = dataUri;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast('✅ Respaldo en Descargas');
  }catch(e){
    showToast('❌ No se pudo guardar el respaldo');
  }
}


function importJSON(event){
  const file = event.target.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try{
      const backup = JSON.parse(e.target.result);
      if(!backup.lib) throw new Error('Formato inválido');
      const count = Object.keys(backup.lib).length;
      if(!confirm(`¿Restaurar ${count} títulos? Esto reemplazará tu lista actual.`)) return;
      lib = backup.lib;
      if(backup.seaCache) seaCache = backup.seaCache;
      save(); saveSea();
      closeBackup();
      render();
      showToast(`✅ ${count} títulos restaurados`);
    } catch(err){
      showToast('❌ Archivo no válido');
    }
  };
  reader.readAsText(file);
  event.target.value = ''; // reset para poder importar el mismo archivo otra vez
}

function showToast(msg){
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(()=> el.classList.remove('show'), 2800);
}

/* ── INIT ── */
render();
autoRefresh();
