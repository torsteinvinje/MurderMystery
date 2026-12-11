# MurderMystery

Mordmysterium til fest, som webapp. Velg (eller skriv) et mysterium, start en
fest, og la gjestene bli med fra sin egen telefon med en firetegns festkode —
med rollekort, hemmeligheter, bevis og avstemning. Verten styrer kvelden og er
den eneste som vet hvem morderen er, helt til avsløringen.

Sider:

- **`/`** — gjestene: bli med, få rolle, marker mistanke, se avsløringen
- **`/host.html`** — vertskontrollen: velg mysterium, festkode, faser, roller,
  bevis, redigering og den røde knappen
- **`/studio.html`** — verkstedet: lag egne mysterier med egne mistenkte,
  egen morder og egne bevis (alt lagres i Supabase)
- **`/konto.html`** — vertskonto: registrering, innlogging, glemt passord
- **`/storskjerm.html`** — storskjermen: vis festen på en TV, styrt fra
  vertens telefon, uten at gjestene trenger å logge inn (se eget avsnitt)
- **`/skjult.html`** — «Skjult agenda»: et **eget selskapsspill** med hemmelige
  roller, helt uavhengig av mordmysteriene (valgfritt, av som standard —
  se eget avsnitt lenger nede)

Innebygde mysterier: «Ljåmordet på grillfesten», «Giftmordet på julebordet»
og «Drapet på HR-sjefen». Norsk spillinnhold, engelsk kode. Se `CLAUDE.md`
for arbeidsreglene.

**Det fysiske er halve moroa:** hvert mysterium har en kjøreplan i
[`runbooks/`](runbooks/) med rekvisittliste, regi for dødsscenen (offeret gjør
entré og dør foran gjestene!), instruks for å iscenesette og printe fysiske
polaroider, og en tidslinje der festen fortsetter mens mysteriet pågår.
Appen er vertens saksmappe og gjestenes rollekort — kjøreplanen er regien.

## Teknologi

- [Vite](https://vitejs.dev) + vanilla JavaScript (ES modules), ren CSS
- [Supabase](https://supabase.com) — Postgres med RLS, RPC-er og Realtime
- [Netlify](https://netlify.com) — hosting, bygger automatisk fra `main`

> **Skal du sette opp alt fra bunnen av — eller overta driften?**
> Se [`docs/BUILD-AND-DEPLOY.md`](docs/BUILD-AND-DEPLOY.md): en fullstendig
> teknisk gjennomgang av bygg, database, testing, deploy til Netlify,
> feilsøking, rollback og vedlikehold, med en «bygg fra null»-sjekkliste.

## Kom i gang lokalt

1. **Installer avhengigheter** (krever Node.js 20.19+):

   ```
   npm install
   ```

2. **Sett opp databasen**: åpne Supabase-prosjektet → SQL Editor → lim inn hele
   `supabase-schema.sql` og kjør den. Fila kan trygt kjøres flere ganger, og
   oppgraderer også en database som kjørte en eldre versjon.

3. **Miljøvariabler**: kopier `.env.example` til `.env` og fyll inn prosjektets
   URL og anon-nøkkel (Supabase → Project Settings → API). Bare disse to
   offentlige verdiene skal noensinne inn i klientkoden.

4. **Start utviklingsserveren**:

   ```
   npm run dev
   ```

## Datamodellen i korte trekk

- `mysteries` + `mystery_suspects` + `mystery_polaroids` er **maler**
  (katalogen). Forfattere redigerer dem i verkstedet med en hemmelig
  `owner_token`.
- `games` + `suspects` + `polaroids` + `players` + `suspicions` er **en fest**.
  Når verten starter en fest, kopieres mysteriets innhold inn i spillet —
  vertens redigeringer underveis endrer bare festens kopi.
- Klienten leser og skriver aldri tabeller direkte: RLS er på uten policies,
  og alt går via `SECURITY DEFINER`-RPC-er som validerer tokens.

## Vertskontoer (innlogging) — Supabase Auth

Verter kan lage en konto og logge inn på `/konto.html` (registrering,
innlogging, glemt/tilbakestill passord, e-postbekreftelse, kontoside). Auth
er lagt **på toppen** av token-modellen: å være vert på en fest krever ikke
konto ennå, men når en innlogget vert lager et spill eller mysterium, knyttes
det til kontoen via `owner_id` (fase A). Håndhevet eierskap (RLS) og innlogging
som krav for verkstedet kommer i fase B.

All auth-logikk ligger sentralt i `src/lib/auth.js`. Passord, sesjoner og
bekreftelses-/gjenopprettingstokens håndteres av Supabase — aldri av appen.

### Må konfigureres i Supabase (Dashboard → Authentication)

1. **Providers → Email**: slå på «Confirm email». Sett minste passordlengde til
   minst 8 og skru på «Leaked password protection» (krever betalt plan).
2. **URL Configuration → Redirect URLs**: legg til
   `http://localhost:5173/konto.html`, `https://<ditt-netlify-domene>/konto.html`
   og (valgfritt) `https://deploy-preview-*--<site>.netlify.app/konto.html`.
   Appen sender alltid brukeren tilbake til sitt eget origin/`konto.html`.
3. **Custom SMTP**: konfigurer en ekte e-postleverandør (f.eks. Resend, Postmark,
   SendGrid). Ikke bruk Supabases innebygde test-e-post i produksjon.
4. **Email Templates** (norsk): «Bekreft e-postadressen din», «Tilbakestill
   passordet ditt», og «Bekreft endring av e-postadresse».

## Storskjerm — festen på TV-en

For fester der ingen av gjestene skal logge inn: verten styrer alt fra
telefonen, og en PC koblet til TV-en viser det hele rommet skal se.

1. Logg inn på kontoen din på telefonen, og start festen derfra (da knyttes
   den til kontoen). Startet du den uten å være innlogget: logg inn, åpne
   vertskontrollen og trykk «Koble festen til kontoen min» under Regi.
2. Logg inn på **samme konto** på PC-en og åpne `/storskjerm.html`. Velg
   festen og trykk «Fullskjerm».
3. Resten styres fra telefonen. Skjermen følger med av seg selv:

| Fase på telefonen | På TV-en |
| --- | --- |
| Velkommen | Bare tittelen (offeret lever ennå — ingen spoilere) |
| Åstedsrapporten | Åstedsrapporten, stort — les den høyt |
| Etterforskningen | De mistenkte («Dette vet alle») og bevisene så langt |
| Ransakingen | Hvem skal ransakes? Stemmene legges inn på PC-en; de tre med flest merkes «Ransakes» |
| Avstemning | Hvem er morderen? Stemmene legges inn på PC-en |
| Avsløringen | Stemmene sortert — «Sannhetens øyeblikk …» |
| Den røde knappen | Morderen, om rommet tok ham («taper») eller ikke («vinner»), og hele oppklaringen |

**Nedtelling:** under Regi på telefonen (eller med knappene på PC-en) kan du
starte en nedtelling på 60 minutter, pause den og fortsette. TV-en viser
minutter og sekunder øverst, og «Tiden er ute!» når den når null. Den lagres
i festen, så en omlasting mister ingenting.

Et bevis du avslører, fyller hele skjermen i to minutter (klikk for å lukke
før). Den som sitter ved PC-en kan trykke F for fullskjerm og 1–9 for å vise
et tidligere bevis igjen. Musepekeren skjules av seg selv, og skjermen ber
PC-en om ikke å gå i dvale (Chrome/Edge).

**Etterforskning / Bevis:** mens etterforskningen og avstemningene pågår har
toppfeltet to faner som den ved PC-en kan klikke på (eller tastene E og B).
«Bevis» viser alle bevisene som er avslørt, med bilde, tittel og kort tekst;
et nytt bevis glir inn der mens siden står oppe. Klikk et bevis for hele
teksten. Når verten bytter fase, går skjermen tilbake til fasens egen visning.

**Hemmelighold:** storskjermen er innlogget som verten, men står midt i
rommet — så den behandles som en gjest. `screen_get_game` gir bare navn,
beskrivelse og «Dette vet alle», og bare bevis som er avslørt. Hemmeligheter
og alibier vises aldri, og morderen og oppklaringen følger først med når
festen har status `revealed` (samme port som `get_reveal`). Skjermen kaller
aldri vertsfunksjonene. Stemmer og nedtelling (`screen_set_vote`,
`screen_set_search_vote`, `screen_set_timer`) røper ingenting om morderen.
Se `supabase/migrations/00025_storskjerm.sql`, `00028`, `00029` og
testene i `tests/murder-mystery-secrecy.test.js`.

## Bevisbilder — last opp rett fra telefonen

Hvert bevis har en «Last opp bilde»-knapp, både i verkstedet og i
vertskontrollen (Bevis → Rediger). Ta et bilde eller velg et fra telefonen,
så lagres det med en gang. Krever at du er logget inn på kontoen din.

Nettleseren krymper bildet til maks 1600 px og lagrer det som JPEG før
opplasting. Det sparer festnettet og fjerner skjult EXIF-data, som
GPS-posisjonen der bildet ble tatt. Bildet havner i den offentlige
lagringsbøtta `evidence` i Supabase Storage, med et tilfeldig filnavn. Bøtta
kan ikke listes, så et bilde av et bevis som ikke er avslørt kan ikke
gjettes. Se `supabase/migrations/00026_evidence_images.sql`.

## Skjult agenda — eget selskapsspill (AV som standard)

Et **frittstående spill**, ikke en del av mordmysteriet: noen deltakere er
hemmelige **Sabotører** med egne mål, resten er **Lojale** med egne oppgaver
og hint. Verten godkjenner oppdrag og styrer avstemningen; ingen blir kastet
ut automatisk — stemmene er bevis, verten bestemmer hva som skjer videre.

Spillet har sin **egen kode, egen vert og egne spillere**, og bor på
**`/skjult.html`**. Mordmysteriet er ikke involvert i det hele tatt: ingen
fest, ingen mystery, ingen rollekort derfra. Én side dekker alle tre roller —
den viser «start spill / bli med», vertskontroll eller spillerkortet, avhengig
av hva som ligger lagret på enheten.

**Slik spilles det:** en person åpner `/skjult.html`, trykker «Opprett spill»
og får en firetegns kode. De andre går til samme side, taster koden og navnet
sitt. Verten deler ut roller (manuelt eller tilfeldig), starter spillet, lager
mål til Sabotørene og oppgaver til de Lojale, godkjenner det folk melder inn,
åpner avstemning når det passer — og avslutter spillet, som er det eneste som
avslører rollene.

**Planlegg før gjestene kommer.** Verten kan fylle opptil tre *bunker* med
sabotørmål lenge før noen har tastet koden — bunke 1 går til den første
sabotøren, bunke 2 til den andre, og så videre, helt automatisk når spillet
starter. Bunkene kan redigeres, flyttes og slettes helt fram til start, og
går spillet tilbake til utkast, trekkes udelte mål tilbake til bunken sin så
neste utdeling følger den nye rollefordelingen. Et mål i en bunke har ingen
eier, og siden hver spillerspørring filtrerer på «tilhører meg», kan et
planlagt mål ikke nå noen. Oppgaver til de Lojale deles fortsatt ut underveis.

**Oppdragsoversikt.** Deltakere-fanen viser hvem som har fått oppdrag, hvem som
har fullført dem, hvem som venter på godkjenning — og, øverst, hvem som ikke har
fått noe i det hele tatt.

**Angre en avslutning.** Et avsluttet spill kan åpnes igjen. Rollene skjules
for spillerne på nytt, og «unnsluppet»-bonusene fjernes så de regnes ut på nytt
neste gang spillet avsluttes. Poeng, godkjente oppdrag og avstemninger blir
stående.

**Poeng og avstemninger.** Alle scorer, ikke bare Sabotørene:

| Kilde | Poeng |
| --- | --- |
| Fullført sabotørmål | verten setter verdien (standard 2) |
| Fullført lojal oppgave | verten setter verdien (standard 2) |
| Riktig stemme (Lojal peker på en Sabotør) | 3 |
| Unnsluppet (Sabotør, ved spillslutt) | `5 − antall stemmer mot`, aldri under 0 |
| Vertens bonus | fritt, ±50, med begrunnelse |

Verten velger **1–3 avstemningsrunder**. En runde kan ikke åpnes mens et
publisert sabotørmål fortsatt er uavgjort — bevisene skal være inne før noen
peker. Spillere kan skrive en kort **begrunnelse** med stemmen; den er skjult
til runden avsløres, og da leses den høyt. Ved spillslutt viser
avsløringsskjermen lagresultatet, hva Sabotørene faktisk holdt på med, og
kveldens sabotør og etterforsker.

**Av som standard, overalt, på to nivåer:**

1. Klient: `VITE_SABOTEUR_GAME_ENABLED=true` i `.env` (bygges inn — se
   `.env.example`). Uten den vises ingen meny-lenke, og `/skjult.html` viser
   bare en kort «ikke slått på»-melding.
2. Database (den reelle sperren): tabellen `app_feature_flags`, rad
   `SABOTEUR_GAME_ENABLED`. Hver eneste RPC sjekker denne raden som sin aller
   første setning, uavhengig av klientflagget — et gjettet API-kall kan altså
   aldri slå på eller utnytte funksjonen.

**For å prøve det:** kjør migrasjonen `00011_saboteur_standalone.sql` (eller
hele `supabase-schema.sql`), så
`update app_feature_flags set enabled = true where key = 'SABOTEUR_GAME_ENABLED';`
i SQL Editor, og sett `VITE_SABOTEUR_GAME_ENABLED=true` (lokalt i `.env`, i
produksjon som miljøvariabel i Netlify + ny deploy, siden klientflagget bakes
inn ved bygging).

**For å skru det av igjen:** sett `enabled = false` på raden over — virker
øyeblikkelig, ingen redeploy nødvendig, og alle data beholdes. For å fjerne
det fra databasen helt: `00011_saboteur_standalone_down.sql`. Verken den eller
opp-migrasjonen rører noen gang games/players/suspects/polaroids/mysteries/profiles.

**Tester:** `npm test` (Vitest, lagt til kun for dette spillet). To testfiler
er alltid kjørbare uten database (flagg-standardverdi + statiske sikkerhets-
og «er den frittstående?»-sjekker mot selve migrasjonsfila); en tredje
(`tests/saboteur.integration.test.js`) kjører ekte RPC-kall mot en
Supabase-testdatabase og hopper over seg selv med synlig begrunnelse hvis
`SUPABASE_TEST_URL`/`SUPABASE_TEST_ANON_KEY` ikke er satt — pek den **aldri**
mot produksjonsdatabasen.

## Deploy

Produksjon kommer **kun** fra `main`: commit → push → Netlify bygger og
publiserer automatisk. Aldri deploy manuelt. Husk å sette `VITE_SUPABASE_URL`
og `VITE_SUPABASE_ANON_KEY` som miljøvariabler i Netlify-innstillingene.
`netlify.toml` setter også noen trygge sikkerhetshoder (en full CSP kommer i
auth-fase B).

## Sikkerhet (kortversjonen)

- Morderens identitet (`is_killer`) og oppklaringen (`resolution`) forlater
  aldri databasen til en spiller før verten avslører — eneste vei ut er RPC-en
  `get_reveal`, som krever spillstatus `revealed`.
- Katalogen (`list_mysteries`) røper aldri morder, hemmeligheter eller løsning;
  forfatterinnhold krever `owner_token`.
- Service-role-nøkkelen skal aldri i repoet eller klienten. `.env` er gitignorert.
