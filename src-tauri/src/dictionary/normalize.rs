//! Normalisation: one raw selection, two lookup keys.
//!
//! A reader does not double-click an abstract word. They drag over `“Dog’s,”`
//! with the quotation mark, the curly apostrophe and the comma still attached,
//! or they select inside a Japanese article. The pack, meanwhile, is keyed on a
//! clean spelling. This module is the only place that turns one into the other,
//! and it is pure: no database, no locale, no filesystem.
//!
//! # Two keys, not one
//!
//! [`Normalised::lowered`] is the primary key: lowercased, possessive-stripped,
//! trimmed of wrapping punctuation. [`Normalised::stripped`] folds diacritics on
//! top of that, so an accented query still meets a pack that never learned to
//! spell `café`. The engine tries `lowered` first and only falls back to
//! `stripped`, so an accented pack keeps its accents and a plain pack still
//! answers an accented reader.
//!
//! # The order inside the fixed point
//!
//! The brief lists the steps as trim, lowercase, possessive, punctuation. Applied
//! literally, `"dog's"` would fail: the string ends with a quote, not with `'s`,
//! so the possessive strip would miss and the reader would search for `dog's`.
//! Quoting wraps the possessive, so the two are applied in a loop until neither
//! changes anything — the wrapping punctuation comes off, the possessive comes
//! off, and the round after that is a no-op.
//!
//! # Caseless scripts
//!
//! For a string that is entirely CJK — no uppercase and no lowercase anywhere —
//! nothing is lowered and nothing is stripped. `辞書` stays `辞書`; `「辞書」`
//! keeps its corner brackets, because those brackets are part of how the word is
//! written and a pack keyed on them should be reachable. The moment the string
//! carries a cased letter (`PDF 辞書`) the ordinary rules apply, because now
//! there is a case to fold.

/// The two keys one raw query produces.
///
/// Both are always present and both are lowercased for a cased script; for a
/// caseless CJK string both hold the trimmed original.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Normalised {
    /// Lowercased, possessive-stripped, punctuation-trimmed.
    pub lowered: String,
    /// As [`Normalised::lowered`], with diacritics folded to bare ASCII.
    pub stripped: String,
}

impl Normalised {
    /// True when neither key carries a character a lookup could use.
    pub fn is_empty(&self) -> bool {
        self.lowered.is_empty()
    }
}

/// Normalises a raw query into its two lookup keys.
///
/// Never fails and never panics: an empty or punctuation-only selection
/// normalises to two empty strings, which the engine reports as a miss.
pub fn normalise(query: &str) -> Normalised {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Normalised {
            lowered: String::new(),
            stripped: String::new(),
        };
    }

    // A caseless CJK string is left exactly as it was selected.
    if is_caseless_cjk(trimmed) {
        let text = trimmed.to_string();
        return Normalised {
            lowered: text.clone(),
            stripped: text,
        };
    }

    let lowered = strip_edges(&trimmed.to_lowercase());
    let stripped = fold_diacritics(&lowered);
    Normalised { lowered, stripped }
}

/// Trims whitespace, wrapping punctuation and one trailing possessive, until
/// none of the three changes the string.
fn strip_edges(input: &str) -> String {
    let mut current = input.to_string();
    loop {
        let before = current.clone();
        current = current.trim().to_string();
        current = current.trim_matches(is_wrapping_punctuation).to_string();
        current = strip_possessive(&current);
        if current == before {
            return current;
        }
    }
}

/// Removes one trailing English possessive: `dog's` → `dog`, `dogs'` → `dogs`.
///
/// Both the straight and the typographic apostrophe are honoured, because PDF
/// text layers carry whatever the typesetter used and `don’t` is not a word a
/// reader can look up.
fn strip_possessive(word: &str) -> String {
    for suffix in ["'s", "\u{2019}s", "'", "\u{2019}"] {
        if let Some(stem) = word.strip_suffix(suffix) {
            return stem.to_string();
        }
    }
    word.to_string()
}

/// Punctuation a pack will never store as part of a headword.
///
/// Deliberately generous with quotes and brackets (a selection drags them in)
/// and deliberately excludes the hyphen: `well-known` is spelled with its
/// hyphen and stripping it would look up a word that is not there.
fn is_wrapping_punctuation(c: char) -> bool {
    matches!(
        c,
        '"' | '\''
            | '\u{2018}'
            | '\u{2019}'
            | '\u{201c}'
            | '\u{201d}'
            | '\u{00ab}'
            | '\u{00bb}'
            | '\u{2039}'
            | '\u{203a}'
            | '\u{201e}'
            | '\u{201a}'
            | '\u{300c}'
            | '\u{300d}'
            | '\u{300e}'
            | '\u{300f}'
            | '.'
            | ','
            | ';'
            | ':'
            | '!'
            | '?'
            | '\u{2026}'
            | '('
            | ')'
            | '['
            | ']'
            | '{'
            | '}'
            | '<'
            | '>'
            | '\u{ff08}'
            | '\u{ff09}'
            | '\u{2013}'
            | '\u{2014}'
            | '*'
            | '_'
            | '~'
            | '\u{00b7}'
            | '\u{2022}'
    )
}

/// Folds diacritics to their bare Latin base letters, plus the handful of
/// ligatures a PDF text layer can hand over.
///
/// Written as a table rather than a Unicode decomposition because the crate has
/// no normalisation dependency and the folding only has to cover what a reader
/// actually selects. Combining marks left over from a decomposed source are
/// dropped, so an NFD `cafe\u{301}` folds to `cafe` too.
fn fold_diacritics(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            // Combining diacritical marks (a decomposed source).
            '\u{0300}'..='\u{036f}' => {}
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' | 'ȁ' | 'ȃ' | 'ȧ' | 'ạ'
            | 'ả' | 'ấ' | 'ầ' | 'ẩ' | 'ẫ' | 'ậ' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ' | 'ǟ' | 'ǡ' | 'ǻ' => {
                out.push('a')
            }
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' | 'ƈ' | 'ȼ' => out.push('c'),
            'ď' | 'đ' | 'ƌ' | 'ȡ' => out.push('d'),
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' | 'ȅ' | 'ȇ' | 'ȩ' | 'ẹ' | 'ẻ'
            | 'ẽ' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ' => out.push('e'),
            'ĝ' | 'ğ' | 'ġ' | 'ģ' | 'ǧ' | 'ǵ' => out.push('g'),
            'ĥ' | 'ħ' | 'ȟ' => out.push('h'),
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' | 'ǐ' | 'ȉ' | 'ȋ' | 'ị' => {
                out.push('i')
            }
            'ĵ' => out.push('j'),
            'ķ' | 'ǩ' | 'ƙ' => out.push('k'),
            'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => out.push('l'),
            'ñ' | 'ń' | 'ņ' | 'ň' | 'ŉ' | 'ǹ' | 'ȵ' => out.push('n'),
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'ǒ' | 'ȍ' | 'ȏ' | 'ȫ' | 'ȭ'
            | 'ȯ' | 'ȱ' | 'ọ' | 'ỏ' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ' | 'ớ' | 'ờ' | 'ở' | 'ỡ' | 'ợ'
            | 'ǫ' | 'ǭ' => out.push('o'),
            'ŕ' | 'ŗ' | 'ř' | 'ȑ' | 'ȓ' => out.push('r'),
            'ś' | 'ŝ' | 'ş' | 'š' | 'ș' | 'ȿ' => out.push('s'),
            'ţ' | 'ť' | 'ŧ' | 'ț' => out.push('t'),
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ǔ' | 'ȕ' | 'ȗ' | 'ư'
            | 'ụ' | 'ủ' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự' => out.push('u'),
            'ŵ' | 'ẁ' | 'ẃ' | 'ẅ' | 'ẇ' | 'ẉ' => out.push('w'),
            'ý' | 'ÿ' | 'ŷ' | 'ȳ' | 'ẏ' | 'ỳ' | 'ỵ' | 'ỷ' | 'ỹ' => out.push('y'),
            'ź' | 'ż' | 'ž' | 'ƶ' | 'ẑ' | 'ẓ' | 'ẕ' => out.push('z'),
            'æ' | 'ǽ' => out.push_str("ae"),
            'œ' | 'ǿ' => out.push_str("oe"),
            'ß' => out.push_str("ss"),
            'þ' => out.push_str("th"),
            'ð' => out.push('d'),
            other => out.push(other),
        }
    }
    out
}

/// True when the text is written in a script that has no case at all.
///
/// The test is "contains CJK and contains nothing cased", not "contains CJK":
/// `PDF 辞書` has a case to fold, so it takes the ordinary path, while bare
/// `辞書` has none and is left alone.
fn is_caseless_cjk(text: &str) -> bool {
    let mut has_cjk = false;
    let mut has_case = false;
    for c in text.chars() {
        if c.is_uppercase() || c.is_lowercase() {
            has_case = true;
        }
        if is_cjk(c) {
            has_cjk = true;
        }
    }
    has_cjk && !has_case
}

/// The CJK blocks a reader can select from a PDF: ideographs, kana, Hangul and
/// their punctuation.
fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x1100..=0x11FF      // Hangul Jamo
        | 0x2E80..=0x2EFF    // CJK radicals
        | 0x3000..=0x303F    // CJK punctuation (、。「」)
        | 0x3040..=0x309F    // Hiragana
        | 0x30A0..=0x30FF    // Katakana
        | 0x3130..=0x318F    // Hangul compatibility Jamo
        | 0x3400..=0x4DBF    // CJK extension A
        | 0x4E00..=0x9FFF    // CJK unified ideographs
        | 0xAC00..=0xD7AF    // Hangul syllables
        | 0xF900..=0xFAFF    // CJK compatibility ideographs
        | 0x20000..=0x2FA1F  // CJK extensions B–F (surrogates already decoded)
    )
}
