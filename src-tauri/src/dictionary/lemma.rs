//! Lemmatisation: one word in, an ordered list of the lemmas it might be.
//!
//! # Why a list and not a word
//!
//! `leaves` is the plural of `leaf` and the third-person singular of `leave`.
//! `axes` is the plural of both `axe` and `axis`. No suffix rule can decide
//! between those without a dictionary, and the dictionary is exactly what this
//! module must not consult — it runs before the database is touched. So the
//! contract is inverted: [`candidates`] returns *every* plausible lemma in the
//! order it would bet on them, and the engine probes them in that order and
//! stops at the first hit. [`lemma`] is the single best guess for callers that
//! need one string (saving a word, keying a flashcard).
//!
//! # The order rules are applied in
//!
//! 1. the irregular table (verbs, plurals, comparatives) — a closed list, not a
//!    guess, so it outranks every suffix rule;
//! 2. `-ies` → `-y` (or `-ie` for the `tie`/`movie` family);
//! 3. `-ves` → `-ve`, `-f`, `-fe`;
//! 4. `-es` after a sibilant (and `-zzes`);
//! 5. bare `-s`;
//! 6. `-ing`;
//! 7. `-ed` (including `-ied` → `-y`);
//! 8. `-er`;
//! 9. `-est`;
//! 10. `-ly`.
//!
//! **The input is always the first candidate.** A pack that spells `look`
//! answers an exact lookup for `look` before `loo`, `looke` or anything else the
//! rules invent. That is the property that keeps a heuristic from overriding a
//! fact.
//!
//! # The cap
//!
//! [`MAX_CANDIDATES`] is 8, and the engine probes at most
//! [`crate::dictionary::engine`]'s cap across both normalised keys. Each
//! candidate is one indexed equality query, so the cap is what bounds the cost of
//! a miss: a word with no entry at all cannot turn into an unbounded table scan.
//! Eight covers the worst real case (input + irregular + `-ies` pair + `-ves`
//! triple + `-ing`/`-ed` restoration) without the pathological tail.

use std::collections::HashMap;

use once_cell::sync::Lazy;

/// The most candidates [`candidates`] will return for one word.
pub const MAX_CANDIDATES: usize = 8;

/// Irregular forms whose lemma cannot be derived by a suffix rule.
///
/// Verbs (past, past participle, `-ing`), irregular plurals, the invariant
/// plurals (`sheep`, `series`, `physics`) that a bare `-s` rule would butcher,
/// and the irregular comparatives. Identity mappings are meaningful: they tell
/// the suffix rules to keep their hands off a word that already *is* its lemma.
const IRREGULAR_PAIRS: &[(&str, &str)] = &[
    // ── be / have / do / go ────────────────────────────────────────────
    ("am", "be"),
    ("are", "be"),
    ("is", "be"),
    ("was", "be"),
    ("were", "be"),
    ("been", "be"),
    ("being", "be"),
    ("has", "have"),
    ("had", "have"),
    ("having", "have"),
    ("does", "do"),
    ("did", "do"),
    ("done", "do"),
    ("doing", "do"),
    ("goes", "go"),
    ("went", "go"),
    ("gone", "go"),
    ("going", "go"),
    // ── high-frequency verbs ───────────────────────────────────────────
    ("says", "say"),
    ("said", "say"),
    ("saying", "say"),
    ("gets", "get"),
    ("got", "get"),
    ("gotten", "get"),
    ("getting", "get"),
    ("makes", "make"),
    ("made", "make"),
    ("making", "make"),
    ("knows", "know"),
    ("knew", "know"),
    ("known", "know"),
    ("knowing", "know"),
    ("thinks", "think"),
    ("thought", "think"),
    ("thinking", "think"),
    ("takes", "take"),
    ("took", "take"),
    ("taken", "take"),
    ("taking", "take"),
    ("sees", "see"),
    ("saw", "see"),
    ("seen", "see"),
    ("seeing", "see"),
    ("comes", "come"),
    ("came", "come"),
    ("coming", "come"),
    ("gives", "give"),
    ("gave", "give"),
    ("given", "give"),
    ("giving", "give"),
    ("finds", "find"),
    ("found", "find"),
    ("finding", "find"),
    ("tells", "tell"),
    ("told", "tell"),
    ("telling", "tell"),
    ("becomes", "become"),
    ("became", "become"),
    ("becoming", "become"),
    ("shows", "show"),
    ("showed", "show"),
    ("shown", "show"),
    ("showing", "show"),
    ("leaves", "leave"),
    ("left", "leave"),
    ("leaving", "leave"),
    ("feels", "feel"),
    ("felt", "feel"),
    ("feeling", "feel"),
    ("puts", "put"),
    ("putting", "put"),
    ("brings", "bring"),
    ("brought", "bring"),
    ("bringing", "bring"),
    ("begins", "begin"),
    ("began", "begin"),
    ("begun", "begin"),
    ("beginning", "begin"),
    ("keeps", "keep"),
    ("kept", "keep"),
    ("keeping", "keep"),
    ("holds", "hold"),
    ("held", "hold"),
    ("holding", "hold"),
    ("writes", "write"),
    ("wrote", "write"),
    ("written", "write"),
    ("writing", "write"),
    ("stands", "stand"),
    ("stood", "stand"),
    ("standing", "stand"),
    ("hears", "hear"),
    ("heard", "hear"),
    ("hearing", "hear"),
    ("lets", "let"),
    ("letting", "let"),
    ("means", "mean"),
    ("meant", "mean"),
    ("meaning", "mean"),
    ("sets", "set"),
    ("setting", "set"),
    ("meets", "meet"),
    ("met", "meet"),
    ("meeting", "meet"),
    ("runs", "run"),
    ("ran", "run"),
    ("running", "run"),
    ("pays", "pay"),
    ("paid", "pay"),
    ("paying", "pay"),
    ("sits", "sit"),
    ("sat", "sit"),
    ("sitting", "sit"),
    ("speaks", "speak"),
    ("spoke", "speak"),
    ("spoken", "speak"),
    ("speaking", "speak"),
    ("lies", "lie"),
    ("lay", "lie"),
    ("lain", "lie"),
    ("lying", "lie"),
    ("leads", "lead"),
    ("led", "lead"),
    ("leading", "lead"),
    ("reads", "read"),
    ("reading", "read"),
    ("grows", "grow"),
    ("grew", "grow"),
    ("grown", "grow"),
    ("growing", "grow"),
    ("loses", "lose"),
    ("lost", "lose"),
    ("losing", "lose"),
    ("falls", "fall"),
    ("fell", "fall"),
    ("fallen", "fall"),
    ("falling", "fall"),
    ("sends", "send"),
    ("sent", "send"),
    ("sending", "send"),
    ("builds", "build"),
    ("built", "build"),
    ("building", "build"),
    ("understands", "understand"),
    ("understood", "understand"),
    ("understanding", "understand"),
    ("draws", "draw"),
    ("drew", "draw"),
    ("drawn", "draw"),
    ("drawing", "draw"),
    ("breaks", "break"),
    ("broke", "break"),
    ("broken", "break"),
    ("breaking", "break"),
    ("spends", "spend"),
    ("spent", "spend"),
    ("spending", "spend"),
    ("cuts", "cut"),
    ("cutting", "cut"),
    ("rises", "rise"),
    ("rose", "rise"),
    ("risen", "rise"),
    ("rising", "rise"),
    ("drives", "drive"),
    ("drove", "drive"),
    ("driven", "drive"),
    ("driving", "drive"),
    ("buys", "buy"),
    ("bought", "buy"),
    ("buying", "buy"),
    ("wears", "wear"),
    ("wore", "wear"),
    ("worn", "wear"),
    ("wearing", "wear"),
    ("chooses", "choose"),
    ("chose", "choose"),
    ("chosen", "choose"),
    ("choosing", "choose"),
    ("eats", "eat"),
    ("ate", "eat"),
    ("eaten", "eat"),
    ("eating", "eat"),
    ("flies", "fly"),
    ("flew", "fly"),
    ("flown", "fly"),
    ("flying", "fly"),
    ("catches", "catch"),
    ("caught", "catch"),
    ("catching", "catch"),
    ("teaches", "teach"),
    ("taught", "teach"),
    ("teaching", "teach"),
    ("fights", "fight"),
    ("fought", "fight"),
    ("fighting", "fight"),
    ("forgets", "forget"),
    ("forgot", "forget"),
    ("forgotten", "forget"),
    ("forgetting", "forget"),
    ("sleeps", "sleep"),
    ("slept", "sleep"),
    ("sleeping", "sleep"),
    ("throws", "throw"),
    ("threw", "throw"),
    ("thrown", "throw"),
    ("throwing", "throw"),
    ("sings", "sing"),
    ("sang", "sing"),
    ("sung", "sing"),
    ("singing", "sing"),
    ("swims", "swim"),
    ("swam", "swim"),
    ("swum", "swim"),
    ("swimming", "swim"),
    ("drinks", "drink"),
    ("drank", "drink"),
    ("drunk", "drink"),
    ("drinking", "drink"),
    ("rings", "ring"),
    ("rang", "ring"),
    ("rung", "ring"),
    ("ringing", "ring"),
    ("wins", "win"),
    ("won", "win"),
    ("winning", "win"),
    ("sells", "sell"),
    ("sold", "sell"),
    ("selling", "sell"),
    ("shakes", "shake"),
    ("shook", "shake"),
    ("shaken", "shake"),
    ("shaking", "shake"),
    ("hides", "hide"),
    ("hid", "hide"),
    ("hidden", "hide"),
    ("hiding", "hide"),
    ("bites", "bite"),
    ("bit", "bite"),
    ("bitten", "bite"),
    ("biting", "bite"),
    ("steals", "steal"),
    ("stole", "steal"),
    ("stolen", "steal"),
    ("stealing", "steal"),
    ("wakes", "wake"),
    ("woke", "wake"),
    ("woken", "wake"),
    ("waking", "wake"),
    ("freezes", "freeze"),
    ("froze", "freeze"),
    ("frozen", "freeze"),
    ("freezing", "freeze"),
    ("dying", "die"),
    ("tying", "tie"),
    ("trying", "try"),
    ("crying", "cry"),
    ("drying", "dry"),
    ("frying", "fry"),
    ("prying", "pry"),
    ("spying", "spy"),
    ("vying", "vie"),
    ("arises", "arise"),
    ("arose", "arise"),
    ("arisen", "arise"),
    ("arising", "arise"),
    ("bears", "bear"),
    ("bore", "bear"),
    ("borne", "bear"),
    ("bearing", "bear"),
    ("beats", "beat"),
    ("beaten", "beat"),
    ("beating", "beat"),
    ("bends", "bend"),
    ("bent", "bend"),
    ("bending", "bend"),
    ("bets", "bet"),
    ("betting", "bet"),
    ("binds", "bind"),
    ("bound", "bind"),
    ("binding", "bind"),
    ("bleeds", "bleed"),
    ("bled", "bleed"),
    ("bleeding", "bleed"),
    ("blows", "blow"),
    ("blew", "blow"),
    ("blown", "blow"),
    ("blowing", "blow"),
    ("breeds", "breed"),
    ("bred", "breed"),
    ("breeding", "breed"),
    ("broadcasts", "broadcast"),
    ("broadcasting", "broadcast"),
    ("burns", "burn"),
    ("burnt", "burn"),
    ("burning", "burn"),
    ("bursts", "burst"),
    ("bursting", "burst"),
    ("casts", "cast"),
    ("casting", "cast"),
    ("deals", "deal"),
    ("dealt", "deal"),
    ("dealing", "deal"),
    ("digs", "dig"),
    ("dug", "dig"),
    ("digging", "dig"),
    ("dreams", "dream"),
    ("dreamt", "dream"),
    ("dreaming", "dream"),
    ("feeds", "feed"),
    ("fed", "feed"),
    ("feeding", "feed"),
    ("flees", "flee"),
    ("fled", "flee"),
    ("fleeing", "flee"),
    ("forbids", "forbid"),
    ("forbade", "forbid"),
    ("forbidden", "forbid"),
    ("forbidding", "forbid"),
    ("forecasts", "forecast"),
    ("forecasting", "forecast"),
    ("forgives", "forgive"),
    ("forgave", "forgive"),
    ("forgiven", "forgive"),
    ("forgiving", "forgive"),
    ("grinds", "grind"),
    ("ground", "grind"),
    ("grinding", "grind"),
    ("hangs", "hang"),
    ("hung", "hang"),
    ("hanging", "hang"),
    ("hits", "hit"),
    ("hitting", "hit"),
    ("hurts", "hurt"),
    ("hurting", "hurt"),
    ("kneels", "kneel"),
    ("knelt", "kneel"),
    ("kneeling", "kneel"),
    ("lays", "lay"),
    ("laid", "lay"),
    ("laying", "lay"),
    ("lends", "lend"),
    ("lent", "lend"),
    ("lending", "lend"),
    ("lights", "light"),
    ("lit", "light"),
    ("lighting", "light"),
    ("misleads", "mislead"),
    ("misled", "mislead"),
    ("misleading", "mislead"),
    ("misunderstands", "misunderstand"),
    ("misunderstood", "misunderstand"),
    ("mows", "mow"),
    ("mown", "mow"),
    ("overtakes", "overtake"),
    ("overtook", "overtake"),
    ("overtaken", "overtake"),
    ("overtaking", "overtake"),
    ("quits", "quit"),
    ("quitting", "quit"),
    ("rebuilds", "rebuild"),
    ("rebuilt", "rebuild"),
    ("rebuilding", "rebuild"),
    ("rids", "rid"),
    ("ridding", "rid"),
    ("rides", "ride"),
    ("rode", "ride"),
    ("ridden", "ride"),
    ("riding", "ride"),
    ("sews", "sew"),
    ("sewn", "sew"),
    ("sewing", "sew"),
    ("sheds", "shed"),
    ("shedding", "shed"),
    ("shines", "shine"),
    ("shone", "shine"),
    ("shining", "shine"),
    ("shoots", "shoot"),
    ("shot", "shoot"),
    ("shooting", "shoot"),
    ("shuts", "shut"),
    ("shutting", "shut"),
    ("sinks", "sink"),
    ("sank", "sink"),
    ("sunk", "sink"),
    ("sinking", "sink"),
    ("slides", "slide"),
    ("slid", "slide"),
    ("sliding", "slide"),
    ("splits", "split"),
    ("splitting", "split"),
    ("spreads", "spread"),
    ("spreading", "spread"),
    ("springs", "spring"),
    ("sprang", "spring"),
    ("sprung", "spring"),
    ("springing", "spring"),
    ("sticks", "stick"),
    ("stuck", "stick"),
    ("sticking", "stick"),
    ("stings", "sting"),
    ("stung", "sting"),
    ("stinging", "sting"),
    ("stinks", "stink"),
    ("stank", "stink"),
    ("stunk", "stink"),
    ("strikes", "strike"),
    ("struck", "strike"),
    ("striking", "strike"),
    ("sweeps", "sweep"),
    ("swept", "sweep"),
    ("sweeping", "sweep"),
    ("swings", "swing"),
    ("swung", "swing"),
    ("swinging", "swing"),
    ("tears", "tear"),
    ("tore", "tear"),
    ("torn", "tear"),
    ("tearing", "tear"),
    ("undertakes", "undertake"),
    ("undertook", "undertake"),
    ("undertaken", "undertake"),
    ("upholds", "uphold"),
    ("upheld", "uphold"),
    ("upsets", "upset"),
    ("upsetting", "upset"),
    ("weeps", "weep"),
    ("wept", "weep"),
    ("weeping", "weep"),
    ("winds", "wind"),
    ("wound", "wind"),
    ("winding", "wind"),
    ("withdraws", "withdraw"),
    ("withdrew", "withdraw"),
    ("withdrawn", "withdraw"),
    ("withstands", "withstand"),
    ("withstood", "withstand"),
    // ── irregular plurals ──────────────────────────────────────────────
    ("men", "man"),
    ("women", "woman"),
    ("children", "child"),
    ("teeth", "tooth"),
    ("feet", "foot"),
    ("geese", "goose"),
    ("mice", "mouse"),
    ("lice", "louse"),
    ("dice", "die"),
    ("oxen", "ox"),
    ("brethren", "brother"),
    ("pence", "penny"),
    ("people", "person"),
    ("criteria", "criterion"),
    ("phenomena", "phenomenon"),
    ("data", "datum"),
    ("media", "medium"),
    ("memoranda", "memorandum"),
    ("curricula", "curriculum"),
    ("corpora", "corpus"),
    ("spectra", "spectrum"),
    ("genera", "genus"),
    ("analyses", "analysis"),
    ("crises", "crisis"),
    ("theses", "thesis"),
    ("hypotheses", "hypothesis"),
    ("diagnoses", "diagnosis"),
    ("parentheses", "parenthesis"),
    ("syntheses", "synthesis"),
    ("indices", "index"),
    ("matrices", "matrix"),
    ("vertices", "vertex"),
    ("appendices", "appendix"),
    ("cacti", "cactus"),
    ("fungi", "fungus"),
    ("nuclei", "nucleus"),
    ("radii", "radius"),
    ("stimuli", "stimulus"),
    ("syllabi", "syllabus"),
    ("alumni", "alumnus"),
    ("larvae", "larva"),
    ("formulae", "formula"),
    ("vertebrae", "vertebra"),
    ("wolves", "wolf"),
    ("calves", "calf"),
    ("halves", "half"),
    ("shelves", "shelf"),
    ("loaves", "loaf"),
    ("elves", "elf"),
    ("selves", "self"),
    ("ourselves", "ourself"),
    ("yourselves", "yourself"),
    ("themselves", "themself"),
    ("thieves", "thief"),
    ("sheaves", "sheaf"),
    ("scarves", "scarf"),
    ("dwarves", "dwarf"),
    ("wharves", "wharf"),
    ("hooves", "hoof"),
    ("knives", "knife"),
    ("wives", "wife"),
    ("lives", "life"),
    // ── invariant plurals and nouns a bare `-s` rule would mangle ──────
    ("sheep", "sheep"),
    ("deer", "deer"),
    ("fish", "fish"),
    ("series", "series"),
    ("species", "species"),
    ("aircraft", "aircraft"),
    ("spacecraft", "spacecraft"),
    ("salmon", "salmon"),
    ("trout", "trout"),
    ("swine", "swine"),
    ("bison", "bison"),
    ("moose", "moose"),
    ("offspring", "offspring"),
    ("crossroads", "crossroads"),
    ("headquarters", "headquarters"),
    ("means", "means"),
    ("news", "news"),
    ("physics", "physics"),
    ("mathematics", "mathematics"),
    ("economics", "economics"),
    ("politics", "politics"),
    ("ethics", "ethics"),
    ("statistics", "statistics"),
    ("athletics", "athletics"),
    ("linguistics", "linguistics"),
    ("genetics", "genetics"),
    ("electronics", "electronics"),
    ("mechanics", "mechanics"),
    ("dynamics", "dynamics"),
    ("always", "always"),
    ("sometimes", "sometimes"),
    ("perhaps", "perhaps"),
    // ── irregular comparatives ─────────────────────────────────────────
    ("better", "good"),
    ("best", "good"),
    ("worse", "bad"),
    ("worst", "bad"),
    ("further", "far"),
    ("furthest", "far"),
    ("farther", "far"),
    ("farthest", "far"),
    ("elder", "old"),
    ("eldest", "old"),
];

/// `-ies` words whose singular ends in `-ie`, not `-y`.
///
/// `cookies` is not the plural of `cooky`. The two patterns are structurally
/// identical — consonant + `ies` — so the exception has to be listed.
const IE_KEEPERS: &[&str] = &[
    "cookies",
    "movies",
    "brownies",
    "zombies",
    "selfies",
    "aunties",
    "rookies",
    "calories",
    "sorties",
    "smoothies",
    "hippies",
    "yuppies",
    "collies",
    "pies",
    "ties",
    "lies",
    "dies",
    "vies",
];

/// Adjectival `-ly` words that are their own lemma.
///
/// `silly` is not `sill` + `y`. Stripping `-ly` from these produces a fragment
/// that no pack contains, so the rule is skipped and the word is looked up as
/// itself — which is what the pack has.
const LY_SKIP: &[&str] = &[
    "only",
    "ally",
    "rally",
    "reply",
    "supply",
    "apply",
    "imply",
    "comply",
    "multiply",
    "family",
    "silly",
    "belly",
    "jelly",
    "holly",
    "lily",
    "ugly",
    "early",
    "likely",
    "lonely",
    "lovely",
    "friendly",
    "italy",
    "july",
    "daily",
    "weekly",
    "monthly",
    "yearly",
    "assembly",
    "monopoly",
    "melancholy",
    "anomaly",
];

/// Consonants that are *doubled* before `-ing`, `-ed`, `-er` and `-est`.
///
/// `run` → `running`, `stop` → `stopped`. `l`, `s`, `f` and `z` are excluded on
/// purpose: `telling` is `tell` + `ing`, not `tel` doubled, so collapsing the
/// `ll` would invent a lemma no pack has.
const DOUBLING_CONSONANTS: &[char] = &['b', 'd', 'g', 'm', 'n', 'p', 'r', 't'];

static IRREGULAR: Lazy<HashMap<&'static str, &'static str>> =
    Lazy::new(|| IRREGULAR_PAIRS.iter().copied().collect());

/// The irregular table sorted longest-form-first, for compound endings.
///
/// `firemen` is not in the table, but `men` is, so the tail is looked up and the
/// prefix carried over. Sorted so the longest matching tail wins and the result
/// does not depend on hash iteration order.
static IRREGULAR_SUFFIXES: Lazy<Vec<(&'static str, &'static str)>> = Lazy::new(|| {
    let mut forms: Vec<(&'static str, &'static str)> = IRREGULAR_PAIRS.to_vec();
    forms.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.0.cmp(b.0)));
    forms
});

/// The single best-guess lemma for `word`.
///
/// The irregular table wins outright. Otherwise the first suffix rule that
/// matches decides, and a word that matches no rule is returned unchanged —
/// `look` stays `look`.
///
/// This is the function for callers that need one string (a saved word, a
/// flashcard key). Lookup does not use it: lookup probes [`candidates`], so an
/// ambiguous form such as `leaves` can reach both `leave` and `leaf`.
pub fn lemma(word: &str) -> String {
    let word = word.trim();
    if word.is_empty() {
        return String::new();
    }
    if let Some(base) = IRREGULAR.get(word) {
        return (*base).to_string();
    }
    rule_candidates(word)
        .into_iter()
        .next()
        .unwrap_or_else(|| word.to_string())
}

/// Every plausible lemma for `word`, best guess first, at most
/// [`MAX_CANDIDATES`].
///
/// `word` is expected to be already normalised (lowercased and
/// possessive-stripped) — [`crate::dictionary::normalise`] is the caller's job,
/// and mixing the two here would apply the possessive rule twice.
pub fn candidates(word: &str) -> Vec<String> {
    let word = word.trim();
    if word.is_empty() {
        return Vec::new();
    }

    let mut out: Vec<String> = vec![word.to_string()];

    if let Some(base) = IRREGULAR.get(word) {
        if *base != word {
            push_unique(&mut out, base);
        } else {
            // The word already is its lemma; no suffix rule may touch it.
            return out;
        }
    } else {
        // A compound whose tail is irregular: firemen → fireman.
        for (form, base) in IRREGULAR_SUFFIXES.iter() {
            if form.len() < 3 {
                continue;
            }
            if let Some(prefix) = word.strip_suffix(*form) {
                if prefix.chars().count() >= 2 {
                    push_unique(&mut out, &format!("{prefix}{base}"));
                }
            }
        }
    }

    for candidate in rule_candidates(word) {
        push_unique(&mut out, &candidate);
    }

    out.truncate(MAX_CANDIDATES);
    out
}

/// The suffix rules, in the order the brief fixes, each contributing the forms
/// it considers plausible for the words it matches.
fn rule_candidates(word: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let len = word.chars().count();
    if len < 3 {
        return out;
    }

    // -ies: consonant + ies is the plural of a `-y` word; the `-ie` family is
    // listed. Both forms are offered so the dictionary can decide.
    if let Some(stem) = word.strip_suffix("ies") {
        if !stem.is_empty() {
            if IE_KEEPERS.contains(&word) {
                out.push(format!("{stem}ie"));
                out.push(format!("{stem}y"));
            } else {
                out.push(format!("{stem}y"));
                out.push(format!("{stem}ie"));
            }
        }
    }

    // -ves: `-ve` is the most productive base (nerves, curves, leaves), while
    // `-f` / `-fe` cover the wolves/knives families the irregular table does not
    // already hold.
    if let Some(stem) = word.strip_suffix("ves") {
        if !stem.is_empty() {
            out.push(format!("{stem}ve"));
            out.push(format!("{stem}f"));
            out.push(format!("{stem}fe"));
        }
    }

    // -es after a sibilant: boxes, churches, quizzes.
    if let Some(stem) = word.strip_suffix("es") {
        let sibilant = matches!(stem.chars().last(), Some('s' | 'x' | 'z'))
            || stem.ends_with("ch")
            || stem.ends_with("sh");
        if sibilant && !stem.is_empty() {
            out.push(stem.to_string());
        }
    }
    if let Some(stem) = word.strip_suffix("zzes") {
        if !stem.is_empty() {
            out.push(stem.to_string());
        }
    }

    // Bare -s, minus the endings that are part of the word (`status`, `axis`).
    if let Some(stem) = word.strip_suffix('s') {
        let part_of_word = ["ss", "us", "is", "as", "os"]
            .iter()
            .any(|ending| word.ends_with(ending));
        if len >= 4 && !part_of_word && !stem.is_empty() {
            out.push(stem.to_string());
        }
    }

    for suffix in ["ing", "ed"] {
        let minimum = if suffix == "ing" { 5 } else { 4 };
        if let Some(stem) = word.strip_suffix(suffix) {
            if len >= minimum && has_vowel(stem) {
                out.extend(verb_stem_forms(stem));
            }
        }
    }

    // -ied → -y (studied → study), checked before the general `-ed` rule.
    if let Some(stem) = word.strip_suffix("ied") {
        if !stem.is_empty() {
            out.insert(0, format!("{stem}y"));
        }
    }

    for suffix in ["er", "est"] {
        let minimum = if suffix == "er" { 4 } else { 5 };
        if let Some(stem) = word.strip_suffix(suffix) {
            if len >= minimum && stem.chars().count() >= 2 && has_vowel(stem) {
                out.extend(adjective_stem_forms(stem));
            }
        }
    }

    // -ly, the least reliable rule: `quickly` → `quick`, `happily` → `happy`,
    // `simply` → `simple`. Words that are their own adverb are skipped.
    if len >= 5 && !LY_SKIP.contains(&word) {
        if let Some(stem) = word.strip_suffix("ly") {
            if stem.chars().count() >= 3 && has_vowel(stem) {
                if let Some(base) = stem.strip_suffix('i') {
                    if !base.is_empty() {
                        out.push(format!("{base}y"));
                    }
                }
                out.push(stem.to_string());
                if let Some(with_e) = add_e(stem) {
                    out.push(with_e);
                } else if stem.ends_with('u') {
                    out.push(format!("{stem}e"));
                }
            }
        }
    }

    out
}

/// Forms for an `-ing` / `-ed` stem: the collapsed double consonant first (it is
/// the true base when a consonant was doubled), then the stem, then the restored
/// silent `e` (`making` → `make`).
fn verb_stem_forms(stem: &str) -> Vec<String> {
    let mut forms = Vec::new();
    if let Some(collapsed) = collapse_doubling(stem) {
        forms.push(collapsed);
    }
    let with_e = add_e(stem);
    match with_e {
        Some(with_e) if count_vowels(stem) <= 1 => {
            // `lov` → `love`, `mak` → `make`: the stem is a fragment.
            forms.push(with_e);
            forms.push(stem.to_string());
        }
        Some(with_e) => {
            // `open` ends in a consonant but is a word; the `e` form is a guess.
            forms.push(stem.to_string());
            forms.push(with_e);
        }
        None => forms.push(stem.to_string()),
    }
    forms
}

/// Forms for an `-er` / `-est` stem: `bigger` → `big` via the collapsed double,
/// `nicer` → `nice` via the restored `e`.
fn adjective_stem_forms(stem: &str) -> Vec<String> {
    let mut forms = Vec::new();
    if let Some(collapsed) = collapse_doubling(stem) {
        forms.push(collapsed);
    }
    forms.push(stem.to_string());
    if let Some(with_e) = add_e(stem) {
        forms.push(with_e);
    }
    forms
}

fn push_unique(out: &mut Vec<String>, candidate: &str) {
    if !candidate.is_empty() && !out.iter().any(|existing| existing == candidate) {
        out.push(candidate.to_string());
    }
}

fn is_vowel(c: char) -> bool {
    matches!(c, 'a' | 'e' | 'i' | 'o' | 'u' | 'y')
}

fn has_vowel(text: &str) -> bool {
    text.chars().any(is_vowel)
}

fn count_vowels(text: &str) -> usize {
    text.chars().filter(|c| is_vowel(*c)).count()
}

/// A doubled final consonant that `.` the doubling rules would collapse.
fn collapse_doubling(stem: &str) -> Option<String> {
    let mut chars = stem.chars().rev();
    let last = chars.next()?;
    let previous = chars.next()?;
    if last != previous || !DOUBLING_CONSONANTS.contains(&last) {
        return None;
    }
    let mut collapsed = stem.to_string();
    collapsed.pop();
    Some(collapsed)
}

/// Restores a silent `e` dropped before `-ing` / `-ed`: CVC stems only, so
/// `walked` stays `walk` and `loved` becomes `love`.
fn add_e(stem: &str) -> Option<String> {
    let chars: Vec<char> = stem.chars().collect();
    if chars.len() < 3 {
        return None;
    }
    let last = chars[chars.len() - 1];
    let previous = chars[chars.len() - 2];
    if !last.is_alphabetic() || is_vowel(last) || !is_vowel(previous) {
        return None;
    }
    Some(format!("{stem}e"))
}
