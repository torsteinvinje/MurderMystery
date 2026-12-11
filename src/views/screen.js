// Big screen ("storskjerm"): a PC connected to the TV shows the party to the
// whole room — the crime-scene report, the suspects, the evidence the host has
// revealed, and finally the reveal. Nobody in the room needs a phone or a code.
// The host drives the party from their phone (host.html). Whoever sits at the
// PC can do only harmless things here: enter the room's votes (+ and −) and
// start or pause the countdown.
//
// Who it trusts: the host logs in to the SAME account on the PC, and the page
// lists the games that account owns. But the screen stands in the middle of
// the room, so the database treats it as a guest: screen_get_game returns only
// public fields, and the murderer only once the host has pressed the red
// button. This file never asks for anything else.
//
// TVs can't be scrolled, so nothing here scrolls: long texts are shrunk to fit
// their box by fitText() instead.

import '../styles/main.css'
import '../styles/screen.css'
import { rpc } from '../lib/supabase.js'
import { watchGame } from '../lib/realtime.js'
import { esc, escMultiline } from '../lib/util.js'
import { icon, I } from '../lib/icons.js'
import { topNav, wireTopNav } from '../lib/nav.js'
import { hero } from '../lib/hero.js'
import heroScreen from '../assets/mood/parlor.webp'
import { PHASES, phaseIndex, phaseLabel } from '../lib/phases.js'
import { getSession, onAuthChange } from '../lib/auth.js'

const app = document.querySelector('#app')

// Which party to show. By default the screen FOLLOWS THE NEWEST party on the
// account: when the host taps «Start ny fest» on the phone, the TV switches
// to it by itself (within one poll, ~20 s) — no fiddling with the PC, and no
// risk of showing an old copy of the mystery. Picking a party by hand in
// «Bytt fest» (?fest=<id>) pins that one instead.

// A newly revealed clue fills the screen this long, then the board returns.
// Long enough for the host to read it aloud and the room to argue about it.
const SPOTLIGHT_MS = 2 * 60 * 1000

const state = {
  view: 'loading', // 'loading' | 'login' | 'pick' | 'show'
  error: '',
  followNewest: true, // false when a party was picked by hand
  games: [], // screen_list_my_games() for the picker
  gameId: null,
  data: null, // screen_get_game(): { game, suspects, polaroids, reveal }
  stale: false, // the last refresh failed — what's on screen may be old
  spotlightId: null, // the clue currently filling the screen
  dramaticReveal: false, // play the "Morderen er …" suspense (only when it lands live)
  phaseChanged: false, // pulse the phase pill for a moment after a change
  // Which page the PC shows: the phase's own view ('main': the suspects, or
  // the votes) or the evidence page ('evidence'). Chosen at the PC with the
  // tabs in the top bar; a phase change always goes back to 'main'.
  tab: 'main',
  arriveId: null, // a clue that just appeared on the evidence page
}

let stopWatching = null
let seenClueIds = null // clue ids already shown; null until the first load
let lastStatus = null
let lastPhase = null
let spotlightTimer = null
let phaseTimer = null
let dramaTimer = null
let arriveTimer = null
let clockOffset = 0 // server clock minus this PC's clock, in ms

// The countdown ticks on its own between refreshes (see tickTimer below).
setInterval(tickTimer, 250)

init()

// Supabase fires auth events for the whole lifetime of the page. Logging out
// on another tab must take the party off the TV; logging in here (e.g. after
// the session expired) should bring it back.
onAuthChange((event) => {
  if (event === 'SIGNED_OUT') {
    stopWatchingGame()
    state.view = 'login'
    render()
  } else if (event === 'SIGNED_IN' && state.view === 'login') {
    init()
  }
})

async function init() {
  const session = await getSession()
  if (!session) {
    state.view = 'login'
    render()
    return
  }

  const params = new URLSearchParams(location.search)
  if (params.has('velg')) {
    await showPicker()
    return
  }
  const pinned = params.get('fest')
  state.followNewest = !pinned
  const wanted = pinned || (await newestGameId())
  if (wanted && (await openGame(wanted))) return
  await showPicker()
}

// The most recently started party on this account (the list is newest first).
async function newestGameId() {
  try {
    const games = await rpc('screen_list_my_games')
    return games[0]?.id ?? null
  } catch {
    return null
  }
}

// --------------------------------------------------------------------------
// Loading data
// --------------------------------------------------------------------------

async function showPicker() {
  stopWatchingGame()
  state.view = 'pick'
  try {
    state.games = await rpc('screen_list_my_games')
  } catch (err) {
    state.games = []
    state.error = err.message
  }
  render()
}

// Open one game on the screen. Returns false (and forgets the saved choice)
// if this account can't show it — deleted, or someone else's.
async function openGame(gameId) {
  try {
    const data = await rpc('screen_get_game', { p_game_id: gameId })
    state.gameId = gameId
    state.error = ''
    seenClueIds = null
    applyData(data)
    state.view = 'show'
    startWatchingGame()
    keepScreenAwake()
    render()
    return true
  } catch (err) {
    state.error = err.message
    return false
  }
}

function startWatchingGame() {
  stopWatchingGame()
  stopWatching = watchGame(state.gameId, refresh)
}

function stopWatchingGame() {
  if (stopWatching) stopWatching()
  stopWatching = null
}

// Realtime only says "something changed"; fetch the whole picture again.
async function refresh() {
  if (state.view !== 'show') return
  // A newer party on the account (the host tapped «Start ny fest»)? Follow it.
  if (state.followNewest) {
    const newest = await newestGameId()
    if (newest && newest !== state.gameId) {
      await openGame(newest)
      return
    }
  }
  try {
    const data = await rpc('screen_get_game', { p_game_id: state.gameId })
    const unchanged = !state.stale && JSON.stringify(data) === JSON.stringify(state.data)
    applyData(data)
    // The 20-second safety poll usually brings nothing new. Redrawing anyway
    // would restart animations and flicker images on the TV, so don't.
    if (!unchanged) render()
  } catch (err) {
    if (/Fant ikke festen|Ikke innlogget/.test(err.message)) {
      // The game is gone from this account. Back to the picker.
      state.error = err.message
      await showPicker()
      return
    }
    // Probably the network. Keep showing the last good state, but say so.
    state.stale = true
    render()
  }
}

// Take in a fresh payload and work out what just HAPPENED: a newly revealed
// clue gets the spotlight, a phase change pulses, the reveal gets its drama.
function applyData(data) {
  const first = seenClueIds === null
  const clueIds = data.polaroids.map((p) => p.id)

  // A new phase gets its own view on the TV (e.g. the votes), not the
  // evidence page someone left open on the PC.
  if (!first && data.game.phase !== lastPhase) state.tab = 'main'

  if (first) {
    // On the first load everything is "old news" — a reload mid-party must
    // not throw the last clue back over the whole screen.
    seenClueIds = new Set(clueIds)
  } else {
    const fresh = data.polaroids.filter((p) => !seenClueIds.has(p.id))
    // Forget clues the host hid again, so re-revealing one spotlights it again.
    seenClueIds = new Set(clueIds)
    if (fresh.length > 0) {
      const newest = fresh[fresh.length - 1].id
      if (state.tab === 'evidence' && tabsAllowed(data)) {
        // Already on the evidence page: the new photo slides in there.
        state.arriveId = newest
        clearTimeout(arriveTimer)
        arriveTimer = setTimeout(() => { state.arriveId = null }, 4000)
      } else {
        openSpotlight(newest)
      }
    }
  }
  if (state.spotlightId && !clueIds.includes(state.spotlightId)) closeSpotlight({ redraw: false })

  const { status, phase } = data.game
  if (!first && status === 'revealed' && lastStatus !== 'revealed') {
    closeSpotlight({ redraw: false })
    state.dramaticReveal = true
    clearTimeout(dramaTimer)
    // After the animation has played, later redraws show the final state.
    dramaTimer = setTimeout(() => { state.dramaticReveal = false }, 8000)
  }
  if (!first && phase !== lastPhase) {
    state.phaseChanged = true
    clearTimeout(phaseTimer)
    phaseTimer = setTimeout(() => { state.phaseChanged = false }, 6000)
  }
  lastStatus = status
  lastPhase = phase

  // The countdown is measured against the server's clock, so a PC clock
  // that is a few minutes wrong doesn't matter.
  if (data.now) clockOffset = Date.parse(data.now) - Date.now()

  state.data = data
  state.stale = false
}

// --------------------------------------------------------------------------
// Spotlight: one clue, full screen
// --------------------------------------------------------------------------

function openSpotlight(clueId) {
  state.spotlightId = clueId
  clearTimeout(spotlightTimer)
  spotlightTimer = setTimeout(() => closeSpotlight(), SPOTLIGHT_MS)
}

function closeSpotlight({ redraw = true } = {}) {
  clearTimeout(spotlightTimer)
  if (!state.spotlightId) return
  state.spotlightId = null
  if (redraw) render()
}

// --------------------------------------------------------------------------
// Rendering
// --------------------------------------------------------------------------

// Long texts arrive with blank lines between paragraphs. Real <p> elements
// (instead of <br><br>) keep the spacing even and let the two-column reveal
// break cleanly between paragraphs. Single line breaks stay as <br>.
function paragraphs(text) {
  return String(text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escMultiline(p)}</p>`)
    .join('')
}

function render() {
  document.body.classList.toggle('screen-mode', state.view === 'show')

  if (state.view === 'loading') {
    app.innerHTML = `<div class="sheet"><p class="notice">Kobler til storskjermen …</p></div>`
  } else if (state.view === 'login') {
    renderLogin()
  } else if (state.view === 'pick') {
    renderPicker()
  } else {
    renderShow()
  }
}

function renderLogin() {
  app.innerHTML = `
    <div class="sheet">
      ${topNav({ active: 'skjerm' })}
      ${hero({
        image: heroScreen,
        context: 'Storskjerm',
        title: 'Vis festen på TV-en',
        lede: 'Logg inn på vertskontoen din på denne PC-en, så dukker festene dine opp her.',
      })}
      <div class="card">
        <p class="kicker">${icon(I.screen, { lead: true })}Slik gjør du</p>
        <ol class="screen-steps">
          <li>Start festen fra telefonen mens du er logget inn på kontoen din.</li>
          <li>Logg inn på den samme kontoen her på PC-en.</li>
          <li>Velg festen, trykk «Fullskjerm», og styr resten fra telefonen.</li>
        </ol>
        <a class="nav-cta" href="/konto.html?next=${encodeURIComponent('/storskjerm.html')}">${icon(I.login, { lead: true })}Logg inn</a>
      </div>
    </div>`
  wireTopNav(app)
}

function renderPicker() {
  // The newest party opens in «follow newest» mode (plain /storskjerm.html);
  // an older one is pinned with ?fest=<id>.
  const cards = state.games
    .map((g, i) => {
      const when = new Date(g.created_at).toLocaleString('nb-NO', { dateStyle: 'medium', timeStyle: 'short' })
      const solved = g.status === 'revealed'
      const href = i === 0 ? '/storskjerm.html' : `/storskjerm.html?fest=${encodeURIComponent(g.id)}`
      return `
        <a class="mystery-card game-pick" href="${href}">
          <div class="title-row">
            <strong>${esc(g.title)}</strong>
            ${i === 0 ? '<span class="badge ok">Nyeste – følges automatisk</span>' : ''}
            <span class="badge${solved ? ' red' : ''}">${solved ? 'Oppklart' : esc(phaseLabel(g.phase))}</span>
          </div>
          <p class="meta">${icon(I.code, { lead: true })}Festkode ${esc(g.code)} · startet ${esc(when)}</p>
        </a>`
    })
    .join('')

  app.innerHTML = `
    <div class="sheet">
      ${topNav({ active: 'skjerm' })}
      ${hero({
        image: heroScreen,
        context: 'Storskjerm',
        title: 'Hvilken fest skal på skjermen?',
        lede: 'Skjermen viser bare det alle i rommet får se. Hemmeligheter vises aldri, og morderen først når du trykker på den røde knappen.',
      })}
      ${state.error ? `<p class="error">${icon(I.error, { lead: true })}${esc(state.error)}</p>` : ''}
      ${
        cards ||
        `<div class="card">
           <p class="kicker">${icon(I.screen, { lead: true })}Ingen fester på kontoen din ennå</p>
           <p>Start festen fra telefonen mens du er logget inn, så dukker den opp her.
           Startet du den uten å være innlogget? Logg inn på telefonen, åpne
           vertskontrollen og trykk «Koble festen til kontoen min» under Regi.</p>
         </div>`
      }
      <footer class="app-footer"><span>MurderMystery · Storskjerm</span></footer>
    </div>`
  wireTopNav(app)
}

function renderShow() {
  const { game, suspects, polaroids, reveal } = state.data
  const phase = PHASES[phaseIndex(game.phase)]

  // What fills the screen. The crime-scene report waits until the second
  // phase («Åstedsrapporten»): during "Velkommen" guests are still arriving
  // and the victim is still alive (in our parties he dies in front of
  // everyone), so the TV must not announce the death before it happens.
  let main
  const welcome = !reveal && game.phase === 'velkommen'
  if (reveal) main = renderReveal(reveal, suspects)
  else if (welcome) main = renderWelcome(game)
  else if (game.phase === 'roller') main = renderIntro(game)
  else if (state.tab === 'evidence' && tabsAllowed(state.data)) main = renderEvidence(polaroids)
  else if (game.phase === 'ransaking') main = renderSearchVote(suspects)
  else if (game.phase === 'avstemning') main = renderVoting(suspects, { editable: true })
  else if (game.phase === 'avsloring') main = renderVoting(suspects, { editable: false })
  else main = renderBoard(suspects, polaroids)

  const fullscreen = Boolean(document.fullscreenElement)
  app.innerHTML = `
    <div class="screen">
      <header class="screen-bar">
        <span class="screen-brand">${icon(I.brand, { lead: true })}MurderMystery</span>
        ${welcome ? '<span class="screen-spacer"></span>' : `<h1 class="screen-title">${esc(game.title)}</h1>`}
        ${tabsAllowed(state.data) ? renderTabs(phase, polaroids.length) : ''}
        ${reveal ? '' : renderTimer(game)}
        <div class="screen-phase${state.phaseChanged ? ' changed' : ''}">
          <span class="pill">${esc(reveal ? 'Saken er oppklart' : phase.label)}</span>
          ${!reveal && phase.screen ? `<span class="line">${esc(phase.screen)}</span>` : ''}
        </div>
      </header>

      <main class="screen-main">${main}</main>

      ${state.stale ? `<div class="screen-stale" role="status">${icon(I.warn, { lead: true })}Mistet kontakten — viser siste kjente status</div>` : ''}

      <div class="screen-controls">
        ${reveal ? '' : renderTimerButtons(game)}
        <button type="button" class="btn-quiet" id="fullscreen-btn">
          ${fullscreen ? `${icon(I.exitFullscreen, { lead: true })}Avslutt fullskjerm` : `${icon(I.fullscreen, { lead: true })}Fullskjerm`}
        </button>
        <a class="btn-quiet screen-link" href="/storskjerm.html?velg">${icon(I.swap, { lead: true })}Bytt fest</a>
      </div>

      ${state.spotlightId ? renderSpotlight(polaroids) : ''}
    </div>`

  wireShow()
  requestAnimationFrame(fitAll)
}

// --------------------------------------------------------------------------
// Two pages for the PC: the phase's own view and the evidence page
// --------------------------------------------------------------------------

// The tabs exist while the investigation and the votes are going on — not
// before the body is found, and not once the reveal has started.
function tabsAllowed(data) {
  return !data.reveal && ['mingling', 'ransaking', 'avstemning'].includes(PHASES[phaseIndex(data.game.phase)].id)
}

function renderTabs(phase, clueCount) {
  const tab = (id, label) =>
    `<button type="button" class="screen-tab${state.tab === id ? ' active' : ''}" data-tab="${id}" aria-pressed="${state.tab === id}">${label}</button>`
  const first = phase.id === 'mingling' ? 'Etterforskning' : phase.label
  return `
    <nav class="screen-tabs" aria-label="Vis på skjermen">
      ${tab('main', esc(first))}
      ${tab('evidence', `Bevis <span class="count">${clueCount}</span>`)}
    </nav>`
}

function setTab(tab) {
  if (state.tab === tab) return
  state.tab = tab
  closeSpotlight({ redraw: false })
  render()
}

// The evidence page: every clue the host has revealed, as photo + title +
// short description, in the order they came. The newest is marked; one that
// arrives while this page is up slides in. Click a card for the full text.
function renderEvidence(polaroids) {
  if (polaroids.length === 0) {
    return `
      <section class="screen-evidence empty">
        <p class="kicker">${icon(I.evidence, { lead: true })}Bevis</p>
        <p class="ev-empty">Ingen bevis ennå.</p>
      </section>`
  }
  const { cols, rows } = evidenceGrid(polaroids.length)
  const newestId = polaroids[polaroids.length - 1].id
  const cards = polaroids
    .map((p, i) => {
      const classes = ['ev-card']
      if (p.image_url) classes.push('has-image')
      if (p.id === newestId) classes.push('newest')
      if (p.id === state.arriveId) classes.push('arrive')
      return `
        <article class="${classes.join(' ')}" data-clue="${esc(p.id)}">
          ${p.image_url ? `<div class="ev-img"><img src="${esc(p.image_url)}" alt="${esc(p.title)}" /></div>` : ''}
          <div class="ev-text">
            <p class="ev-num">Bevis ${i + 1}${p.id === newestId ? ' · siste nytt' : ''}</p>
            <h2 class="ev-title">${esc(p.title)}</h2>
            <div class="ev-caption">${paragraphs(p.caption)}</div>
          </div>
        </article>`
    })
    .join('')
  return `
    <section class="screen-evidence">
      <div class="ev-grid" style="--cols:${cols};--rows:${rows}">${cards}</div>
    </section>`
}

// Columns/rows for the evidence cards: one row while there are few (big
// photos), two rows after that.
function evidenceGrid(count) {
  const cols = [[4, count], [8, Math.ceil(count / 2)], [Infinity, Math.ceil(count / 3)]].find(([max]) => count <= max)[1]
  return { cols, rows: Math.max(1, Math.ceil(count / cols)) }
}

// Phase 1: guests arriving. Just the title, over the mood image.
function renderWelcome(game) {
  return `
    <section class="screen-welcome" style="background-image:url(${heroScreen})">
      <div class="welcome-content">
        <p class="kicker">Kveldens mysterium</p>
        <p class="welcome-title">${esc(game.title)}</p>
      </div>
    </section>`
}

// Phase 2: the crime-scene report, big, while the host reads it aloud.
function renderIntro(game) {
  return `
    <section class="screen-intro">
      <p class="kicker">${icon(I.briefing, { lead: true })}Åstedsrapport</p>
      <div class="intro-text">${paragraphs(game.intro)}</div>
    </section>`
}

// Just before the red button: a held breath.
// «Avstemning»: one tile per suspect with the room's votes. Whoever sits at
// the PC adds or removes votes with + and − (the buttons fade away with the
// mouse pointer, so the TV stays clean). The votes are stored in the
// database, so a reload or a dropped connection loses nothing.
// «Avsløringen» (before the red button): the same tally, read-only and
// sorted with the most-suspected first — the held breath before the reveal.
function renderVoting(suspects, { editable }) {
  const list = editable ? suspects : [...suspects].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0))
  const top = Math.max(0, ...suspects.map((s) => s.votes ?? 0))
  const leaders = top > 0 ? suspects.filter((s) => (s.votes ?? 0) === top) : []

  // The stakes, on the screen the whole time the room votes.
  const banner = editable
    ? `<p class="vote-rule">Får morderen flest stemmer, <strong>taper morderen</strong>. Får noen andre flest, <strong>vinner morderen</strong>.</p>`
    : leaders.length === 1
      ? `<p class="vote-rule">Rommet har valgt: <strong>${esc(leaders[0].name)}</strong></p>`
      : leaders.length > 1
        ? `<p class="vote-rule">Uavgjort mellom ${esc(listNames(leaders))}</p>`
        : ''

  return voteBoard({
    suspects: list,
    field: 'votes',
    editable,
    head: editable ? 'Hvem er morderen?' : 'Sannhetens øyeblikk …',
    banner,
    mark: (s) => (!editable && top > 0 && (s.votes ?? 0) === top ? { cls: 'leading' } : null),
  })
}

// «Ransakingen»: the room votes on whom to search. The three with the most
// votes are marked live. If several have the same number of votes for the
// last place(s), they are marked «Omstemming» instead, and the room votes
// again between them by show of hands; the host then adds or removes a
// vote on the PC until it is settled.
const SEARCH_SPOTS = 3

function searchResult(suspects) {
  const count = (s) => s.search_votes ?? 0
  const voted = suspects.filter((s) => count(s) > 0)
  if (voted.length <= SEARCH_SPOTS) return { sure: voted, tied: [] }
  const third = voted.map(count).sort((a, b) => b - a)[SEARCH_SPOTS - 1]
  const sure = voted.filter((s) => count(s) > third)
  const atThird = voted.filter((s) => count(s) === third)
  // Everyone on the third-place number fits: no tie to settle.
  if (sure.length + atThird.length <= SEARCH_SPOTS) return { sure: [...sure, ...atThird], tied: [] }
  return { sure, tied: atThird }
}

function renderSearchVote(suspects) {
  const { sure, tied } = searchResult(suspects)
  const spots = SEARCH_SPOTS - sure.length
  const tieLine = tied.length
    ? `<p class="vote-tie">Likt mellom ${esc(listNames(tied))} om ${spots === 1 ? 'den siste plassen' : `de siste ${spots} plassene`}: omstemming ved håndsopprekning!</p>`
    : ''
  return voteBoard({
    suspects,
    field: 'search_votes',
    editable: true,
    head: 'Hvem skal ransakes?',
    banner: `<p class="vote-rule">De tre med flest stemmer blir ransaket: kroppen, alt de bærer på og jakka.</p>${tieLine}`,
    mark: (s) =>
      sure.includes(s) ? { cls: 'searched', badge: 'Ransakes' }
        : tied.includes(s) ? { cls: 'tied', badge: 'Omstemming' }
          : null,
  })
}

// One tile per suspect with a vote count; + and − when editable.
function voteBoard({ suspects, field, editable, head, banner, mark }) {
  const total = suspects.reduce((sum, s) => sum + (s[field] ?? 0), 0)
  const { cols, rows } = galleryGrid(suspects.length, false)

  const tiles = suspects
    .map((s) => {
      const m = mark(s)
      return `
        <article class="vote-tile${m ? ` ${m.cls}` : ''}">
          ${m?.badge ? `<span class="vote-badge">${esc(m.badge)}</span>` : ''}
          <p class="vote-name">${esc(s.name)}</p>
          <p class="vote-count">${s[field] ?? 0}</p>
          ${
            editable
              ? `<div class="vote-btns">
                   <button type="button" class="vote-btn" data-vote="${esc(s.id)}" data-field="${field}" data-delta="-1" aria-label="Én stemme mindre på ${esc(s.name)}">−</button>
                   <button type="button" class="vote-btn" data-vote="${esc(s.id)}" data-field="${field}" data-delta="1" aria-label="Én stemme mer på ${esc(s.name)}">+</button>
                 </div>`
              : ''
          }
        </article>`
    })
    .join('')

  return `
    <section class="screen-vote">
      <p class="vote-head">${head}</p>
      ${banner}
      <div class="vote-grid" style="--cols:${cols};--rows:${rows}">${tiles}</div>
      <p class="vote-total">${total === 1 ? '1 stemme' : `${total} stemmer`}</p>
    </section>`
}

// «Andreas, Espen og Gustav»
function listNames(list) {
  const names = list.map((s) => s.name)
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} og ${names[names.length - 1]}`
}

// A tap on + or −: show the new number at once, then save it. If saving
// fails, the next refresh puts the real number back. `field` is 'votes'
// (who is the murderer) or 'search_votes' (whom to search).
async function changeVote(suspectId, field, delta) {
  const suspect = state.data.suspects.find((s) => s.id === suspectId)
  if (!suspect) return
  const before = suspect[field] ?? 0
  suspect[field] = Math.max(0, before + delta)
  render()
  const params = { p_game_id: state.gameId, p_suspect_id: suspectId, p_delta: delta }
  try {
    if (field === 'search_votes') await rpc('screen_set_search_vote', params)
    else await rpc('screen_set_vote', params)
  } catch {
    suspect[field] = before
    state.stale = true
    render()
  }
}

// --------------------------------------------------------------------------
// The countdown
// --------------------------------------------------------------------------

// Seconds left: running (timer_ends_at), paused (timer_left_s), or null when
// there is no countdown.
function secondsLeft(game) {
  if (game.timer_ends_at) {
    return Math.max(0, Math.ceil((Date.parse(game.timer_ends_at) - (Date.now() + clockOffset)) / 1000))
  }
  return game.timer_left_s ?? null
}

function formatClock(seconds) {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function timerClass(game, left) {
  if (left === 0) return 'screen-timer done'
  if (!game.timer_ends_at) return 'screen-timer paused'
  return left <= 60 ? 'screen-timer last-minute' : 'screen-timer'
}

function renderTimer(game) {
  const left = secondsLeft(game)
  if (left === null) return ''
  return `
    <div class="${timerClass(game, left)}" id="screen-timer" role="timer" aria-live="off">
      <span class="label">${left === 0 ? 'Tiden er ute!' : game.timer_ends_at ? 'Tid igjen' : 'Pause'}</span>
      <span class="clock">${formatClock(left)}</span>
    </div>`
}

// Called four times a second: update the numbers in place (a full render
// would restart animations and refit every text on the screen).
function tickTimer() {
  if (state.view !== 'show' || !state.data) return
  const el = document.getElementById('screen-timer')
  const game = state.data.game
  if (!el || !game.timer_ends_at) return
  const left = secondsLeft(game)
  const clock = el.querySelector('.clock')
  const text = formatClock(left)
  if (clock.textContent !== text) clock.textContent = text
  const cls = timerClass(game, left)
  if (el.className !== cls) {
    el.className = cls
    el.querySelector('.label').textContent = left === 0 ? 'Tiden er ute!' : 'Tid igjen'
  }
}

// Small buttons for whoever sits at the PC (they fade with the mouse, like
// the rest of the controls). The host can do the same from the phone.
function renderTimerButtons(game) {
  const btn = (action, label) =>
    `<button type="button" class="btn-quiet" data-timer="${action}">${icon(I.clock, { lead: true })}${label}</button>`
  if (game.timer_ends_at) return btn('pause', 'Pause nedtelling')
  if (game.timer_left_s != null) return btn('resume', 'Fortsett nedtelling') + btn('stop', 'Fjern nedtelling')
  return btn('start', 'Start nedtelling (60 min)')
}

async function setTimer(action) {
  try {
    const t = await rpc('screen_set_timer', { p_game_id: state.gameId, p_action: action, p_minutes: 60 })
    Object.assign(state.data.game, { timer_ends_at: t.timer_ends_at, timer_left_s: t.timer_left_s })
    if (t.now) clockOffset = Date.parse(t.now) - Date.now()
    render()
  } catch {
    state.stale = true
    render()
  }
}

// The working view for most of the evening: every suspect's public card, and
// (once there are any) the clues so far, newest on top.
function renderBoard(suspects, polaroids) {
  const withClues = polaroids.length > 0
  const { cols, rows } = galleryGrid(suspects.length, withClues)

  const tiles = suspects
    .map(
      (s) => `
      <article class="suspect-tile">
        <h2 class="name">${esc(s.name)}</h2>
        ${s.tagline ? `<p class="tag">${esc(s.tagline)}</p>` : ''}
        ${s.public_info ? `<p class="info">${escMultiline(s.public_info)}</p>` : ''}
      </article>`
    )
    .join('')

  return `
    <section class="screen-board${withClues ? ' with-clues' : ''}">
      ${
        suspects.length > 0
          ? `<div class="gallery" style="--cols:${cols};--rows:${rows}">${tiles}</div>`
          : `<p class="notice">Ingen mistenkte i denne festen.</p>`
      }
      ${withClues ? renderClueRail(polaroids) : ''}
    </section>`
}

// How many columns/rows the suspect tiles get, so they fill the screen with
// as few empty slots as possible (an empty slot is wasted text size).
// Tuned for a 16:9 TV; the clue rail takes about a third of the width.
function galleryGrid(count, withClues) {
  const table = withClues
    ? [[4, 2], [6, 3], [8, 4], [10, 5], [12, 4], [15, 5], [Infinity, 6]]
    : [[2, 2], [4, 2], [6, 3], [8, 4], [10, 5], [12, 4], [15, 5], [Infinity, 6]]
  const cols = table.find(([max]) => count <= max)[1]
  return { cols, rows: Math.max(1, Math.ceil(count / cols)) }
}

function renderClueRail(polaroids) {
  const numbered = polaroids.map((p, i) => ({ ...p, num: i + 1 }))
  const latest = numbered[numbered.length - 1]
  const older = numbered.slice(0, -1).reverse()

  return `
    <aside class="clue-rail">
      <article class="clue-latest" data-clue="${esc(latest.id)}">
        ${latest.image_url ? `<img src="${esc(latest.image_url)}" alt="${esc(latest.title)}" />` : ''}
        <p class="num">${icon(I.evidence, { lead: true })}Bevis ${latest.num} — siste nytt</p>
        <h2>${esc(latest.title)}</h2>
        <div class="caption">${paragraphs(latest.caption)}</div>
      </article>
      ${
        older.length > 0
          ? `<ol class="clue-older">
              ${older
                .map((p) => `<li data-clue="${esc(p.id)}"><span class="n">${p.num}</span>${esc(p.title)}</li>`)
                .join('')}
            </ol>`
          : ''
      }
    </aside>`
}

function renderSpotlight(polaroids) {
  const index = polaroids.findIndex((p) => p.id === state.spotlightId)
  if (index === -1) return ''
  const clue = polaroids[index]
  return `
    <div class="spotlight" id="spotlight" role="dialog" aria-label="Bevis ${index + 1}: ${esc(clue.title)}">
      <article class="spotlight-card${clue.image_url ? ' has-image' : ''}">
        ${clue.image_url ? `<img src="${esc(clue.image_url)}" alt="${esc(clue.title)}" />` : ''}
        <div class="spotlight-text">
          <p class="kicker">${icon(I.evidence, { lead: true })}Bevis ${index + 1}</p>
          <h2>${esc(clue.title)}</h2>
          <div class="caption">${paragraphs(clue.caption)}</div>
        </div>
      </article>
      <p class="spotlight-hint">Lukkes av seg selv om litt · klikk for å lukke nå</p>
    </div>`
}

function renderReveal(reveal, suspects) {
  // How many of the room's votes hit the right person (if anyone voted).
  const total = suspects.reduce((sum, s) => sum + (s.votes ?? 0), 0)
  const hits = suspects.find((s) => s.id === reveal.killer?.id)?.votes ?? 0
  return `
    <section class="screen-reveal${state.dramaticReveal ? ' dramatic' : ''}">
      <p class="kicker">${icon(I.reveal, { lead: true })}Morderen er …</p>
      <p class="killer-name">${esc(reveal.killer?.name ?? '')}</p>
      ${reveal.killer?.tagline ? `<p class="killer-tag">${esc(reveal.killer.tagline)}</p>` : ''}
      ${total > 0 ? renderVerdict(reveal, suspects, hits, total) : ''}
      <div class="resolution">${paragraphs(reveal.resolution)}</div>
    </section>`
}

// Who won: the murderer loses if the room gave him the most votes — alone.
// A tie at the top means the room couldn't agree, so the murderer got away.
function renderVerdict(reveal, suspects, hits, total) {
  const name = esc(reveal.killer?.name ?? 'Morderen')
  const top = Math.max(0, ...suspects.map((s) => s.votes ?? 0))
  const leaders = suspects.filter((s) => (s.votes ?? 0) === top)
  const caught = top > 0 && leaders.length === 1 && leaders[0].id === reveal.killer?.id
  const picked = leaders.length === 1 ? `Rommet stemte på ${esc(leaders[0].name)}` : `Uavgjort mellom ${esc(listNames(leaders))}`
  return `
    <div class="verdict ${caught ? 'caught' : 'escaped'}">
      <p class="verdict-head">${caught ? `Morderen er tatt – ${name} taper!` : `${name} slapp unna – morderen vinner!`}</p>
      <p class="verdict-sub">${picked} · ${hits} av ${total} stemte riktig</p>
    </div>`
}

function wireShow() {
  app.querySelector('#fullscreen-btn')?.addEventListener('click', toggleFullscreen)
  app.querySelector('#spotlight')?.addEventListener('click', () => closeSpotlight())
  // Whoever sits at the PC can bring an older clue back up by clicking it.
  app.querySelectorAll('[data-clue]').forEach((el) =>
    el.addEventListener('click', () => {
      openSpotlight(el.dataset.clue)
      render()
    })
  )
  // An image changes how much room the text next to it has.
  app.querySelectorAll('.screen img').forEach((img) => img.addEventListener('load', fitAll, { once: true }))
  // Avstemning: + / − on each suspect.
  app.querySelectorAll('[data-vote]').forEach((btn) =>
    btn.addEventListener('click', () => changeVote(btn.dataset.vote, btn.dataset.field, Number(btn.dataset.delta)))
  )
  // Etterforskning / Bevis.
  app.querySelectorAll('[data-tab]').forEach((btn) =>
    btn.addEventListener('click', () => setTab(btn.dataset.tab))
  )
  // The countdown buttons.
  app.querySelectorAll('[data-timer]').forEach((btn) =>
    btn.addEventListener('click', () => setTimer(btn.dataset.timer))
  )
}

// --------------------------------------------------------------------------
// Fitting text to a TV
// --------------------------------------------------------------------------

// Does this box show all of its content, without clipping?
const fitsBox = (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1

// Find the largest font size (in px, between min and max) at which the box
// still fits. Binary search: about eight layouts, however long the text.
// `fits` lets one font size govern a group (the gallery's tiles).
function fitText(el, { min, max, fits = () => fitsBox(el) }) {
  if (!el) return
  el.style.fontSize = `${max}px`
  if (fits()) return
  let lo = min
  let hi = max
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2
    el.style.fontSize = `${mid}px`
    if (fits()) lo = mid
    else hi = mid
  }
  el.style.fontSize = `${lo}px`
}

// Sizes are fractions of the screen height, so the same page works on a
// 4K TV, a 1080p projector and a laptop screen.
function fitAll() {
  if (state.view !== 'show') return
  const vh = window.innerHeight / 100

  fitText(app.querySelector('.intro-text'), { min: 1.6 * vh, max: 5.4 * vh })
  fitText(app.querySelector('.resolution'), { min: 1.4 * vh, max: 4.2 * vh })
  fitText(app.querySelector('.clue-latest .caption'), { min: 1.3 * vh, max: 3.2 * vh })
  fitText(app.querySelector('.spotlight-text .caption'), { min: 1.8 * vh, max: 5.2 * vh })

  // Evidence cards: one shared text size for the cards with a photo, and one
  // for the text-only cards (they have far more room), so each kind looks even.
  for (const sel of ['.ev-card.has-image', '.ev-card:not(.has-image)']) {
    const cards = [...app.querySelectorAll(sel)]
    if (cards.length === 0) continue
    const boxes = cards.map((c) => c.querySelector('.ev-text'))
    const fits = () => boxes.every(fitsBox)
    // fitText sizes one element; apply the size it finds to every card.
    const probe = { style: {} }
    fitText(probe, {
      min: 1.1 * vh,
      max: 3.6 * vh,
      fits: () => { boxes.forEach((b) => { b.style.fontSize = probe.style.fontSize }); return fits() },
    })
    boxes.forEach((b) => { b.style.fontSize = probe.style.fontSize })
  }

  // One shared size for every suspect tile, so the board looks even.
  const gallery = app.querySelector('.gallery')
  if (gallery) {
    fitText(gallery, {
      min: 1.1 * vh,
      max: 3.4 * vh,
      fits: () => [...gallery.children].every(fitsBox),
    })
  }
}

let resizeTimer = null
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(fitAll, 150)
})
document.fonts?.ready.then(fitAll)

// --------------------------------------------------------------------------
// Being a good TV: full screen, no cursor, no screensaver
// --------------------------------------------------------------------------

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.()
  else document.documentElement.requestFullscreen?.().catch(() => {})
}

// The button label flips, and the available space changes.
document.addEventListener('fullscreenchange', () => {
  if (state.view === 'show') render()
})

// Keyboard for whoever sits at the PC: F = full screen, 1–9 = show that clue,
// space or Enter = close the clue, E = Etterforskning, B = Bevis.
// (Esc is taken by the browser in full screen.)
document.addEventListener('keydown', (e) => {
  if (state.view !== 'show' || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === 'f' || e.key === 'F') {
    toggleFullscreen()
  } else if ((e.key === 'b' || e.key === 'B') && tabsAllowed(state.data)) {
    setTab('evidence')
  } else if ((e.key === 'e' || e.key === 'E') && tabsAllowed(state.data)) {
    setTab('main')
  } else if (/^[1-9]$/.test(e.key)) {
    const clue = state.data.polaroids[Number(e.key) - 1]
    if (clue) {
      openSpotlight(clue.id)
      render()
    }
  } else if ((e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') && state.spotlightId) {
    e.preventDefault()
    closeSpotlight()
  }
})

// Hide the mouse pointer (and the two small buttons) when the mouse is idle.
let idleTimer = null
function wakeUp() {
  document.body.classList.remove('screen-idle')
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => document.body.classList.add('screen-idle'), 3000)
}
document.addEventListener('mousemove', wakeUp)
wakeUp()

// Ask the PC not to dim or sleep for the evening (Chrome/Edge support this;
// elsewhere it quietly does nothing — set the power plan to be safe).
let wakeLock = null
async function keepScreenAwake() {
  if (wakeLock || !('wakeLock' in navigator)) return
  try {
    wakeLock = await navigator.wakeLock.request('screen')
    wakeLock.addEventListener('release', () => { wakeLock = null })
  } catch {
    /* not allowed right now — fine */
  }
}
// The lock is dropped whenever the tab is hidden; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.view === 'show') keepScreenAwake()
})
