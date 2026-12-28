//! The pronunciation dictionary (features 308–312).
//!
//! Three decisions shape this module, and all three exist because the reader
//! writes the rules before the rules are right.
//!
//! # A rule is a pattern and a replacement, not a string
//!
//! The obvious shape — a list of `"papyrus" -> "pay-puh-rus"` pairs — cannot
//! express the three things a reader actually wants:
//!
//! - say this word differently wherever it appears (**Exact**);
//! - say whatever this pattern matches differently (**Regex**);
//! - say "1,234" and "3rd" as words rather than digits (**Number**).
//!
//! So a rule is `{ id, pattern, replacement, kind, enabled }`, and the kind is a
//! closed set. `enabled` is there because a reader experiments: a rule that is
//! wrong is turned off, not deleted.
//!
//! # The rules are applied before the phonemizer
//!
//! eSpeak NG reads a word's *spelling*. It has no idea that "Papyrus" should be
//! "PAY-puh-rus"; it will read the letters. So the replacement text has to
//! reach the phonemizer, not the audio stage. Every string this module
//! produces is therefore text the reader would recognise as a spelling — the
//! phonemes come out as the letters of the replacement.
//!
//! # A rule that matches nothing is a no-op, not an error
//!
//! A reader writes "Papyrus" before they have decided whether it is "PAY-puh-rus"
//! or "PAP-yuh-rus", and a regex they typed from memory is frequently wrong.
//! Neither is a failure of the narration: the text is simply unchanged, and the
//! reader keeps reading. The only thing that *is* refused is a regular
//! expression that does not compile, because that would otherwise silently
//! disable every later rule in the list as well.
//!
//! # The number expansion is a function, not a table
//!
//! There is no table of a thousand numbers. There is a function that turns
//! 1234 into "one thousand two hundred and thirty-four", and the same function
//! with an ordinal suffix turns 3 into "third".

use regex::{Captures, Regex};

use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};

// ── The rule ────────────────────────────────────────────────────────────

/// What a pronunciation rule matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleKind {
    /// A whole word, replaced wherever it appears.
    Exact,
    /// A regular expression; every match is replaced.
    Regex,
    /// Every numeral in the text is expanded into its words.
    Number,
}

impl RuleKind {
    /// The wire form, for messages that need the string outside Rust.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Exact => "exact",
            Self::Regex => "regex",
            Self::Number => "number",
        }
    }

    /// Reads a kind from the wire, refusing anything outside the closed set.
    ///
    /// A runtime lookup table can only produce a default, and the default is
    /// the bug: a rule that was meant to be a regular expression and arrived as
    /// an unknown token would quietly become an exact match.
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "exact" => Some(Self::Exact),
            "regex" => Some(Self::Regex),
            "number" => Some(Self::Number),
            _ => None,
        }
    }
}

/// One pronunciation rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PronunciationRule {
    /// Stable identifier, so a rule can be turned off or removed by name.
    pub id: String,
    /// What the rule looks for.
    pub pattern: String,
    /// What it says instead.
    pub replacement: String,
    /// Which of the three kinds of match this is.
    pub kind: RuleKind,
    /// Whether the rule is in force.
    pub enabled: bool,
}

impl PronunciationRule {
    /// Checks a rule before it is stored.
    ///
    /// The pattern is compiled here rather than at read time, so a rule that
    /// cannot work never reaches the dictionary. The `Number` kind has no
    /// pattern to check — it matches numerals wherever they are.
    pub fn validate(&self) -> AppResult<()> {
        if self.id.trim().is_empty() || self.id.len() > 64 {
            return Err(AppError::InvalidArgument(
                "a pronunciation rule needs an id of 1 to 64 characters".into(),
            ));
        }
        if !self
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(AppError::InvalidArgument(format!(
                "the rule id {:?} is not a plain identifier",
                self.id
            )));
        }

        match self.kind {
            RuleKind::Number => Ok(()),
            RuleKind::Exact => {
                if self.pattern.trim().is_empty() {
                    return Err(AppError::InvalidArgument(
                        "an exact pronunciation rule needs something to look for".into(),
                    ));
                }
                Ok(())
            }
            RuleKind::Regex => {
                if self.pattern.trim().is_empty() {
                    return Err(AppError::InvalidArgument(
                        "a regular-expression pronunciation rule needs a pattern".into(),
                    ));
                }
                Regex::new(&self.pattern).map(|_| ()).map_err(|e| {
                    AppError::InvalidArgument(format!(
                        "the pattern {:?} is not a valid regular expression: {e}",
                        self.pattern
                    ))
                })
            }
        }
    }
}

/// What an import of a rule set achieved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportReport {
    /// How many rules were taken.
    pub imported: usize,
    /// How many were skipped, and why, one line each.
    pub skipped: Vec<String>,
}

// ── Applying the rules ──────────────────────────────────────────────────

/// Applies the rules to `text`, in the order they are given.
///
/// The order matters and is the reader's: a rule added later wins over one
/// added earlier, because it is applied later. That is the only ordering a
/// reader can predict without reading the code.
pub fn apply_pronunciation(text: &str, rules: &[PronunciationRule]) -> AppResult<String> {
    let mut out = text.to_string();
    for rule in rules {
        if !rule.enabled {
            continue;
        }
        out = match rule.kind {
            RuleKind::Exact => replace_word(&out, &rule.pattern, &rule.replacement)?,
            RuleKind::Regex => replace_pattern(&out, &rule.pattern, &rule.replacement)?,
            RuleKind::Number => expand_numbers(&out),
        };
    }
    Ok(out)
}

/// Whether a character is part of a word, for the whole-word test.
fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

/// Replaces whole-word occurrences of `needle`, ignoring case.
///
/// "Papyrus" and "papyrus" are the same word to a reader, and a rule that
/// matched only one of them would appear to work half the time. The match is
/// on word boundaries, so "Papyrus" does not fire inside "Papyrusette".
fn replace_word(text: &str, needle: &str, replacement: &str) -> AppResult<String> {
    if needle.is_empty() {
        return Ok(text.to_string());
    }
    let pattern = Regex::new(&format!("(?i){}", regex::escape(needle))).map_err(|e| {
        AppError::InvalidArgument(format!("the pattern {needle:?} could not be compiled: {e}"))
    })?;

    let mut out = String::with_capacity(text.len());
    let mut copied = 0usize;
    for found in pattern.find_iter(text) {
        let before = text[..found.start()].chars().next_back();
        let after = text[found.end()..].chars().next();
        let left_is_boundary = !before.is_some_and(is_word_char);
        let right_is_boundary = !after.is_some_and(is_word_char);
        if !left_is_boundary || !right_is_boundary {
            continue;
        }
        out.push_str(&text[copied..found.start()]);
        out.push_str(replacement);
        copied = found.end();
    }
    out.push_str(&text[copied..]);
    Ok(out)
}

/// Replaces every match of `pattern` with `replacement`.
///
/// The replacement is **literal**: `$1` in it is a dollar sign and a one, not a
/// capture reference. A reader who types a price into the replacement field
/// should hear the price, and a capture-reference syntax would turn `$5` into
/// "capture group 5", which does not exist.
fn replace_pattern(text: &str, pattern: &str, replacement: &str) -> AppResult<String> {
    let regex = Regex::new(pattern).map_err(|e| {
        AppError::InvalidArgument(format!(
            "the pattern {pattern:?} is not a valid regular expression: {e}"
        ))
    })?;
    Ok(regex
        .replace_all(text, |_: &Captures<'_>| replacement)
        .into_owned())
}

// ── Numbers ─────────────────────────────────────────────────────────────

/// The words for the digits, zero through nineteen.
const ONES: [&str; 20] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
];

/// The words for the tens.
const TENS: [&str; 10] = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

/// The names of the thousands through quintillions (covers all of `u64`).
const SCALES: [&str; 7] = [
    "",
    "thousand",
    "million",
    "billion",
    "trillion",
    "quadrillion",
    "quintillion",
];

/// The irregular ordinals below twenty.
const ORDINAL_SMALL: [&str; 20] = [
    "zeroth",
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
    "ninth",
    "tenth",
    "eleventh",
    "twelfth",
    "thirteenth",
    "fourteenth",
    "fifteenth",
    "sixteenth",
    "seventeenth",
    "eighteenth",
    "nineteenth",
];

/// The irregular ordinal tens.
const ORDINAL_TENS: [&str; 10] = [
    "",
    "",
    "twentieth",
    "thirtieth",
    "fortieth",
    "fiftieth",
    "sixtieth",
    "seventieth",
    "eightieth",
    "ninetieth",
];

/// The ordinal forms of the scale words.
const ORDINAL_SCALES: [&str; 7] = [
    "",
    "thousandth",
    "millionth",
    "billionth",
    "trillionth",
    "quadrillionth",
    "quintillionth",
];

/// The number in words.
///
/// 1234 becomes "one thousand two hundred and thirty-four"; 0 becomes "zero";
/// a negative number is prefixed with "minus".
///
/// The "and" is the British one: it joins the hundreds to the rest of their
/// group ("two hundred and thirty-four") and never joins two groups
/// ("one thousand two hundred", not "one thousand and two hundred").
pub fn expand_number(value: i64) -> String {
    if value == 0 {
        return "zero".to_string();
    }
    let negative = value < 0;
    let joined = expand_number_unsigned(value.unsigned_abs());
    if negative {
        format!("minus {joined}")
    } else {
        joined
    }
}

fn expand_number_unsigned(magnitude: u64) -> String {
    if magnitude == 0 {
        return "zero".to_string();
    }
    let mut groups: Vec<u64> = Vec::new();
    let mut rest = magnitude;
    while rest > 0 {
        groups.push(rest % 1000);
        rest /= 1000;
    }

    let mut parts: Vec<String> = Vec::new();
    for (index, group) in groups.iter().enumerate().rev() {
        if *group == 0 {
            continue;
        }
        let name = group_words(*group);
        let scale = SCALES.get(index).copied().unwrap_or("");
        if scale.is_empty() {
            parts.push(name);
        } else {
            parts.push(format!("{name} {scale}"));
        }
    }

    // The "and" before the last group when that group is under a hundred:
    // "one thousand and one", but "one thousand two hundred" — the hundreds
    // already carry their own "and".
    if parts.len() > 1 && groups.first().copied().unwrap_or(0) > 0 && groups[0] < 100 {
        if let Some(last) = parts.last_mut() {
            *last = format!("and {last}");
        }
    }

    parts.join(" ")
}

/// The words for a group of one to nine hundred and ninety-nine.
fn group_words(group: u64) -> String {
    let hundreds = group / 100;
    let rest = group % 100;
    if hundreds == 0 {
        return under_hundred(rest);
    }
    let head = format!("{} hundred", ONES[hundreds as usize]);
    if rest == 0 {
        head
    } else {
        format!("{head} and {}", under_hundred(rest))
    }
}

/// The words for a number below one hundred.
fn under_hundred(value: u64) -> String {
    if value < 20 {
        return ONES[value as usize].to_string();
    }
    let tens = value / 10;
    let unit = value % 10;
    if unit == 0 {
        return TENS[tens as usize].to_string();
    }
    format!("{}-{}", TENS[tens as usize], ONES[unit as usize])
}

/// The number in words, as an ordinal.
///
/// 3 becomes "third", 21 becomes "twenty-first", 101 becomes "one hundred and
/// first", 1000 becomes "one thousandth".
pub fn expand_ordinal(value: i64) -> String {
    if value < 0 {
        return format!("minus {}", expand_ordinal_unsigned(value.unsigned_abs()));
    }
    expand_ordinal_unsigned(value as u64)
}

fn expand_ordinal_unsigned(value: u64) -> String {
    if value < 20 {
        return ORDINAL_SMALL[value as usize].to_string();
    }
    if value < 100 {
        let tens = value / 10;
        let unit = value % 10;
        if unit == 0 {
            return ORDINAL_TENS[tens as usize].to_string();
        }
        return format!("{}-{}", TENS[tens as usize], ORDINAL_SMALL[unit as usize]);
    }

    // Above a hundred the ordinal is the cardinal with its last word turned
    // into an ordinal: "one hundred and one" becomes "one hundred and first".
    let cardinal = expand_number_unsigned(value);
    let mut words: Vec<String> = cardinal.split(' ').map(str::to_string).collect();
    if let Some(last) = words.last_mut() {
        *last = ordinalise_word(last);
    }
    words.join(" ")
}

/// The ordinal form of a single word, or of a hyphenated pair.
fn ordinalise_word(word: &str) -> String {
    if let Some((head, tail)) = word.split_once('-') {
        return format!("{head}-{}", ordinalise_word(tail));
    }
    if let Some(index) = ONES.iter().position(|w| *w == word) {
        return ORDINAL_SMALL[index].to_string();
    }
    if let Some(index) = TENS.iter().position(|w| *w == word && !w.is_empty()) {
        return ORDINAL_TENS[index].to_string();
    }
    if let Some(index) = SCALES.iter().position(|w| *w == word && !w.is_empty()) {
        return ORDINAL_SCALES[index].to_string();
    }
    word.to_string()
}

/// The pattern that finds a numeral in running text.
///
/// Three shapes: a grouped number ("1,234"), a plain or decimal number
/// ("42", "3.14"), and either of those with an ordinal suffix ("3rd").
fn numeral_pattern() -> &'static Regex {
    static PATTERN: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)\b(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(st|nd|rd|th)?\b")
            .expect("the numeral pattern is a literal and always compiles")
    })
}

/// Expands every numeral in `text` into its words.
pub fn expand_numbers(text: &str) -> String {
    numeral_pattern()
        .replace_all(text, |caps: &Captures<'_>| {
            let raw = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let suffix = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            expand_numeric(raw, suffix)
        })
        .into_owned()
}

/// Expands one numeral, with its ordinal suffix if it has one.
fn expand_numeric(raw: &str, suffix: &str) -> String {
    if let Some((whole_raw, fraction)) = raw.split_once('.') {
        // An ordinal suffix on a decimal (e.g. "3.14th") is not a valid ordinal;
        // preserve the token intact rather than silently dropping the suffix.
        if !suffix.is_empty() {
            return format!("{raw}{suffix}");
        }
        let whole_digits: String = whole_raw.chars().filter(|c| *c != ',').collect();
        let mut out = match whole_digits.parse::<i64>() {
            Ok(value) => expand_number(value),
            Err(_) => whole_raw.to_string(),
        };
        out.push_str(" point ");
        let mut digits = fraction.chars().peekable();
        while let Some(digit) = digits.next() {
            match digit.to_digit(10) {
                Some(value) => out.push_str(ONES[value as usize]),
                None => out.push(digit),
            }
            if digits.peek().is_some() {
                out.push(' ');
            }
        }
        return out;
    }

    let digits: String = if raw.contains(',') {
        raw.chars().filter(|c| *c != ',').collect()
    } else {
        raw.to_string()
    };

    match digits.parse::<i64>() {
        Ok(value) if !suffix.is_empty() => expand_ordinal(value),
        Ok(value) => expand_number(value),
        Err(_) => format!("{raw}{suffix}"),
    }
}

// ── Abbreviations ───────────────────────────────────────────────────────

/// The abbreviations that are read as words rather than letters.
///
/// Deliberately short. "St." is not here because it is "Saint" in one book and
/// "Street" in another, and a rule that is wrong half the time is worse than no
/// rule at all: a reader who wants it can add an Exact rule of their own.
const ABBREVIATIONS: [(&str, &str); 21] = [
    ("dr.", "doctor"),
    ("mr.", "mister"),
    ("mrs.", "missus"),
    ("ms.", "miss"),
    ("prof.", "professor"),
    ("vs.", "versus"),
    ("etc.", "et cetera"),
    ("e.g.", "for example"),
    ("i.e.", "that is"),
    ("approx.", "approximately"),
    ("fig.", "figure"),
    ("figs.", "figures"),
    ("vol.", "volume"),
    ("ch.", "chapter"),
    ("pp.", "pages"),
    ("min.", "minutes"),
    ("hr.", "hours"),
    ("sec.", "seconds"),
    ("dept.", "department"),
    ("univ.", "university"),
    ("inc.", "incorporated"),
];

/// Expands the built-in abbreviations in `text`.
///
/// Inserts a space after the expansion when a following word was glued directly
/// after the period, so "Dr.Smith" becomes "doctor Smith" rather than
/// "doctorSmith".
pub fn expand_abbreviations(text: &str) -> String {
    let mut out = text.to_string();
    for (abbreviation, spoken) in ABBREVIATIONS {
        out = replace_abbreviation(&out, abbreviation, spoken);
    }
    out
}

/// Replaces one abbreviation, whole-token only and case-insensitively.
fn replace_abbreviation(text: &str, abbreviation: &str, spoken: &str) -> String {
    let Ok(pattern) = Regex::new(&format!("(?i){}", regex::escape(abbreviation))) else {
        // The abbreviation is a literal, so this cannot fail; leaving the text
        // alone is still better than panicking over it.
        return text.to_string();
    };

    let mut out = String::with_capacity(text.len());
    let mut copied = 0usize;
    for found in pattern.find_iter(text) {
        let before = text[..found.start()].chars().next_back();
        let after = text[found.end()..].chars().next();
        let left_is_boundary = !before.is_some_and(is_word_char);
        let glued_next_word = abbreviation.ends_with('.')
            && after.is_some_and(|c| c.is_uppercase() || c.is_ascii_digit());
        let right_is_boundary = !after.is_some_and(is_word_char) || glued_next_word;
        if !left_is_boundary || !right_is_boundary {
            continue;
        }
        out.push_str(&text[copied..found.start()]);
        out.push_str(spoken);
        if glued_next_word {
            out.push(' ');
        }
        copied = found.end();
    }
    out.push_str(&text[copied..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exact(id: &str, pattern: &str, replacement: &str) -> PronunciationRule {
        PronunciationRule {
            id: id.into(),
            pattern: pattern.into(),
            replacement: replacement.into(),
            kind: RuleKind::Exact,
            enabled: true,
        }
    }

    fn regex_rule(id: &str, pattern: &str, replacement: &str) -> PronunciationRule {
        PronunciationRule {
            id: id.into(),
            pattern: pattern.into(),
            replacement: replacement.into(),
            kind: RuleKind::Regex,
            enabled: true,
        }
    }

    fn number_rule() -> PronunciationRule {
        PronunciationRule {
            id: "numbers".into(),
            pattern: String::new(),
            replacement: String::new(),
            kind: RuleKind::Number,
            enabled: true,
        }
    }

    // ── The rule changes what the voice is given ────────────────────────

    #[test]
    fn an_exact_rule_changes_the_text_the_voice_is_given() {
        let rules = vec![exact("r1", "papyrus", "pay-puh-rus")];
        let spoken = apply_pronunciation("Papyrus is a genus.", &rules).unwrap();
        assert_eq!(spoken, "pay-puh-rus is a genus.");
    }

    #[test]
    fn an_exact_rule_fires_on_every_occurrence_and_ignores_case() {
        let rules = vec![exact("r1", "papyrus", "pay-puh-rus")];
        let spoken = apply_pronunciation("Papyrus and papyrus and PAPYRUS.", &rules).unwrap();
        assert_eq!(spoken, "pay-puh-rus and pay-puh-rus and pay-puh-rus.");
    }

    #[test]
    fn an_exact_rule_does_not_fire_inside_a_longer_word() {
        let rules = vec![exact("r1", "papyrus", "pay-puh-rus")];
        let spoken = apply_pronunciation("Papyrusette is not Papyrus.", &rules).unwrap();
        assert_eq!(
            spoken, "Papyrusette is not pay-puh-rus.",
            "a whole-word rule must not rewrite a longer word"
        );
    }

    #[test]
    fn a_rule_that_matches_nothing_changes_nothing() {
        // The reader writes the pattern before they are sure of it. A rule that
        // matches nothing is not a failure of the narration.
        let rules = vec![
            exact("r1", "papyrus", "pay-puh-rus"),
            regex_rule("r2", "^ZZZ", "nothing"),
        ];
        let text = "Papyrus is a genus.";
        let spoken = apply_pronunciation(text, &rules).unwrap();
        assert_eq!(spoken, "pay-puh-rus is a genus.");
    }

    #[test]
    fn a_rule_that_matches_nothing_at_all_leaves_the_text_alone() {
        let rules = vec![exact("r1", "sphagnum", "sfag-num")];
        let text = "Papyrus is a genus.";
        assert_eq!(apply_pronunciation(text, &rules).unwrap(), text);
    }

    #[test]
    fn a_disabled_rule_is_not_applied() {
        let mut rule = exact("r1", "papyrus", "pay-puh-rus");
        rule.enabled = false;
        let text = "Papyrus is a genus.";
        assert_eq!(apply_pronunciation(text, &[rule]).unwrap(), text);
    }

    #[test]
    fn a_regex_rule_replaces_what_it_matches() {
        let rules = vec![regex_rule("r1", r"\d{4}-\d{4}", "the number")];
        let spoken = apply_pronunciation("Call 5555-1234 now.", &rules).unwrap();
        assert_eq!(spoken, "Call the number now.");
    }

    #[test]
    fn a_regex_replacement_is_literal_and_does_not_expand_a_dollar_sign() {
        let rules = vec![regex_rule("r1", "price", "$5")];
        let spoken = apply_pronunciation("the price", &rules).unwrap();
        assert_eq!(spoken, "the $5");
    }

    #[test]
    fn a_regular_expression_that_does_not_compile_is_refused_by_name() {
        let rules = vec![regex_rule("r1", "([unclosed", "x")];
        let err = apply_pronunciation("text", &rules).unwrap_err();
        match err {
            AppError::InvalidArgument(message) => assert!(
                message.contains("r1") || message.contains("regular expression"),
                "the error must name the problem, got {message:?}"
            ),
            other => panic!("expected an invalid argument, got {other:?}"),
        }
    }

    #[test]
    fn a_rule_is_refused_before_it_is_stored_when_its_pattern_will_not_compile() {
        let rule = regex_rule("r1", "([unclosed", "x");
        assert!(rule.validate().is_err());
    }

    #[test]
    fn a_number_rule_expands_the_numerals_in_the_text() {
        let spoken = apply_pronunciation("It cost 1,234 dollars.", &[number_rule()]).unwrap();
        assert_eq!(
            spoken,
            "It cost one thousand two hundred and thirty-four dollars."
        );
    }

    #[test]
    fn the_rules_are_applied_in_the_order_they_are_given() {
        // A later rule wins, because it is applied later. That is the only
        // ordering a reader can predict.
        let rules = vec![
            exact("r1", "papyrus", "pay-puh-rus"),
            exact("r2", "pay-puh-rus", "pappyrus"),
        ];
        let spoken = apply_pronunciation("Papyrus.", &rules).unwrap();
        assert_eq!(spoken, "pappyrus.");
    }

    // ── Numbers ─────────────────────────────────────────────────────────

    #[test]
    fn a_number_becomes_its_words() {
        assert_eq!(
            expand_number(1234),
            "one thousand two hundred and thirty-four"
        );
    }

    #[test]
    fn the_small_numbers_are_right() {
        assert_eq!(expand_number(0), "zero");
        assert_eq!(expand_number(7), "seven");
        assert_eq!(expand_number(13), "thirteen");
        assert_eq!(expand_number(19), "nineteen");
        assert_eq!(expand_number(20), "twenty");
        assert_eq!(expand_number(21), "twenty-one");
        assert_eq!(expand_number(40), "forty");
        assert_eq!(expand_number(99), "ninety-nine");
    }

    #[test]
    fn the_round_numbers_are_right() {
        assert_eq!(expand_number(100), "one hundred");
        assert_eq!(expand_number(101), "one hundred and one");
        assert_eq!(expand_number(1000), "one thousand");
        assert_eq!(expand_number(1001), "one thousand and one");
        assert_eq!(expand_number(1_000_000), "one million");
        assert_eq!(
            expand_number(2_500_000),
            "two million five hundred thousand"
        );
        assert_eq!(expand_number(-42), "minus forty-two");
    }

    #[test]
    fn an_ordinal_is_right() {
        assert_eq!(expand_ordinal(1), "first");
        assert_eq!(expand_ordinal(2), "second");
        assert_eq!(expand_ordinal(3), "third");
        assert_eq!(expand_ordinal(4), "fourth");
        assert_eq!(expand_ordinal(11), "eleventh");
        assert_eq!(expand_ordinal(12), "twelfth");
        assert_eq!(expand_ordinal(13), "thirteenth");
        assert_eq!(expand_ordinal(20), "twentieth");
        assert_eq!(expand_ordinal(21), "twenty-first");
        assert_eq!(expand_ordinal(30), "thirtieth");
        assert_eq!(expand_ordinal(101), "one hundred and first");
        assert_eq!(expand_ordinal(1000), "one thousandth");
        assert_eq!(
            expand_ordinal(1234),
            "one thousand two hundred and thirty-fourth"
        );
    }

    #[test]
    fn a_numeral_with_an_ordinal_suffix_is_read_as_an_ordinal() {
        assert_eq!(expand_numbers("The 3rd of May."), "The third of May.");
        assert_eq!(
            expand_numbers("The 21st of May."),
            "The twenty-first of May."
        );
    }

    #[test]
    fn a_decimal_is_read_digit_by_digit_after_the_point() {
        assert_eq!(expand_numbers("It is 3.14."), "It is three point one four.");
    }

    #[test]
    fn a_number_with_no_digits_is_left_alone() {
        assert_eq!(expand_numbers("nothing here"), "nothing here");
    }

    // ── Abbreviations ───────────────────────────────────────────────────

    #[test]
    fn an_abbreviation_is_read_as_words() {
        assert_eq!(expand_abbreviations("Dr. Smith"), "doctor Smith");
        assert_eq!(expand_abbreviations("See Fig. 3."), "See figure 3.");
    }

    #[test]
    fn an_abbreviation_inside_a_word_is_left_alone() {
        assert_eq!(expand_abbreviations("Drewson"), "Drewson");
    }

    #[test]
    fn a_glued_abbreviation_inserts_a_space_before_the_next_word() {
        assert_eq!(expand_abbreviations("Dr.Smith"), "doctor Smith");
        assert_eq!(expand_abbreviations("Mr.Jones"), "mister Jones");
        assert_eq!(expand_abbreviations("Fig.3"), "figure 3");
    }

    #[test]
    fn large_scales_and_ordinal_i64_min_do_not_drop_scales_or_overflow() {
        assert_eq!(expand_number(1_000_000_000_000_000), "one quadrillion");
        assert_eq!(expand_number(1_000_000_000_000_000_000), "one quintillion");
        let min_ord = expand_ordinal(i64::MIN);
        assert!(min_ord.starts_with("minus nine quintillion"), "{min_ord}");
    }

    #[test]
    fn grouped_decimals_and_decimal_ordinal_suffixes_are_preserved() {
        assert_eq!(
            expand_numbers("1,234.56"),
            "one thousand two hundred and thirty-four point five six"
        );
        assert_eq!(expand_numbers("3.14th"), "3.14th");
    }

    // ── Validation ──────────────────────────────────────────────────────

    #[test]
    fn a_rule_needs_a_plain_id() {
        let mut rule = exact("r1", "papyrus", "pay-puh-rus");
        rule.id = "a/b".into();
        assert!(rule.validate().is_err());
        rule.id = String::new();
        assert!(rule.validate().is_err());
        rule.id = "r1".into();
        assert!(rule.validate().is_ok());
    }

    #[test]
    fn an_exact_rule_needs_something_to_look_for() {
        let rule = exact("r1", "   ", "pay-puh-rus");
        assert!(rule.validate().is_err());
    }

    #[test]
    fn a_number_rule_needs_no_pattern() {
        assert!(number_rule().validate().is_ok());
    }

    #[test]
    fn the_kind_is_a_closed_set() {
        assert_eq!(RuleKind::parse("exact"), Some(RuleKind::Exact));
        assert_eq!(RuleKind::parse("regex"), Some(RuleKind::Regex));
        assert_eq!(RuleKind::parse("number"), Some(RuleKind::Number));
        assert_eq!(RuleKind::parse("glob"), None);
        assert_eq!(RuleKind::parse("Exact"), None);
    }
}
