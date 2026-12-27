#!/usr/bin/env python3
"""Build the table of Apple's artist numbers, which finds long lists of songs quickly.

Apple's song search turns visitors away after a handful of searches, but it
answers "the best-known songs of these artists" for many artists in one request.
For that their numbers have to be known. They come from two places:

  * Wikidata (https://www.wikidata.org), where property P2850 is an artist's
    number at Apple. Its data is free to use (CC0). Some have none there, but an
    album with a number (P2281), and Apple says who made that.
  * Apple's own service, for the many DJs and producers Wikidata has no number
    for: the sets that DJs have published name everybody who is played in them,
    and so do the compilations of dance labels. The best known who are still
    missing are searched for by name, and the lists of dance artists name the
    people they made records with. One request at a time, with pauses, which is
    what Apple asks for.

Usage:
    python3 scripts/build_artists.py path/to/work-folder [minutes for Apple's service]

Everything fetched is kept in the work folder, so it can be stopped and started
again. Writes src/data/artists.json.
"""
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict, deque
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "src" / "data"
OUT = DATA / "artists.json"
AGENT = "artist-number-table/1.0 (one-off build script)"
# Artists whose lists are asked for in one request, and how many songs of each.
AT_ONCE = 10
SONGS = 100
PAUSE = 3
DANCE = re.compile(r"dance|house|electro|techno|trance|garage|dubstep|jungle|drum|bass|breakbeat|disco|afro|amapiano|ambient|downtempo|club", re.I)
# Who is kept, so that a phone does not have to load more than half a clip: people with an article in this many
# Wikipedias, their other names if there are this many, and people who came up this often at Apple. Whoever makes
# dance music is kept when they came up at all.
ARTICLES = 5
ARTICLES_OTHER_NAME = 12
OFTEN = 2
# What to look for compilations of: labels and series, kinds of music, and what everybody knows.
COMPILATIONS = """
Drumcode|Defected Ibiza|Toolroom|Anjunadeep|Kompakt Total|Hospital Records|Fabric presents|Ministry of Sound|Now That's What I Call Music
Ostgut Ton|Innervisions|Afterlife|Diynamic|Crosstown Rebels|Hot Creations|Dirtybird|Get Physical|Poker Flat|Cocoon Compilation|Bedrock
Global Underground|Balance presents|DJ-Kicks|Late Night Tales|Hed Kandi|Glitterbox|Armada|Anjunabeats|Spinnin Records|Monstercat|Mad Decent
UKF|RAM Records|Shogun Audio|Critical Music|Metalheadz|V Recordings|Tempa|Hyperdub|Ninja Tune|Warp|Hotflush|R&S Records|Tresor|Soma Records
Rekids|Clone Records|Delsin|Rush Hour|Dekmantel|Running Back|Permanent Vacation|Eskimo Recordings|Cafe del Mar|Buddha Bar|Nervous Records
Strictly Rhythm|King Street Sounds|Trax Records|DJ International|Planet E|Mote-Evolver|Stil vor Talent|Katermukke|All Day I Dream|Soulection
Truesoul|Terminal M|Kittin techno|Octopus Recordings|Second State|Suara|Knee Deep In Sound|Solid Grooves|Repopulate Mars|Elrow|Catch & Release
Mobilee|Moon Harbour|Desolat|Watergate|Bpitch Control|Life and Death|Ellum|TAU|Siamese|Lost & Found|Sudbeat|Hope Recordings|Einmusik
MoBlack|Madorasa|Afro house|Amapiano|Gqom|Tech house|Deep house|Melodic techno|Progressive house|Hard techno|Minimal techno|Acid techno|Techno 2024
House music 2024|Ibiza 2023|ADE sampler|Miami sampler|Winter Music Conference|Organic house|Indie dance|Nu disco|Disco house|French house
Chicago house|Detroit techno|Lo-fi house|UK garage|Speed garage|Bassline|Dubstep|Drum and bass|Liquid drum & bass|Jungle|Breakbeat|Electro house
Psytrance|Trance 2023|Hardstyle|Hardcore|Trap|Future bass|Synthwave|Downtempo|Trip hop|Ambient techno|Balearic|Italo disco|Boogie|Funk classics
Soul classics|Old school hip hop|R&B hits|90s dance hits|2000s dance hits|80s hits|70s hits|Rock classics|Grammy nominees|Brit Awards|Pop hits 2023
Reggaeton|Latin hits|Dembow|Baile funk|Afrobeats|Dancehall|Reggae classics|K-pop|French rap|German rap|UK rap|Grime|Drill|Workout hits|Soundtrack
"""
# Of the compilations found for each of them, this many are read, those by various artists first.
READ = 20
# Albums that are a DJ's set, and how many of each DJ's are read.
SET = re.compile(r"\bDJ mix\b|\bmixed\b|\bDJ[ -]*kicks\b|\bboiler room\b|\bfabric|\bessential mix\b|\bglobal underground\b|\bbalance\b", re.I)
SETS = 8
# People who are played in clubs and whom this table must not be without. Those who turn up nowhere else are searched for by name.
DJS = """
Fisher|Chris Lake|Dom Dolla|John Summit|Mau P|James Hype|Vintage Culture|Meduza|Gorgon City|Camelphat|Solardo|Michael Bibi|Hot Since 82|Jamie Jones
Lee Foss|MK|Duke Dumont|Claptone|Purple Disco Machine|Dombresky|Tchami|Malaa|AC Slater|Chris Lorenzo|Noizu|Wax Motif|Sonny Fodera|Patrick Topping
Eli Brown|Biscits|Cloonee|Westend|Matroda|Walker & Royce|Claude VonStroke|Green Velvet|Justin Martin|Shiba San|Will Clarke|Nic Fanciulli|Joris Voorn
Kolsch|Solomun|Dixon|Ame|Tale Of Us|Mathame|Anyma|Massano|Kevin de Vries|Adriatique|Mind Against|Maceo Plex|Stephan Bodzin|Boris Brejcha|Ben Bohmer
Lane 8|Yotto|Tinlicker|Nora En Pure|Eli & Fur|Above & Beyond|Marsh|Jody Wisternoff|Guy J|Hernan Cattaneo|Sasha|John Digweed|Nick Warren|Eelke Kleijn
Kasablanca|Rufus Du Sol|Bob Moses|Monolink|WhoMadeWho|Rampa|&ME|Adam Port|Keinemusik|Black Coffee|Themba|Shimza|Da Capo|Culoe De Song|Kabza De Small
DJ Maphorisa|Major League Djz|Uncle Waffles|Tyler ICU|Caiiro|Enoo Napa|Floyd Lavine|Hyenah|Adam Beyer|Amelie Lens|Charlotte de Witte
Enrico Sangiuliano|Bart Skils|Layton Giordani|Reinier Zonneveld|I Hate Models|Kobosil|Dax J|Nina Kraviz|Marcel Dettmann|Ben Klock|Len Faki|Rodhad
Jeff Mills|Richie Hawtin|Plastikman|Carl Cox|Carl Craig|Derrick May|Kevin Saunderson|Robert Hood|Surgeon|Regis|Blawan|Paula Temple|Rebekah|SPFDJ
Sara Landry|Nico Moreno|Klangkuenstler|Trym|999999999|Alignment|FJAAK|Modeselektor|Moderat|Apparat|Paul Kalkbrenner|Fritz Kalkbrenner|Ellen Allien
Ricardo Villalobos|Zip|Raresh|Rhadoo|Petre Inspirescu|Luciano|Loco Dice|Marco Carola|Joseph Capriati|Ilario Alicante|Seth Troxler
The Martinez Brothers|Peggy Gou|Honey Dijon|DJ Koze|Four Tet|Floating Points|Caribou|Daphni|Jamie xx|Bicep|Overmono|Joy Orbison|Ben UFO|Pearson Sound
Pangaea|Objekt|Batu|Skee Mask|Djrum|Leon Vynehall|Mall Grab|DJ Seinfeld|Ross From Friends|DJ Boring|Baltra|Folamour|Palms Trax|Hunee|Antal
Motor City Drum Ensemble|Jeremy Underground|Theo Parrish|Moodymann|Kerri Chandler|Larry Heard|Mr. Fingers|Frankie Knuckles|Marshall Jefferson
Todd Terry|Masters At Work|Louie Vega|Kenny Dope|Armand Van Helden|Roger Sanchez|Erick Morillo|David Morales|Danny Tenaglia|Junior Vasquez
Derrick Carter|Mark Farina|DJ Sneak|Cajmere|Paul Johnson|DJ Deeon|Fred again..|Skrillex|Diplo|Major Lazer|Flume|What So Not|RL Grime|Baauer
Hudson Mohawke|Lunice|Rustie|Cashmere Cat|Kaytranada|Channel Tres|Sango|Disclosure|Gorillaz|SG Lewis|Tourist|Mura Masa|TOKiMONSTA|Flying Lotus|Bonobo
Jon Hopkins|Rival Consoles|Kiasmos|Max Cooper|Nils Frahm|Daft Punk|Justice|Cassius|Breakbot|Kavinsky|SebastiAn|Mr. Oizo|Boys Noize|Digitalism|Vitalic
Gesaffelstein|Brodinski|The Chemical Brothers|The Prodigy|Fatboy Slim|Basement Jaxx|Groove Armada|Underworld|Orbital|Leftfield|Faithless|Moby
Aphex Twin|Squarepusher|Autechre|Burial|Kode9|Skream|Benga|Digital Mystikz|Mala|Coki|Loefah|Truth|Excision|Subtronics|Wooli|SVDDEN DEATH|Zomboy
Knife Party|Pendulum|Chase & Status|Sub Focus|Wilkinson|Netsky|Dimension|Culture Shock|1991|Hedex|Bou|Kanine|Sota|Nia Archives|Shy FX|Goldie|LTJ Bukem
Roni Size|Andy C|Noisia|Mefjus|Camo & Krooked|High Contrast|London Elektricity|Logistics|Nu:Tone|Calibre|Marcus Intalex|S.P.Y|Alix Perez|dBridge
Ivy Lab|Break|Dillinja|Photek|DJ Hype|DJ Marky|Sammy Virji|Interplanetary Criminal|Conducta|MJ Cole|Artful Dodger|Todd Edwards|DJ EZ|Zed Bias|El-B
Wookie|Preditah|Flava D|Royal-T|Salute|Barry Can't Swim|Kettama|Effy|Ewan McVicar|Prospa|Hannah Laing|Ki/Ki|Patrick Mason|Marlon Hoffstadt
DJ Heartstring|Malugi|Young Marco|Armin van Buuren|Tiesto|Paul van Dyk|Ferry Corsten|Gareth Emery|Aly & Fila|Cosmic Gate|ATB|Markus Schulz
Paul Oakenfold|Sander van Doorn|Vini Vici|Infected Mushroom|Astrix|Ace Ventura|Liquid Soul|Eric Prydz|Pryda|Cirez D|deadmau5|Kaskade|Axwell
Steve Angello|Sebastian Ingrosso|Swedish House Mafia|Alesso|Avicii|Martin Garrix|Hardwell|Dimitri Vegas & Like Mike|Afrojack|Nicky Romero|David Guetta
Calvin Harris|Tiësto|Don Diablo|Oliver Heldens|Tujamo|Galantis|Zedd|Porter Robinson|Madeon|Illenium|Seven Lions|Slander|Gryffin|Kygo|Robin Schulz
Felix Jaehn|Lost Frequencies|Alok|Joel Corry|Jax Jones|Riton|Sigala|Jonas Blue|Todd Terje|Lindstrom|Prins Thomas|Dimitri From Paris|Joey Negro
Dave Lee|Horse Meat Disco|Late Nite Tuff Guy|Yuksek|Myd|Polo & Pan|L'Imperatrice|Parcels|Roosevelt|Tensnake|Aeroplane|The Magician|Satin Jackets
Poolside|Cerrone|Giorgio Moroder|Stardust|Modjo|Alan Braxe|Fred Falke|Etienne de Crecy|Bob Sinclar|Martin Solveig|Laurent Garnier|Agoria|Rone|Worakls
N'to|Joachim Pastor|Fakear|Petit Biscuit|DJ Premier|J Dilla|Madlib|DJ Shadow|Cut Chemist|A-Trak|DJ Jazzy Jeff|Metro Boomin|Kendrick Lamar|Drake
Travis Scott|Burna Boy|Wizkid|Rema|Asake|Bad Bunny|J Balvin|Rosalia|Tainy|DJ Snake|Tyga|Sean Paul|Dua Lipa|Beyonce|Robyn|Kylie Minogue|Charli XCX
The Weeknd|Billie Eilish|Fleetwood Mac|Miley Cyrus|Sade|Marvin Gaye|Stevie Wonder|Chic|Donna Summer|Sister Sledge|New Order|Depeche Mode|Talking Heads
Kraftwerk|LCD Soundsystem|Hot Chip|Jungle|Franky Wah|Ben Hemsley|KH|Romy|HAAi|Logic1000|Sofia Kourtesis|DJ Tennis|Carlita|Bedouin|Acid Pauli
Nicola Cruz|Satori|Be Svendsen|Oliver Koletzki|Stimming|Christian Loffler|Recondite|Robag Wruhme|Isolee|DJ Harvey|Gerd Janson|Red Axes|Moscoman|Curses
Roman Flugel|Tiga|Erol Alkan|2manydjs|Soulwax|Miss Kittin|The Hacker|Felix da Housecat|Dave Clarke|Slam|Funk D'Void|Christian Smith|Umek|Chris Liebing
Speedy J|Luke Slater|Planetary Assault Systems|James Ruskin|Oscar Mulero|Reeko|DVS1|Function|Donato Dozzy|Anthony Parasole|Truncate|Developer
Setaoc Mass|Chlar|Quelza|Rene Wise|Ignez|Stef Mendesidis|Hector Oaks|Hadone|Anetha|VTSS|Schacke|Nene H|Dj Gigola|KUKO
Stardust|Modjo|Robin S|Crystal Waters|Corona|Room 5|Adeva|Ten City|Larry Heard|Eliza Rose|Interplanetary Criminal|Chris Stussy|Joshwa|Max Dean
Luke Dean|Azzecca|Ahmed Spins|Mita Gami|Rivo|Omnya|Korolova|Brina Knauss|Andromedik|SOTA|Goddard.|Venbee|Mozey|Skepsis|Mersiv|Tape B|Daily Bread
CloZee|Detroit Swindle|Soichi Terada|Park Hye Jin|Pomo|Jafunk|Dabeull|The Reflex|Klangkarussell|Synapson|Redlight|Folamour|Bou|Ely Oaks
"""


# Letters of their own that people without the keyboard for them write as others, as in src/lib/plain.ts.
WRITTEN = str.maketrans({"ø": "o", "æ": "ae", "œ": "oe", "ß": "ss", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ı": "i"})


def plain(text):
    """The same as `nameKey` in src/lib/match.ts: lower case, no accents, single spaces."""
    text = unicodedata.normalize("NFD", text.lower().replace("$", "s"))
    text = re.sub("[\u0300-\u036f]", "", text).translate(WRITTEN)
    text = re.sub("['’`´]", "", text).replace("&", " and ")
    # Letters, the signs that belong to them, and numbers.
    return " ".join("".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in text).split())


def fetch(url, tries=4, pause=10):
    for n in range(tries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "application/json"})
            with urllib.request.urlopen(request, timeout=90) as answer:
                return json.loads(answer.read().decode("utf-8"))
        except (OSError, ValueError, urllib.error.HTTPError) as err:
            print("  again after", type(err).__name__, str(err)[:80], file=sys.stderr, flush=True)
            time.sleep(pause * (n + 1))
    return None


def from_wikidata(work):
    """Everybody with a number: names, other names, and in how many Wikipedias they have an article."""
    path = work / "wikidata.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    found = {"ids": [], "labels": [], "aliases": []}
    for digit in "0123456789":
        # In ten parts, because all at once takes longer than the service allows.
        some = 'hint:Query hint:optimizer "None" . ?item wdt:P2850 ?id . FILTER(STRENDS(?id,"%s")) ' % digit
        for name, query in {
            "ids": "SELECT ?item ?id ?links WHERE { %s ?item wikibase:sitelinks ?links . }",
            "labels": 'SELECT ?item ?name (LANG(?name) AS ?l) WHERE { %s ?item rdfs:label ?name . FILTER(LANG(?name) IN ("en","mul")) }',
            "aliases": 'SELECT ?item ?name WHERE { %s ?item skos:altLabel ?name . FILTER(LANG(?name) IN ("en","mul")) }',
        }.items():
            answer = fetch("https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": query % some, "format": "json"}))
            if answer is None:
                sys.exit("Wikidata did not answer")
            found[name] += [{k: v["value"] for k, v in row.items()} for row in answer["results"]["bindings"]]
            time.sleep(1)
        print("Wikidata, part", digit, len(found["ids"]), "numbers", flush=True)
    path.write_text(json.dumps(found), encoding="utf-8")
    return found


def from_albums(work):
    """People without a number who made an album that has one: who made it is asked at Apple. One album each will do."""
    path = work / "albums.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    query = (
        "SELECT ?p (SAMPLE(?id) AS ?album) (SAMPLE(?links) AS ?n) WHERE { ?a wdt:P2281 ?id ; wdt:P175 ?p . "
        "?p wikibase:sitelinks ?links . FILTER NOT EXISTS { ?p wdt:P2850 ?x } } GROUP BY ?p"
    )
    answer = fetch("https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": query, "format": "json"}), pause=65)
    if answer is None:
        sys.exit("Wikidata did not answer")
    rows = answer["results"]["bindings"]
    # A few entries hold a whole address. Apple turns down a request with one of those in it.
    articles = {r["album"]["value"]: int(r["n"]["value"]) for r in rows if re.fullmatch(r"\d{5,11}", r["album"]["value"])}
    found, albums = {}, list(articles)
    for i in range(0, len(albums), 150):
        for row in lookup(id=",".join(albums[i : i + 150])):
            if row.get("artistId") and row.get("artistName"):
                links = articles.get(str(row.get("collectionId")), 0)
                found[str(row["artistId"])] = [row["artistName"], row.get("primaryGenreName", ""), links]
    print(len(albums), "albums by people without a number,", len(found), "of them found at Apple", flush=True)
    path.write_text(json.dumps(found), encoding="utf-8")
    return found


def lookup(**query):
    answer = fetch("https://itunes.apple.com/lookup?" + urllib.parse.urlencode({**query, "country": "US"}, safe=","))
    time.sleep(PAUSE)
    return (answer or {}).get("results", [])


def search(tries=6, **query):
    """None when it was turned away, which half of all searches are at first."""
    answer = fetch("https://itunes.apple.com/search?" + urllib.parse.urlencode({**query, "country": "US"}), tries)
    time.sleep(PAUSE)
    return None if answer is None else answer.get("results", [])


def find_names(state, nameless, seen, end, save):
    """A refusal says nothing about the name, so it is asked for again when all the others have had their turn."""
    named = {plain(name) for name, _ in state["artists"].values()}
    waiting = deque(n for n in nameless if n not in state["searched"] and plain(n) not in named)
    print(len(waiting), "names to search for", flush=True)
    while waiting and time.time() < end:
        name = waiting.popleft()
        found = search(tries=1, term=name, entity="musicArtist", limit=10)
        if found is None:
            waiting.append(name)
            continue
        state["searched"].append(name)
        for row in found:
            if row.get("artistId") and plain(row.get("artistName", "")) == plain(name):
                number = str(row["artistId"])
                state["artists"][number] = [row["artistName"], row.get("primaryGenreName", "")]
                seen[number] = max(seen[number], OFTEN)
                break
        save()
        print(f"{name}: {'found' if plain(name) in {plain(r.get('artistName', '')) for r in found} else 'not there'}, {len(waiting)} to go", flush=True)


def from_apple(work, seeds, djs, number_of, wanted, minutes):
    """
    First come the sets of `djs`, a list of names. Then those of `wanted`, names too, are searched for that have no
    number, or somebody else's. Then come the compilations, and the people who made records with the seeds and with
    those on the compilations, the most connected first.
    """
    path = work / "apple.json"
    state = {"listed": [], "seen": {}, "genres": {}, "artists": {}, "terms": [], "albums": [], "searched": [], "played": []}
    if path.exists():
        state.update(json.loads(path.read_text(encoding="utf-8")))
    listed = set(state["listed"])
    albums = set(state["albums"])
    seen = Counter(state["seen"])
    genres = defaultdict(Counter, {k: Counter(v) for k, v in state["genres"].items()})

    def save():
        now = {**state, "listed": sorted(listed), "albums": sorted(albums), "seen": seen, "genres": genres}
        path.write_text(json.dumps(now), encoding="utf-8")

    def read_albums(numbers):
        """Everybody who is on these albums."""
        for i in range(0, len(numbers), AT_ONCE):
            on_it = set()
            for row in lookup(id=",".join(numbers[i : i + AT_ONCE]), entity="song", limit=200):
                if row.get("kind") == "song" and row.get("artistId"):
                    number = str(row["artistId"])
                    on_it.add((row.get("collectionId"), number))
                    genres[number][row.get("primaryGenreName", "")] += 1
            for _, number in on_it:
                seen[number] += 1
        albums.update(numbers)

    def ask_names(numbers):
        """What they are called when they are not in company."""
        unnamed = [n for n in dict.fromkeys(numbers) if n not in state["artists"]]
        for i in range(0, len(unnamed), 150):
            for row in lookup(id=",".join(unnamed[i : i + 150])):
                if row.get("wrapperType") == "artist":
                    state["artists"][str(row["artistId"])] = [row.get("artistName", ""), row.get("primaryGenreName", "")]
            save()
        print(len(unnamed), "names asked for", flush=True)

    def read_sets(end):
        """A set says by whom everything in it is. DJs who are found that way have sets of their own."""
        while time.time() < end:
            called = {plain(name): number for number, (name, _) in state["artists"].items()}
            some = [n for name in djs if (n := number_of(name) or called.get(plain(name))) and n not in state["played"]][:AT_ONCE]
            if not some:
                break
            sets = defaultdict(list)
            for row in lookup(id=",".join(some), entity="album", limit=200):
                if row.get("trackCount", 0) >= 8 and SET.search(row.get("collectionName", "")) and str(row["collectionId"]) not in albums:
                    sets[row.get("artistId")].append(str(row["collectionId"]))
            read_albums([album for theirs in sets.values() for album in theirs[:SETS]])
            state["played"] += some
            save()
            print(f"{len(state['played'])} DJs, {len(albums)} albums, {len(seen)} people named in all", flush=True)
            if len(some) < AT_ONCE or len(state["played"]) % 100 == 0:
                ask_names(seen)

    # A quarter of the time each for the sets and the names, and half of it for everything else.
    read_sets(time.time() + minutes * 60 / 4)
    # Wikidata has the number of "Modjo Band" for Modjo.
    ask_names(n for name in wanted if (n := number_of(name)))
    nameless = [n for n in wanted if plain(state["artists"].get(number_of(n), [""])[0]) != plain(n)]
    find_names(state, nameless, seen, time.time() + minutes * 60 / 4, save)
    end = time.time() + minutes * 60 / 2
    for term in [t.strip() for t in re.split(r"[|\n]", COMPILATIONS) if t.strip()]:
        if term in state["terms"] or time.time() > end:
            continue
        found = search(term=term, entity="album", limit=200)
        if found is None:
            print(f"no answer for {term}", flush=True)
            continue
        # A whole compilation, not a single by one person or a mix that is sold as one long track.
        some = [a for a in found if a.get("trackCount", 0) >= 8 and str(a.get("collectionId")) not in albums]
        some.sort(key=lambda a: a.get("artistName") != "Various Artists")
        numbers = [str(a["collectionId"]) for a in some[:READ]]
        read_albums(numbers)
        state["terms"].append(term)
        save()
        print(f"{term}: {len(numbers)} compilations, {len(seen)} people named in all", flush=True)

    def worth(number):
        kinds = genres[number]
        dance = sum(n for g, n in kinds.items() if DANCE.search(g)) / max(1, sum(kinds.values()))
        return seen[number] * (0.2 + dance)

    while time.time() < end:
        line = [s for s in seeds if s not in listed]
        # Seeds and newcomers take turns, so that neither has to wait for the other.
        newcomers = sorted((n for n in seen if n not in listed and worth(n) >= 1.5), key=worth, reverse=True)
        some = (line[: AT_ONCE // 2] + newcomers + line[AT_ONCE // 2 :])[:AT_ONCE]
        if not some:
            break
        owner, credits = None, set()
        for row in lookup(id=",".join(some), entity="song", limit=SONGS):
            if row.get("wrapperType") == "artist":
                owner = str(row["artistId"])
                state["artists"][owner] = [row.get("artistName", ""), row.get("primaryGenreName", "")]
            elif row.get("kind") == "song" and row.get("artistId"):
                other = str(row["artistId"])
                genres[other][row.get("primaryGenreName", "")] += 1
                if other != owner:
                    credits.add((owner, other))
        for _, other in credits:
            seen[other] += 1
        listed.update(some)
        save()
        print(f"{len(listed)} lists read, {len(seen)} people named in them, {len(newcomers)} worth a look", flush=True)

    ask_names(seen)
    dances = lambda n: any(DANCE.search(g) for g in (state["artists"][n][1], *genres[n]))
    return {n: (state["artists"][n][0], seen[n], dances(n)) for n in state["artists"]}


def main():
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    work = Path(sys.argv[1])
    work.mkdir(parents=True, exist_ok=True)
    minutes = float(sys.argv[2]) if len(sys.argv) == 3 else 30

    wiki = from_wikidata(work)
    links, numbers = {}, defaultdict(list)
    for row in wiki["ids"]:
        # A few entries hold something else than a number.
        if row["id"].isdigit() and row["id"] not in numbers[row["item"]]:
            links[row["item"]] = int(row["links"])
            numbers[row["item"]].append(row["id"])
    # For each name: who is called that, the ones whose main name it is first, then the better known.
    known = defaultdict(dict)
    for sort, rank in (("labels", 2), ("aliases", 0)):
        for row in wiki[sort]:
            if row["item"] in links:
                known[plain(row["name"])].setdefault(row["item"], (rank, links[row["item"]]))

    def number_of(name):
        who = known.get(plain(name))
        return numbers[max(who, key=who.get)][0] if who else None

    songs = json.loads((DATA / "lookup.json").read_text(encoding="utf-8"))["songs"]
    catalog = json.loads((DATA / "catalog.json").read_text(encoding="utf-8"))
    dance = catalog["genres"].index("edm")
    seeds = list(dict.fromkeys(n for s in sorted(catalog["songs"], key=lambda s: s[7] != dance) if (n := number_of(s[1]))))
    print(len(seeds), "artists to begin with, those of dance music first", flush=True)
    # The ones people play, then whoever is named first in the song table, the best known first.
    first = [re.split(r", | & | feat\.? | x | with ", s[1])[0] for s in sorted(songs, key=lambda s: -s[6])]
    djs = [n.strip() for n in re.split(r"[|\n]", DJS) if n.strip()]
    apple = from_apple(work, seeds, djs, number_of, list(dict.fromkeys(djs + first[:4000])), minutes)

    wanted = {plain(s[1]) for s in songs}
    table = defaultdict(list)
    by_name = defaultdict(list)
    for number, (name, times, dances) in apple.items():
        if name and plain(name) != "various artists" and (times >= (1 if dances else OFTEN) or plain(name) in wanted):
            by_name[plain(name)].append((times, number))
    for number, (name, genre, articles) in from_albums(work).items():
        if plain(name) != "various artists" and (articles >= ARTICLES or DANCE.search(genre) or plain(name) in wanted):
            by_name[plain(name)].append((1, number))
    for name in set(known) | set(by_name):
        if not name or len(name) > 60:
            continue
        who = known.get(name, {})
        best = max(who, key=who.get) if who else None
        # Mau P used to be Maurice West, but at Apple they are two.
        if best and by_name.get(name) and plain(apple.get(numbers[best][0], [name])[0]) != name:
            best = None
        # Whom few encyclopedias know is hardly in anybody's set, unless the song table has them.
        if best and (who[best][1] >= (ARTICLES if who[best][0] else ARTICLES_OTHER_NAME) or name in wanted):
            table[name].append((numbers[best][0], who[best]))
        for times, number in sorted(by_name.get(name, []), reverse=True)[:1]:
            if number not in [n for n, _ in table[name]]:
                table[name].append((number, (1, times)))
    rows = {name: [n for n, _ in sorted(found, key=lambda f: -f[1][1])][:2] for name, found in table.items() if found}
    write(rows)


def write(rows):
    """Names in one string and numbers in another: half the size of a list of pairs, and quick to read."""
    names = sorted(rows)
    data = {
        "source": "Wikidata, property P2850 (CC0), and Apple's iTunes lookup",
        "names": "\n".join(names),
        "numbers": " ".join(".".join(base36(int(n)) for n in rows[name]) for name in names),
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(names)} names → {OUT} ({OUT.stat().st_size / 1024:.0f} KB)")


def base36(n):
    digits = ""
    while n:
        n, r = divmod(n, 36)
        digits = "0123456789abcdefghijklmnopqrstuvwxyz"[r] + digits
    return digits or "0"


if __name__ == "__main__":
    main()
