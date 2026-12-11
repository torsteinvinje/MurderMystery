// The murder mystery's central promise: the murderer's identity and the
// resolution NEVER reach a guest's browser before the host reveals.
//
// Until now that promise was enforced entirely by SQL nobody tested, in a
// schema that has kept changing around it (join_game was last rewritten in
// 00014). These are static assertions against the shipped migrations —
// cheap, always runnable, and they fail loudly if a future edit widens a
// player-facing payload.
//
// What this can and cannot do: it proves the SQL as written never selects the
// protected columns into a player payload. It does not execute Postgres, so it
// cannot prove runtime behaviour — that needs the integration suite against a
// real database.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// Normalise line endings before matching. Git can check these files out as
// CRLF on Windows, and the patterns below are written against \n — without
// this the same commit passes locally and fails in CI, or vice versa, for
// reasons that have nothing to do with the code. (.gitattributes now pins LF
// too; this is the belt to that pair of braces.)
const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n')

const schema = read('supabase-schema.sql')
const playerView = read('src/views/player.js')
const screenView = read('src/views/screen.js')

// Pull the final definition of a function out of the generated schema (later
// definitions supersede earlier ones, so the LAST one is what runs).
function lastDefinition(name) {
  const re = new RegExp(
    String.raw`^create or replace function\s+${name}\s*\([\s\S]*?^end \$\$;`,
    'gim'
  )
  let m, last = null
  while ((m = re.exec(schema)) !== null) last = m[0]
  if (!last) throw new Error(`Function ${name} not found in supabase-schema.sql`)
  return last
}

// Every RPC a guest's browser is allowed to call, with their player_token.
const PLAYER_FACING = [
  'get_my_player',
  'get_public_suspects',
  'get_public_polaroids',
  'get_my_suspicions',
  'set_suspicion',
  'join_game',
]

describe('the murderer never leaks to a player', () => {
  it.each(PLAYER_FACING)('%s does not return is_killer or resolution', (fn) => {
    const body = lastDefinition(fn)
    // The protected columns must not appear in the JSON these build. Comments
    // are stripped first so documentation mentioning them is not a false hit.
    const sqlOnly = body.replace(/--[^\n]*/g, '')
    expect(sqlOnly, `${fn} must not expose is_killer`).not.toMatch(/is_killer/)
    expect(sqlOnly, `${fn} must not expose resolution`).not.toMatch(/resolution/)
  })

  it('get_reveal is the ONLY player-facing path to the solution, and it gates on status', () => {
    const body = lastDefinition('get_reveal')
    // It must refuse unless the host has moved the game to 'revealed'.
    expect(body).toMatch(/if v_game\.status <> 'revealed' then\s*\n\s*raise exception/)
    // Only then does it read the protected data.
    expect(body).toMatch(/where s\.game_id = v_game\.id and s\.is_killer/)
    expect(body).toMatch(/'resolution', v_game\.resolution/)
  })

  // Whoever starts a party becomes its host, and the host sees the killer.
  // So a private mystery must be neither listed for, nor playable by, anyone
  // but its owner — otherwise the site link alone is enough to read the
  // solution (00027).
  it('own mysteries are listed only for the account that owns them', () => {
    const body = lastDefinition('list_mysteries').replace(/--[^\n]*/g, '')
    expect(body).toMatch(/where m\.is_builtin\s+or \(v_uid is not null and m\.owner_id = v_uid\)/)
  })

  it('a party can be started from an own mystery only by its owner', () => {
    const body = lastDefinition('create_game')
    expect(body).toMatch(
      /if not v_mystery\.is_builtin\s+and \(v_mystery\.owner_id is null or v_mystery\.owner_id is distinct from auth\.uid\(\)\) then\s*\n\s*raise exception/
    )
  })

  it('claiming a mystery needs its author key and never takes another account\'s', () => {
    const body = lastDefinition('owner_claim_mystery')
    expect(body).toMatch(/_owner_mystery\(p_owner_token\)/)
    expect(body).toMatch(/v_mystery\.owner_id <> v_uid then\s*\n\s*raise exception/)
  })

  it('the public mystery catalog leaks neither the killer nor the solution', () => {
    // list_mysteries is callable by anyone, including someone who never joined.
    const body = lastDefinition('list_mysteries').replace(/--[^\n]*/g, '')
    expect(body).not.toMatch(/resolution/)
    // It may count suspects and check readiness, but must never return which
    // suspect is the killer.
    expect(body).not.toMatch(/'is_killer'/)
  })

  it('secrets and alibis of OTHER players are never returned', () => {
    // get_public_suspects is the whole-cast list every guest sees. It must
    // carry only public fields — a suspect's private `secret` belongs solely
    // to the player holding that role, via get_my_player.
    const body = lastDefinition('get_public_suspects').replace(/--[^\n]*/g, '')
    expect(body).not.toMatch(/s\.secret/)
    expect(body).not.toMatch(/s\.alibi/)
  })

  it('the player view never reads protected columns directly', () => {
    // Belt and braces: even if a future RPC regressed, the client should not
    // be reaching for these.
    const js = playerView.replace(/\/\/[^\n]*/g, '')
    expect(js).not.toMatch(/is_killer/)
    // The client may render `resolution` — but only from get_reveal's payload,
    // which the database gates. Assert it never comes from anywhere else.
    const reveals = [...js.matchAll(/resolution/g)]
    if (reveals.length > 0) {
      expect(js).toMatch(/get_reveal/)
    }
  })
})

// The big screen (storskjerm.html) is logged in as the HOST'S account, but it
// stands in the middle of the room. It must never show more than a guest may
// see — that is the whole point of giving it its own RPC instead of reusing
// the host ones.
describe('the big screen shows only what a guest may see', () => {
  const stripComments = (sql) => sql.replace(/--[^\n]*/g, '')

  it('screen_get_game reads the solution ONLY inside a status = revealed gate', () => {
    const body = stripComments(lastDefinition('screen_get_game'))
    const gate = body.match(/if v_game\.status = 'revealed' then[\s\S]*?end if;/)
    expect(gate, 'the killer and resolution must sit behind the reveal check').not.toBeNull()
    expect(gate[0]).toMatch(/s\.is_killer/)
    expect(gate[0]).toMatch(/v_game\.resolution/)

    // Everything outside that block must be free of the protected columns.
    const outside = body.replace(gate[0], '')
    expect(outside).not.toMatch(/is_killer/)
    expect(outside).not.toMatch(/resolution/)
  })

  it('screen_get_game never returns secrets, alibis, tokens or the runbook', () => {
    const body = stripComments(lastDefinition('screen_get_game'))
    expect(body).not.toMatch(/\.secret\b/)
    expect(body).not.toMatch(/\.alibi\b/)
    expect(body).not.toMatch(/token/)
    expect(body).not.toMatch(/runbook/)
  })

  it('screen_get_game shows only evidence the host has revealed', () => {
    expect(lastDefinition('screen_get_game')).toMatch(/and pol\.revealed/)
  })

  it.each(['screen_list_my_games', 'screen_get_game', 'screen_set_vote', 'screen_set_search_vote', 'screen_set_timer'])(
    '%s requires a login and only shows games this account owns',
    (fn) => {
      const body = lastDefinition(fn)
      expect(body).toMatch(/v_uid\s+uuid := auth\.uid\(\)/)
      expect(body).toMatch(/if v_uid is null then\s*\n\s*raise exception/)
      expect(body).toMatch(/owner_id = v_uid/)
    }
  )

  it('screen_list_my_games leaks neither the solution nor a token', () => {
    const body = stripComments(lastDefinition('screen_list_my_games'))
    expect(body).not.toMatch(/resolution|is_killer|token|runbook|secret|alibi/)
  })

  it('screen_set_vote changes one vote at a time, only in the owner\'s own game', () => {
    const body = lastDefinition('screen_set_vote')
    expect(body).toMatch(/p_delta not in \(-1, 1\)/)
    expect(body).toMatch(/where id = p_suspect_id and game_id = v_game\.id/)
    // A vote count says nothing about who the killer is, and must not try to.
    expect(body.replace(/--[^\n]*/g, '')).not.toMatch(/is_killer|resolution/)
  })

  it('screen_set_search_vote changes one search vote at a time, only in the owner\'s own game', () => {
    const body = lastDefinition('screen_set_search_vote')
    expect(body).toMatch(/p_delta not in \(-1, 1\)/)
    expect(body).toMatch(/where id = p_suspect_id and game_id = v_game\.id/)
    expect(body.replace(/--[^\n]*/g, '')).not.toMatch(/is_killer|resolution/)
  })

  it('the countdown helper can only be reached through the host or screen gates', () => {
    expect(schema).toMatch(/revoke execute on function _set_timer\(uuid, text, int\) from public, anon, authenticated;/)
    expect(lastDefinition('host_set_timer')).toMatch(/_host_game\(p_host_token\)/)
    expect(lastDefinition('_set_timer').replace(/--[^\n]*/g, '')).not.toMatch(/is_killer|resolution|secret/)
  })

  it('host_link_game_to_account needs the host token and cannot take another account\'s game', () => {
    const body = lastDefinition('host_link_game_to_account')
    expect(body).toMatch(/_host_game\(p_host_token\)/)
    expect(body).toMatch(/v_game\.owner_id <> v_uid then\s*\n\s*raise exception/)
  })

  it('the screen view calls only the screen RPCs and never touches protected columns', () => {
    const js = screenView.replace(/\/\/[^\n]*/g, '')
    expect(js).not.toMatch(/is_killer/)
    expect(js).not.toMatch(/\.secret\b/)
    expect(js).not.toMatch(/\.alibi\b/)
    expect(js).not.toMatch(/host_token|loadHost/)
    const calls = new Set([...js.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]))
    expect(calls).toEqual(new Set([
      'screen_list_my_games', 'screen_get_game', 'screen_set_vote', 'screen_set_search_vote', 'screen_set_timer',
    ]))
  })
})

// Evidence photos live in a PUBLIC storage bucket (the TV and the guests'
// phones must be able to show them). What keeps that safe is in 00026: only
// logged-in accounts may write, only into their own folder, only images — and
// nobody may LIST the bucket, which is what makes the random file names of
// not-yet-revealed clues unguessable.
describe('evidence photos', () => {
  const sql = read('supabase/migrations/00026_evidence_images.sql').replace(/--[^\n]*/g, '')

  it('only logged-in accounts can upload, and only into their own folder', () => {
    expect(sql).toMatch(/create policy evidence_upload_own_folder on storage\.objects\s+for insert to authenticated/)
    expect(sql).toMatch(/\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/)
    expect(sql).not.toMatch(/to anon/)
  })

  it('the bucket can never be listed (no SELECT policy) and only takes images', () => {
    expect(sql).not.toMatch(/for select/i)
    expect(sql).toMatch(/array\['image\/jpeg', 'image\/png', 'image\/webp'\]/)
  })

  it('uploaded files get random names', () => {
    const js = read('src/lib/upload.js')
    expect(js).toMatch(/\$\{userId\}\/\$\{crypto\.randomUUID\(\)\}\.jpg/)
  })
})

describe('host-only data stays host-only', () => {
  it('host RPCs are the only ones returning is_killer', () => {
    // Enumerate every function that mentions is_killer in its body and assert
    // each is either host-authenticated, owner-authenticated, or get_reveal.
    const defs = [...schema.matchAll(
      /^create or replace function\s+(\w+)\s*\([\s\S]*?^end \$\$;/gim
    )]
    const leaky = []
    for (const [body, name] of defs.map((m) => [m[0], m[1]])) {
      const sqlOnly = body.replace(/--[^\n]*/g, '')
      // What matters is whether is_killer is RETURNED, not merely referenced.
      // Legitimate non-returning uses: copying rows between template and game
      // (create_game), and aggregating to a boolean (list_mysteries counts
      // killers to decide whether a mystery is playable — that count reveals
      // nothing about WHICH suspect it is).
      const returnsIt =
        /'is_killer'\s*,/.test(sqlOnly) ||      // a json_build_object key
        /\bis_killer\b(?=[^\n]*\bas\b)/i.test(sqlOnly) // aliased into a result
      if (!returnsIt) continue

      const isHost = /p_host_token/.test(body)
      const isOwner = /p_owner_token/.test(body)
      const isReveal = name === 'get_reveal'
      if (!isHost && !isOwner && !isReveal) leaky.push(name)
    }
    expect(leaky, `these expose is_killer without host/owner auth: ${leaky.join(', ')}`).toEqual([])
  })
})

describe('every migration is registered for tracking', () => {
  it('missing_migrations() knows about every up-migration on disk', () => {
    // If a migration is added without being listed in 00020, the "what have I
    // not run?" query silently under-reports — which is the exact class of
    // problem 00020 exists to end.
    const onDisk = readdirSync(join(root, 'supabase', 'migrations'))
      .filter((f) => f.endsWith('.sql') && !f.endsWith('_down.sql'))
      .map((f) => f.replace(/\.sql$/, ''))
      .sort()

    const tracking = read('supabase/migrations/00020_migration_tracking.sql')
    const known = [...tracking.matchAll(/'(\d{5}_[a-z_]+)'/g)].map((m) => m[1])

    const unlisted = onDisk.filter((v) => !known.includes(v))
    expect(unlisted, `not listed in 00020_migration_tracking.sql: ${unlisted.join(', ')}`).toEqual([])
  })
})
