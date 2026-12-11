// The phases of the party, in order. `id` is what games.phase stores.
// `player` is the hint shown on guests' phones; `script` is the host's stage
// direction shown only in the host view; `screen` is the one-liner the big
// screen (storskjerm.html) shows to the whole room — so it never mentions
// phones or the app, which nobody in the room may be using.
//
// The phases work both for parties where guests join on their phones (role
// cards, magnifier votes) and for big-screen parties where nobody logs in and
// the host runs everything (votes are entered on the big-screen PC).
export const PHASES = [
  {
    id: 'velkommen',
    label: 'Velkommen',
    player: 'Finn deg noe å drikke og hold deg i nærheten — verten tar snart ordet.',
    script: 'Ønsk gjestene velkommen. Storskjermen viser bare tittelen — ingen spoilere før liket er funnet. (Bruker gjestene telefon: be alle bli med i appen nå.)',
    // Guests are still arriving and nobody has died yet — no spoilers here.
    screen: 'Finn deg noe å drikke — verten tar snart ordet.',
  },
  {
    id: 'roller',
    label: 'Åstedsrapporten',
    player: 'Et lik er funnet. Les åstedsrapporten — og rollekortet ditt hvis du har fått et. Ikke vis hemmeligheten din til noen!',
    script: 'Liket er funnet. Storskjermen viser åstedsrapporten — les den høyt. (Bruker gjestene telefon: del ut roller under «Spillere».)',
    screen: 'Et lik er funnet. Ingen forlater rommet.',
  },
  {
    id: 'mingling',
    label: 'Etterforskningen',
    player: 'Etterforskningen er i gang! Forhør de andre gjestene. Du må svare på spørsmål, men du velger selv hvor mye du røper — bare ikke lyv om det som står under «Dette vet alle».',
    script: 'Storskjermen viser de mistenkte og motivene deres. Start nedtellingen under. Avslør bevisene ett og ett under «Bevis», i takt med kjøreplanen — og les dem høyt.',
    screen: 'Etterforskningen er i gang. Forhør hverandre — morderen er i dette rommet.',
  },
  {
    // Big-screen parties: before the final vote, the room picks three people
    // to search. Votes are entered on the big-screen PC (search_votes).
    id: 'ransaking',
    label: 'Ransakingen',
    player: 'Hvem skal ransakes? De tre med flest stemmer blir ransaket: kroppen, alt de bærer på og jakka.',
    script: 'Alle sier hvem de vil ransake. Legg inn stemmene på storskjerm-PC-en med + og − — de tre med flest blir merket. Likt om siste plass? Omstemming ved håndsopprekning mellom dem, og juster stemmene. Ransak dem — kroppen, alt de bærer på (lommebok o.l.) og jakka — og avslør det dere finner under «Bevis».',
    screen: 'Hvem skal ransakes? De tre med flest blir ransaket.',
  },
  {
    id: 'avstemning',
    label: 'Avstemning',
    player: 'Siste sjanse! Sett tre luper på den du tror er morderen — det teller som stemmen din.',
    script: 'Alle sier hvem de tror er morderen, og hvorfor. Legg inn stemmene på storskjerm-PC-en med + og −. (Bruker gjestene telefon: be dem sette tre luper i appen.)',
    screen: 'Hvem er morderen? Stem nå.',
  },
  {
    id: 'avsloring',
    label: 'Avsløringen',
    player: 'Sannhetens øyeblikk …',
    script: 'Storskjermen viser hvordan rommet stemte. Når dere er klare: trykk på den røde knappen, og les oppklaringen høyt — med innlevelse.',
    screen: 'Sannhetens øyeblikk …',
  },
]

// Phases that used to exist. A party saved in one of them is shown as the
// phase that replaced it, instead of falling back to «Velkommen».
const RETIRED = { ledetraader: 'mingling', forhor: 'mingling' }

export function phaseIndex(id) {
  const i = PHASES.findIndex((p) => p.id === (RETIRED[id] ?? id))
  return i === -1 ? 0 : i
}

export function phaseLabel(id) {
  const p = PHASES.find((p) => p.id === (RETIRED[id] ?? id))
  return p ? p.label : id
}
