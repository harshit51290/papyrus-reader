//! Search: over indexed page text (FTS5), over library metadata, or both.
//!
//! The text index is keyed by `(document_id, page_number)`. Re-indexing a
//! document replaces its previous rows wholesale rather than appending, so a
//! document that changes on disk cannot leave stale hits behind.
//!
//! Everything a caller can reach goes through one entry point, [`search`], which
//! takes a [`SearchScope`] — the union of page / document / library — and a
//! [`SearchTarget`]. The three scopes are one parameter, not three functions,
//! because they share the query parser, the options and the result shape.
//!
//! [`search_document`] remains as the single-document FTS5 primitive that
//! [`search`] delegates to for the in-document scopes, and as the command the
//! frontend already calls.

use std::collections::{BTreeMap, HashMap};

use fuzzy_matcher::skim::SkimMatcherV2;
use fuzzy_matcher::FuzzyMatcher;
use regex::{Regex, RegexBuilder};
use rusqlite::{params, Connection, OptionalExtension};

pub use crate::database::models::{
    MetadataField, SearchDefinition, SearchOptions, SearchScope, SearchTarget,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{saved_words, settings};

/// Which store a hit lives in.
///
/// A page hit, an annotation hit and a dictionary-history hit are three
/// different kinds of thing, and the panel draws them differently. One
/// variant per store, rather than a flag, so a fourth store cannot be added
/// without the compiler saying where it goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchHitSource {
    /// The indexed text of a page.
    #[default]
    Text,
    /// An annotation's note or selected text (feature 549).
    Annotation,
    /// A word the reader looked up in the dictionary (feature 550).
    DictionaryHistory,
}

/// A single search hit, with surrounding context for display.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SearchHit {
    pub document_id: String,
    /// 1-based page number. Zero when the hit is not on a page — a
    /// dictionary-history entry has no page to point at.
    pub page_number: i64,
    /// Matched text with `<b>`-style emphasis markers around the hits.
    pub snippet: String,
    /// Higher is a better match. Negative values are FTS5 bm25 scores.
    pub rank: f64,
    /// Which store the hit came from.
    pub source: SearchHitSource,
    /// The id of the row that matched, when it is not a page: an annotation id
    /// or a dictionary-history entry id. `None` for a page hit.
    pub record_id: Option<String>,
}

/// One hit in a library-wide search.
///
/// A text hit is a place inside a book; a metadata hit is a property of the
/// book itself. They are variants rather than one struct with an optional page,
/// because a metadata hit has no page to point at — an `Option<i64>` would make
/// that a value to forget to set rather than a state the type rules out.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryHit {
    /// A match in a document's indexed page text.
    Text(SearchHit),
    /// A match in a document's library metadata (feature 548).
    Metadata {
        document_id: String,
        /// Which field matched.
        field: MetadataField,
        /// The field's value, with `<mark>` around every match.
        snippet: String,
        /// Higher is a better match.
        score: f64,
    },
}

/// Every hit from one document, with enough context to act on them (feature 547).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DocumentResultGroup {
    pub document_id: String,
    pub title: String,
    pub author: String,
    /// The group's best hit score. Higher is better.
    pub score: f64,
    /// Text hits first, best first; then metadata hits, best first.
    pub hits: Vec<LibraryHit>,
}

/// The result of a [`search`].
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SearchResponse {
    /// Echo of the search that produced these results, so the caller can render
    /// the resolved scope and options rather than the ones it guessed.
    pub definition: SearchDefinition,
    /// One entry per document with at least one hit, best first.
    pub groups: Vec<DocumentResultGroup>,
    /// How many documents are in `groups`.
    pub total_documents: i64,
    /// How many hits are in `groups` in total.
    pub total_hits: i64,
    /// True when a cap dropped hits the index holds. A reader who sees this knows
    /// the list is narrowed rather than complete.
    pub truncated: bool,
}

/// One `field:value` term pulled out of a query (feature 561).
#[derive(Debug, Clone, PartialEq)]
pub struct FieldFilter {
    pub field: MetadataField,
    pub value: String,
}

/// A query split into the part the text index understands and the parts that
/// narrow by metadata.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedQuery {
    /// Bare words, for FTS5. Empty when the query is nothing but field terms.
    pub free_text: String,
    /// `field:value` terms. All of them must hold.
    pub filters: Vec<FieldFilter>,
}

impl ParsedQuery {
    /// True when there is nothing at all to search for.
    pub fn is_empty(&self) -> bool {
        self.free_text.trim().is_empty() && self.filters.is_empty()
    }
}

/// Splits a raw query into free text and `field:value` terms.
///
/// Quoted runs survive as single tokens, so `title:"quantum mechanics"` is one
/// filter rather than two. A colon whose prefix is not a known field is left
/// alone — `12:30`, `see also: chapter 2` and `http://example.com` are all
/// things a reader types without meaning a filter.
///
/// # Errors
/// [`AppError::InvalidArgument`] if a known field is given no value, as in
/// `author:` — that is a half-typed filter, not a search for the word "author".
pub fn parse_query(raw: &str) -> AppResult<ParsedQuery> {
    let mut filters = Vec::new();
    let mut free_text = Vec::new();

    for token in tokenize(raw) {
        match split_filter(&token)? {
            Some(filter) => filters.push(filter),
            None => free_text.push(token),
        }
    }

    Ok(ParsedQuery {
        free_text: free_text.join(" "),
        filters,
    })
}

/// Splits on whitespace, keeping double-quoted runs together.
///
/// The quote characters are kept in the token so that a fully quoted run
/// round-trips unchanged, which is what lets a bare `"` — an operator the FTS5
/// parser would otherwise reject — stay a literal.
fn tokenize(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;

    for ch in raw.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                current.push(ch);
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    out.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        out.push(current);
    }
    out
}

/// Reads one token as a `field:value` term, if it is one.
fn split_filter(token: &str) -> AppResult<Option<FieldFilter>> {
    // A quoted token is a literal the reader chose to quote, `author:"smith"`
    // being the form where the value is the thing in quotes.
    if token.starts_with('"') {
        return Ok(None);
    }
    let Some((keyword, rest)) = token.split_once(':') else {
        return Ok(None);
    };
    let Some(field) = MetadataField::from_keyword(keyword) else {
        return Ok(None);
    };

    let value = unquote(rest.trim());
    if value.is_empty() {
        return Err(AppError::InvalidArgument(format!(
            "field filter '{}' needs a value",
            field.keyword()
        )));
    }

    Ok(Some(FieldFilter {
        field,
        value: value.to_string(),
    }))
}

/// Strips one layer of matching double quotes.
fn unquote(value: &str) -> &str {
    value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(value)
}

// ── The query language (features 557, 558, 559, 560) ─────────────────────

/// A leaf of a boolean query: one phrase of text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TermNode {
    /// The text to match, with any quotes the reader typed still attached.
    pub text: String,
}

/// Two terms and the distance between them (feature 559).
///
/// A pair rather than a string, because "how near" is the whole content of a
/// proximity query: `NEAR` and `NEAR/5` are the same shape with a different
/// number in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProximityQuery {
    /// The term on the left.
    pub left: String,
    /// The term on the right.
    pub right: String,
    /// How many words may sit between the two terms. FTS5's own default is
    /// ten, and the reader may ask for another with `NEAR/n`.
    pub distance: i64,
}

/// The default proximity distance, matching FTS5's own.
pub const DEFAULT_NEAR_DISTANCE: i64 = 10;

/// A node of a parsed boolean query (feature 557).
///
/// A tree rather than a string, because a tree is what makes "the reader typed
/// `a AND (b OR c)`" checkable: the grouping is a shape in the data rather
/// than a convention about operator precedence that every reader of the code
/// has to re-derive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BoolNode {
    /// One phrase of text.
    Term(TermNode),
    /// Two terms within `distance` words of each other (feature 559).
    Proximity(ProximityQuery),
    /// `left AND right`.
    And {
        left: Box<BoolNode>,
        right: Box<BoolNode>,
    },
    /// `left OR right`.
    Or {
        left: Box<BoolNode>,
        right: Box<BoolNode>,
    },
    /// `NOT operand`.
    Not { operand: Box<BoolNode> },
}

/// A parsed boolean query (feature 557).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoolQuery {
    /// The root of the tree.
    pub root: BoolNode,
}

impl BoolQuery {
    /// True when the tree holds an operator, and so is more than one phrase.
    ///
    /// A query of a single term is a phrase search, which FTS5 answers
    /// directly; a query with an operator is a boolean one.
    pub fn is_boolean(&self) -> bool {
        matches!(
            self.root,
            BoolNode::And { .. } | BoolNode::Or { .. } | BoolNode::Not { .. }
        )
    }

    /// The phrases the query looks for, in the order they appear.
    pub fn terms(&self) -> Vec<String> {
        let mut out = Vec::new();
        collect_terms(&self.root, &mut out);
        out
    }

    /// The FTS5 expression this tree derives to.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] if the tree asks for something FTS5
    /// cannot express — a `NOT` with nothing on its left.
    pub fn fts_expression(&self, options: &SearchOptions) -> AppResult<String> {
        derive_expression(&self.root, options)
    }
}

/// Collects the phrases in a tree, in the order they appear.
fn collect_terms(node: &BoolNode, out: &mut Vec<String>) {
    match node {
        BoolNode::Term(term) => out.push(term.text.clone()),
        BoolNode::Proximity(p) => {
            out.push(p.left.clone());
            out.push(p.right.clone());
        }
        BoolNode::And { left, right } | BoolNode::Or { left, right } => {
            collect_terms(left, out);
            collect_terms(right, out);
        }
        BoolNode::Not { operand } => collect_terms(operand, out),
    }
}

/// One token of the boolean grammar.
#[derive(Debug, Clone, PartialEq, Eq)]
enum BoolToken {
    And,
    Or,
    Not,
    Open,
    Close,
    /// `NEAR`, or `NEAR/n` with the reader's own distance.
    Near(i64),
    /// A word, or a quoted run of words.
    Word(String),
}

/// Splits a query into the tokens of the boolean grammar.
///
/// Quoted runs stay together and keep their quote characters, so a quoted
/// `AND` is a word the reader wants to find rather than an operator.
/// Parentheses are tokens of their own, which is why this is not
/// [`tokenize`]: that one splits a query for the field parser, where a
/// parenthesis is an ordinary character.
fn boolean_tokens(text: &str) -> Vec<BoolToken> {
    let mut out: Vec<BoolToken> = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;

    for ch in text.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                current.push(ch);
                started = true;
            }
            '(' if !quoted => {
                push_word(&mut out, &mut current, &mut started);
                out.push(BoolToken::Open);
            }
            ')' if !quoted => {
                push_word(&mut out, &mut current, &mut started);
                out.push(BoolToken::Close);
            }
            c if c.is_whitespace() && !quoted => {
                push_word(&mut out, &mut current, &mut started);
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    push_word(&mut out, &mut current, &mut started);
    out
}

/// Emits the buffered word, if there is one.
fn push_word(out: &mut Vec<BoolToken>, current: &mut String, started: &mut bool) {
    if !*started {
        return;
    }
    let word = std::mem::take(current);
    *started = false;
    out.push(classify_word(word));
}

/// Reads a word as an operator, a proximity marker, or a term.
fn classify_word(word: String) -> BoolToken {
    // A quoted run is always a word, even when it reads like an operator.
    if word.starts_with('"') {
        return BoolToken::Word(word);
    }
    match word.as_str() {
        "AND" => BoolToken::And,
        "OR" => BoolToken::Or,
        "NOT" => BoolToken::Not,
        _ => classify_near(word),
    }
}

/// Reads `NEAR` and `NEAR/n`.
///
/// The distance is the reader's own: `NEAR/3` asks for two terms within
/// three words of each other. A bare `NEAR` takes FTS5's default.
fn classify_near(word: String) -> BoolToken {
    if word == "NEAR" {
        return BoolToken::Near(DEFAULT_NEAR_DISTANCE);
    }
    if let Some(rest) = word.strip_prefix("NEAR/") {
        if let Ok(distance) = rest.parse::<i64>() {
            return BoolToken::Near(distance.clamp(1, 1000));
        }
    }
    BoolToken::Word(word)
}

/// A recursive-descent parser over the boolean grammar.
///
/// Precedence, loosest first: `OR`, then `AND`, then `NOT`, then a term.
/// Parentheses override all of it, which is the whole reason `a AND (b OR c)`
/// and `a OR b AND c` are two different trees rather than one.
struct BoolParser {
    tokens: Vec<BoolToken>,
    position: usize,
}

impl BoolParser {
    fn new(text: &str) -> Self {
        Self {
            tokens: boolean_tokens(text),
            position: 0,
        }
    }

    fn peek(&self) -> Option<&BoolToken> {
        self.tokens.get(self.position)
    }

    fn parse(mut self) -> AppResult<BoolNode> {
        let node = self.parse_or()?;
        if self.position < self.tokens.len() {
            return Err(AppError::InvalidArgument(
                "the query has more in it than a boolean search can read".into(),
            ));
        }
        Ok(node)
    }

    fn parse_or(&mut self) -> AppResult<BoolNode> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(BoolToken::Or)) {
            self.position += 1;
            let right = self.parse_and()?;
            left = BoolNode::Or {
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> AppResult<BoolNode> {
        let mut left = self.parse_unary()?;
        while matches!(self.peek(), Some(BoolToken::And)) {
            self.position += 1;
            let right = self.parse_unary()?;
            left = BoolNode::And {
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> AppResult<BoolNode> {
        if matches!(self.peek(), Some(BoolToken::Not)) {
            self.position += 1;
            let operand = self.parse_unary()?;
            return Ok(BoolNode::Not {
                operand: Box::new(operand),
            });
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> AppResult<BoolNode> {
        match self.peek().cloned() {
            Some(BoolToken::Open) => {
                self.position += 1;
                let node = self.parse_or()?;
                if !matches!(self.peek(), Some(BoolToken::Close)) {
                    return Err(AppError::InvalidArgument(
                        "a parenthesis in the query is not closed".into(),
                    ));
                }
                self.position += 1;
                Ok(node)
            }
            Some(BoolToken::Word(_)) => {
                let words = self.collect_words();
                if let Some(BoolToken::Near(distance)) = self.peek().cloned() {
                    self.position += 1;
                    let right = self.collect_words();
                    if right.is_empty() {
                        return Err(AppError::InvalidArgument(
                            "a NEAR needs a word after it".into(),
                        ));
                    }
                    return Ok(BoolNode::Proximity(ProximityQuery {
                        left: words.join(" "),
                        right: right.join(" "),
                        distance,
                    }));
                }
                Ok(BoolNode::Term(TermNode {
                    text: words.join(" "),
                }))
            }
            _ => Err(AppError::InvalidArgument(
                "the query is not a complete search".into(),
            )),
        }
    }

    /// Collects the run of words that forms one term.
    fn collect_words(&mut self) -> Vec<String> {
        let mut words = Vec::new();
        while let Some(BoolToken::Word(word)) = self.peek().cloned() {
            words.push(word);
            self.position += 1;
        }
        words
    }
}

/// Parses a query into a boolean tree (feature 557).
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is not a complete boolean
/// expression — a dangling operator, an unclosed parenthesis, or nothing at
/// all.
pub fn boolean_query(text: &str) -> AppResult<BoolQuery> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    Ok(BoolQuery {
        root: BoolParser::new(trimmed).parse()?,
    })
}

/// Parses the proximity expression in a query (feature 559).
///
/// # Errors
/// [`AppError::InvalidArgument`] if the text holds no `NEAR` expression.
pub fn proximity_query(text: &str) -> AppResult<ProximityQuery> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    let root = BoolParser::new(trimmed).parse()?;
    find_proximity(&root)
        .cloned()
        .ok_or_else(|| AppError::InvalidArgument("the query has no NEAR expression in it".into()))
}

/// Finds the first proximity expression in a tree.
fn find_proximity(node: &BoolNode) -> Option<&ProximityQuery> {
    match node {
        BoolNode::Proximity(p) => Some(p),
        BoolNode::Term(_) => None,
        BoolNode::And { left, right } | BoolNode::Or { left, right } => {
            find_proximity(left).or_else(|| find_proximity(right))
        }
        BoolNode::Not { operand } => find_proximity(operand),
    }
}

/// Derives the FTS5 expression for a node (feature 557).
///
/// The expression is *derived*, never taken from the reader: a query string
/// that reached SQLite unescaped would be a syntax error at best and a
/// different query at worst.
fn derive_expression(node: &BoolNode, options: &SearchOptions) -> AppResult<String> {
    match node {
        BoolNode::Term(term) => term_expression(&term.text, options),
        BoolNode::Proximity(p) => Ok(format!(
            // FTS5 writes the two phrases side by side and the distance after
            // a comma: `NEAR("a" "b", 3)`.
            "NEAR({} {}, {})",
            phrase_expression(&p.left),
            phrase_expression(&p.right),
            p.distance
        )),
        BoolNode::And { left, right } => {
            // `a AND NOT b` is FTS5's own `a NOT b`, and AND does not care
            // which side the negation is on.
            if let Some((kept, excluded)) = negated_part(left, right) {
                return Ok(format!(
                    "({} NOT {})",
                    derive_expression(kept, options)?,
                    derive_expression(excluded, options)?
                ));
            }
            Ok(format!(
                "({} AND {})",
                derive_expression(left, options)?,
                derive_expression(right, options)?
            ))
        }
        BoolNode::Or { left, right } => {
            // FTS5's `NOT` is binary, so "this OR that but not the other" has
            // no expression. Saying so is better than quietly searching for
            // something else.
            if contains_not(left) || contains_not(right) {
                return Err(AppError::InvalidArgument(
                    "NOT cannot be used inside an OR — write `term AND NOT term`".into(),
                ));
            }
            Ok(format!(
                "({} OR {})",
                derive_expression(left, options)?,
                derive_expression(right, options)?
            ))
        }
        BoolNode::Not { .. } => Err(AppError::InvalidArgument(
            "NOT needs a term on its left — write `term AND NOT term`".into(),
        )),
    }
}

/// The pair to hand to FTS5's binary `NOT`, if the conjunction has one.
///
/// `a AND NOT b` and `NOT b AND a` are the same search, so the side the
/// negation is on does not matter.
fn negated_part<'a>(
    left: &'a BoolNode,
    right: &'a BoolNode,
) -> Option<(&'a BoolNode, &'a BoolNode)> {
    if let BoolNode::Not { operand } = right {
        return Some((left, unwrap_double_negation(operand)));
    }
    if let BoolNode::Not { operand } = left {
        return Some((right, unwrap_double_negation(operand)));
    }
    None
}

/// The operand of a negation, with a double negation collapsed.
fn unwrap_double_negation(node: &BoolNode) -> &BoolNode {
    match node {
        BoolNode::Not { operand } => operand,
        other => other,
    }
}

/// Whether a tree holds a negation.
fn contains_not(node: &BoolNode) -> bool {
    match node {
        BoolNode::Term(_) | BoolNode::Proximity(_) => false,
        BoolNode::Not { .. } => true,
        BoolNode::And { left, right } | BoolNode::Or { left, right } => {
            contains_not(left) || contains_not(right)
        }
    }
}

/// Builds the FTS5 expression for one term.
///
/// Quoting rules: `"` is doubled, and a phrase may not be empty. A trailing
/// `*` is the reader's own wildcard and asks FTS5 for a prefix match
/// (feature 560).
///
/// The whole-word option asks for each word as its own token rather than for
/// one phrase. It does *not* ask for a prefix: `"cat"*` matches
/// `concatenate`, which is the opposite of what "whole word" means.
fn term_expression(text: &str, options: &SearchOptions) -> AppResult<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }

    if let Some(prefix) = trimmed.strip_suffix('*') {
        let prefix = prefix.trim();
        if !prefix.is_empty() {
            return Ok(format!("\"{}\"*", escape_fts(unquote(prefix))));
        }
    }

    if options.whole_word {
        let parts: Vec<String> = tokenize(trimmed)
            .iter()
            .map(|t| format!("\"{}\"", escape_fts(unquote(t))))
            .collect();
        if parts.is_empty() {
            return Err(AppError::InvalidArgument("search query is empty".into()));
        }
        return Ok(parts.join(" AND "));
    }

    Ok(format!("\"{}\"", escape_fts(unquote(trimmed))))
}

/// Builds the FTS5 expression for a phrase, with no options applied.
///
/// Used inside `NEAR(...)`, where FTS5 wants two phrases and nothing else.
fn phrase_expression(text: &str) -> String {
    format!("\"{}\"", escape_fts(unquote(text.trim())))
}

/// Escapes a string for an FTS5 phrase.
///
/// FTS5 doubles a `"` inside a string rather than ending it, so this escape is
/// the only thing standing between a reader's quotation mark and a query that
/// means something else.
fn escape_fts(text: &str) -> String {
    text.replace('"', "\"\"")
}

/// The FTS5 expression for a reader's query.
///
/// A query that reads as a boolean expression is compiled from its tree; one
/// that does not — a bare word, a phrase, a lone `NOT` — is read as the
/// literal text it is. That is what makes searching for the word "AND" find
/// the documents that contain it instead of failing.
fn match_expression(query: &str, options: &SearchOptions) -> AppResult<String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    let tree = match boolean_query(trimmed) {
        Ok(tree) => tree,
        Err(_) => BoolQuery {
            root: BoolNode::Term(TermNode {
                text: trimmed.to_string(),
            }),
        },
    };
    tree.fts_expression(options)
}

/// Builds the pattern a metadata value is matched against.
///
/// The needle is escaped, so a reader typing `%` or `_` searches for those
/// characters instead of for a wildcard, and a `'` cannot escape the literal.
/// The same pattern decides *whether* a field matches and *which characters get
/// marked up*, so the filter and the snippet can never disagree.
///
/// `case_sensitive` is honoured exactly here, because this is the only place a
/// metadata match is decided.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the term is blank.
fn metadata_pattern(needle: &str, options: &SearchOptions) -> AppResult<Regex> {
    let needle = needle.trim();
    if needle.is_empty() {
        return Err(AppError::InvalidArgument("search term is empty".into()));
    }

    let escaped = regex::escape(needle);
    let pattern = if options.whole_word {
        format!(r"\b(?:{escaped})\b")
    } else {
        escaped
    };

    RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|e| AppError::InvalidArgument(format!("search term is not usable: {e}")))
}

/// Wraps every match of `pattern` in `<mark>` markers.
fn mark_matches(haystack: &str, pattern: &Regex) -> String {
    let mut out = String::with_capacity(haystack.len() + 16);
    let mut cursor = 0;
    for found in pattern.find_iter(haystack) {
        out.push_str(&haystack[cursor..found.start()]);
        out.push_str("<mark>");
        out.push_str(found.as_str());
        out.push_str("</mark>");
        cursor = found.end();
    }
    out.push_str(&haystack[cursor..]);
    out
}

/// Ranks a metadata match. Higher is better.
///
/// Containment — not this score — decides whether a field matched, so the exact
/// answer to "does it match" never depends on a fuzzy heuristic. This only
/// orders the matches that already qualify, weighted by how much the field is
/// worth.
///
/// The score is scaled into 0..1 because the library-metadata weightings
/// (1.0 for a title, 0.5 for a creator) are the numbers a reader-facing order is
/// reasoned about in, and a raw rank out of a few hundred would swamp them.
fn metadata_score(
    haystack: &str,
    needle: &str,
    field: MetadataField,
    options: &SearchOptions,
) -> f64 {
    // SkimMatcher's smart-case rule keys off the needle's own capitals rather
    // than accepting a hard flag; that only affects the ordering here.
    let matcher = if options.case_sensitive {
        SkimMatcherV2::default().smart_case()
    } else {
        SkimMatcherV2::default()
    };
    let raw = matcher.fuzzy_match(haystack, needle).unwrap_or(0);
    (raw as f64 / 1000.0).min(1.0) * field.weight()
}

/// Searches indexed text within one document.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty or whitespace-only.
pub fn search_document(
    db: &Database,
    document_id: &str,
    query: &str,
    options: &SearchOptions,
) -> AppResult<Vec<SearchHit>> {
    let limit = options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 1000);

    // A regular expression is not something the FTS5 index can answer, so it
    // takes a different path: the indexed text is read and matched directly.
    if options.regex {
        let scope = SearchScope::Document {
            document_id: document_id.to_string(),
        };
        let batch = regex_text_hits(db, &scope, options, query)?;
        return Ok(batch
            .hits
            .into_iter()
            .map(|row| SearchHit {
                document_id: row.document_id,
                page_number: row.page_number,
                snippet: row.snippet,
                rank: row.rank,
                source: SearchHitSource::Text,
                record_id: None,
            })
            .collect());
    }

    let match_expr = match_expression(query, options)?;
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    // FTS5 evaluates MATCH across the whole virtual table, so the document
    // filter has to be part of the WHERE clause — filtering in Rust would let
    // the LIMIT truncate away the document's own hits.
    //
    // Column indices for snippet() are 0-based over the declared columns:
    // 0 = document_id, 1 = page_number, 2 = content.
    let mut sql = String::from(
        "SELECT document_id, page_number, \
               snippet(search_index, 2, '<mark>', '</mark>', '…', 12), rank, content \
         FROM search_index \
         WHERE search_index MATCH ?1 AND document_id = ?2",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> =
        vec![Box::new(match_expr), Box::new(document_id.to_string())];

    if let Some(page) = options.page {
        sql.push_str(&format!(" AND page_number = ?{}", args.len() + 1));
        args.push(Box::new(page));
    }
    sql.push_str(&format!(" ORDER BY rank LIMIT ?{}", args.len() + 1));
    args.push(Box::new(limit));

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok((
            SearchHit {
                document_id: row.get(0)?,
                page_number: row.get(1)?,
                snippet: row.get(2)?,
                rank: row.get(3)?,
                source: SearchHitSource::Text,
                record_id: None,
            },
            row.get::<_, String>(4)?,
        ))
    })?;

    let hits: Vec<(SearchHit, String)> = rows.collect::<rusqlite::Result<Vec<_>>>()?;

    // The index's tokenizer folds case, so "match case" cannot be asked of it.
    // The index finds the rows and this decides which of them the reader
    // meant; without it the control would be one that does nothing.
    let filter = case_filter(query, options)?;
    Ok(hits
        .into_iter()
        .filter(|(_, content)| match &filter {
            Some(filter) => filter.is_match(content),
            None => true,
        })
        .map(|(hit, _)| hit)
        .collect())
}

/// Default cap on hits returned across a whole search.
const DEFAULT_LIMIT: i64 = 200;

/// Default cap on hits returned from any one document.
///
/// Five is enough to see that a book discusses a topic and to open it at the
/// right page, and small enough that one very repetitive book cannot fill the
/// list and hide the rest of the library.
const DEFAULT_PER_DOCUMENT_LIMIT: i64 = 5;

/// Accumulates a document's hits while the search runs.
#[derive(Debug, Default)]
struct GroupBuilder {
    title: String,
    author: String,
    /// `(score, hit)` where score is the negated bm25 rank, so higher is better
    /// and both kinds of hit sort the same way up.
    text: Vec<(f64, SearchHit)>,
    /// `(score, field keyword, hit)`. The keyword is carried only to break ties
    /// deterministically.
    metadata: Vec<(f64, &'static str, LibraryHit)>,
}

impl GroupBuilder {
    fn push_text(&mut self, hits: Vec<SearchHit>) {
        for hit in hits {
            self.text.push((-hit.rank, hit));
        }
    }

    fn push_metadata(&mut self, score: f64, keyword: &'static str, hit: LibraryHit) {
        self.metadata.push((score, keyword, hit));
    }

    /// Best score in the group, or `None` when it has no hits.
    fn best(&self) -> Option<f64> {
        let text = self
            .text
            .iter()
            .map(|(score, _)| *score)
            .fold(None, |a, b| Some(a.map_or(b, |a: f64| a.max(b))));
        let metadata = self
            .metadata
            .iter()
            .map(|(score, _, _)| *score)
            .fold(None, |a, b| Some(a.map_or(b, |a: f64| a.max(b))));
        match (text, metadata) {
            (Some(t), Some(m)) => Some(t.max(m)),
            (Some(t), None) => Some(t),
            (None, Some(m)) => Some(m),
            (None, None) => None,
        }
    }

    /// Assembles the group, keeping at most `per_document` hits.
    ///
    /// Returns whether any candidate was dropped, so the caller can report a
    /// narrowed list as narrowed instead of presenting it as complete.
    fn finish(self, document_id: String, per_document: usize) -> (DocumentResultGroup, bool) {
        let candidates = self.text.len() + self.metadata.len();
        let score = self.best();

        let mut text = self.text;
        let mut metadata = self.metadata;
        // Descending score, then field keyword. Ties therefore come back in the
        // same order every time rather than in whatever order the query
        // happened to produce.
        text.sort_by(|a, b| b.0.total_cmp(&a.0));
        metadata.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));

        let mut hits: Vec<LibraryHit> = text
            .into_iter()
            .take(per_document)
            .map(|(_, hit)| LibraryHit::Text(hit))
            .collect();
        hits.extend(
            metadata
                .into_iter()
                .take(per_document)
                .map(|(_, _, hit)| hit),
        );

        let dropped = candidates > hits.len();

        (
            DocumentResultGroup {
                document_id,
                score: score.unwrap_or(0.0),
                title: self.title,
                author: self.author,
                hits,
            },
            dropped,
        )
    }
}

/// One metadata hit, with the document labels the result group needs.
struct MetadataHitRow {
    document_id: String,
    title: String,
    author: String,
    score: f64,
    keyword: &'static str,
    hit: LibraryHit,
}

/// Runs a search across whichever documents [`SearchScope`] names, over
/// whichever of page text and library metadata [`SearchTarget`] names.
///
/// This is the only place a scope is interpreted. It is also the only reader of
/// [`SearchOptions::page`], and it reads that field to *build* a
/// [`SearchScope::Page`] — a document-scoped search therefore cannot be silently
/// narrowed by a page left over from an earlier query.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty, is nothing but FTS5
/// syntax it cannot accept, asks for a regex, or has a `field:` term with no
/// value.
pub fn search(db: &Database, definition: &SearchDefinition) -> AppResult<SearchResponse> {
    let parsed = parse_query(&definition.query)?;
    if parsed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }

    let wants_text = matches!(definition.target, SearchTarget::Text | SearchTarget::All);
    let wants_metadata = matches!(
        definition.target,
        SearchTarget::Metadata | SearchTarget::All
    );

    let overall = definition
        .options
        .limit
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, 1000) as usize;

    // The per-document cap exists so one chatty book cannot hide the rest of the
    // library. Once the scope already names a single document there is nothing to
    // hide, and capping there would silently change what an in-document search
    // returns. A collection is still many books, so it caps like the library
    // does (feature 599).
    let per_document = match definition.scope {
        SearchScope::Library | SearchScope::Collection { .. } => definition
            .options
            .per_document_limit
            .unwrap_or(DEFAULT_PER_DOCUMENT_LIMIT)
            .clamp(1, 1000)
            as usize,
        SearchScope::Document { .. } | SearchScope::Page { .. } => usize::MAX,
    };

    let mut builders: BTreeMap<String, GroupBuilder> = BTreeMap::new();
    // Reported, not hidden: a reader who sees `truncated` knows the list is
    // narrowed rather than the whole truth.
    let mut truncated = false;

    if wants_text && !parsed.free_text.trim().is_empty() {
        if definition.options.regex {
            // FTS5 has no regular expressions, so the indexed text is read
            // and matched directly. The scope is still the only thing that
            // says how far the search reaches.
            let batch = regex_text_hits(
                db,
                &definition.scope,
                &definition.options,
                &parsed.free_text,
            )?;
            truncated |= batch.truncated;
            push_text_rows(&mut builders, batch.hits);
        } else {
            match &definition.scope {
                // One bundled query path serves the library and a collection
                // alike: a collection only narrows the reach (feature 599).
                SearchScope::Library | SearchScope::Collection { .. } => {
                    let batch = library_text_hits(db, &parsed, definition, overall)?;
                    truncated |= batch.truncated;
                    push_text_rows(&mut builders, batch.hits);
                }
                SearchScope::Document { document_id } => {
                    let (title, author) = document_label(db, document_id)?;
                    let mut options = definition.options.clone();
                    options.page = None;
                    let hits = search_document(db, document_id, &parsed.free_text, &options)?;
                    if !hits.is_empty() {
                        let builder = builders.entry(document_id.clone()).or_default();
                        builder.title = title;
                        builder.author = author;
                        builder.push_text(hits);
                    }
                }
                SearchScope::Page {
                    document_id,
                    page_number,
                } => {
                    let (title, author) = document_label(db, document_id)?;
                    let mut options = definition.options.clone();
                    options.page = Some(*page_number);
                    let hits = search_document(db, document_id, &parsed.free_text, &options)?;
                    if !hits.is_empty() {
                        let builder = builders.entry(document_id.clone()).or_default();
                        builder.title = title;
                        builder.author = author;
                        builder.push_text(hits);
                    }
                }
            }
        }
    }

    if wants_metadata {
        for row in metadata_hits(db, definition, &parsed)? {
            let builder = builders.entry(row.document_id.clone()).or_default();
            builder.title = row.title;
            builder.author = row.author;
            builder.push_metadata(row.score, row.keyword, row.hit);
        }
    }

    let mut groups: Vec<DocumentResultGroup> = Vec::with_capacity(builders.len());
    for (document_id, builder) in builders {
        let (group, dropped) = builder.finish(document_id, per_document);
        truncated |= dropped;
        groups.push(group);
    }

    // Documents that matched in the page text lead, because a match in a page is
    // the answer to "where does this book say so"; a metadata-only match leads
    // nothing, so it follows. Scores are never compared across the two kinds —
    // bm25 and a fuzzy ratio are not the same unit.
    groups.sort_by(|a, b| {
        let a_text = a.hits.iter().any(|h| matches!(h, LibraryHit::Text(_)));
        let b_text = b.hits.iter().any(|h| matches!(h, LibraryHit::Text(_)));
        match (a_text, b_text) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => b
                .score
                .total_cmp(&a.score)
                .then_with(|| a.title.cmp(&b.title)),
        }
    });

    if groups.len() > overall {
        groups.truncate(overall);
        truncated = true;
    }

    Ok(SearchResponse {
        definition: definition.clone(),
        total_documents: groups.len() as i64,
        total_hits: groups.iter().map(|g| g.hits.len() as i64).sum(),
        truncated,
        groups,
    })
}

/// Files a batch of text hits into the result groups.
///
/// One place, so the FTS5 path and the regular-expression path cannot drift
/// apart in how a hit becomes a group.
fn push_text_rows(builders: &mut BTreeMap<String, GroupBuilder>, rows: Vec<SearchHitRow>) {
    for row in rows {
        let builder = builders.entry(row.document_id.clone()).or_default();
        builder.title = row.title;
        builder.author = row.author;
        builder.push_text(vec![SearchHit {
            document_id: row.document_id,
            page_number: row.page_number,
            snippet: row.snippet,
            rank: row.rank,
            source: SearchHitSource::Text,
            record_id: None,
        }]);
    }
}

/// Runs a search at any scope, with the options the reader chose.
///
/// The one entry point the rest of the app uses, so the scope, the options and
/// the query are interpreted in exactly one place.
pub fn search_with_options(
    db: &Database,
    scope: &SearchScope,
    options: &SearchOptions,
    query: &str,
) -> AppResult<SearchResponse> {
    let definition = SearchDefinition {
        query: query.to_string(),
        scope: scope.clone(),
        target: SearchTarget::All,
        options: options.clone(),
    };
    search(db, &definition)
}

/// Searches the indexed text with a regular expression (feature 545).
///
/// FTS5 has no regular expressions, so this path reads the text it has and
/// matches it with the `regex` crate. It is a scan rather than an index
/// lookup: a pattern has to be tried against every page in scope, which is
/// the price of a regular expression and the reason the option is off by
/// default. A collection (feature 599) narrows the scan to its members the
/// same way it narrows the FTS5 path.
fn regex_text_hits(
    db: &Database,
    scope: &SearchScope,
    options: &SearchOptions,
    pattern: &str,
) -> AppResult<TextHitBatch> {
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    let regex = RegexBuilder::new(pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|e| AppError::InvalidArgument(format!("search pattern is not usable: {e}")))?;

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut sql = String::from(
        "SELECT search_index.document_id, search_index.page_number, search_index.content, \
                documents.title, documents.author \
         FROM search_index \
         JOIN documents ON documents.id = search_index.document_id",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    match scope {
        SearchScope::Library => {}
        SearchScope::Document { document_id } => {
            sql.push_str(" WHERE search_index.document_id = ?1");
            args.push(Box::new(document_id.clone()));
        }
        SearchScope::Page {
            document_id,
            page_number,
        } => {
            sql.push_str(" WHERE search_index.document_id = ?1 AND search_index.page_number = ?2");
            args.push(Box::new(document_id.clone()));
            args.push(Box::new(*page_number));
        }
        // (feature 599) A collection's members by subquery — the same shape the
        // FTS5 path uses, so no list of ids is ever built in Rust.
        SearchScope::Collection { collection_id } => {
            sql.push_str(
                " WHERE search_index.document_id IN ( \
                 SELECT document_id FROM document_collections WHERE collection_id = ?1)",
            );
            args.push(Box::new(collection_id.clone()));
        }
    }

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;

    let mut hits: Vec<SearchHitRow> = Vec::new();
    for row in rows {
        let (document_id, page_number, content, title, author) = row?;
        let count = regex.find_iter(&content).count();
        if count == 0 {
            continue;
        }
        hits.push(SearchHitRow {
            document_id,
            page_number,
            snippet: windowed_snippet(&content, &regex),
            // More matches is a better match, and the sign matches FTS5's
            // convention of a lower rank being a better one.
            rank: -(count as f64),
            title,
            author,
        });
    }
    drop(stmt);

    // The per-document cap keeps one repetitive document from filling the
    // list, exactly as it does for the FTS5 path. A collection caps like the
    // library: it is still many books (feature 599).
    let per_document = match scope {
        SearchScope::Library | SearchScope::Collection { .. } => options
            .per_document_limit
            .unwrap_or(DEFAULT_PER_DOCUMENT_LIMIT)
            .clamp(1, 1000)
            as usize,
        SearchScope::Document { .. } | SearchScope::Page { .. } => usize::MAX,
    };
    let overall = options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 1000) as usize;

    let found = hits.len();
    hits.sort_by(|a, b| a.rank.total_cmp(&b.rank));
    let mut kept: Vec<SearchHitRow> = Vec::with_capacity(found.min(overall));
    let mut seen: HashMap<String, usize> = HashMap::new();
    for hit in hits {
        let count = seen.entry(hit.document_id.clone()).or_insert(0);
        if *count >= per_document {
            continue;
        }
        *count += 1;
        kept.push(hit);
        if kept.len() >= overall {
            break;
        }
    }

    Ok(TextHitBatch {
        truncated: kept.len() < found,
        hits: kept,
    })
}

/// A snippet of a page around its first match, with every match inside the
/// window marked.
///
/// The same shape FTS5's own `snippet()` produces — `<mark>` markers and an
/// ellipsis at each cut — so a reader cannot tell which path produced the
/// text they are reading.
fn windowed_snippet(content: &str, pattern: &Regex) -> String {
    /// How many characters of context sit either side of the match.
    const CONTEXT: usize = 60;

    let Some(first) = pattern.find(content) else {
        return content.chars().take(CONTEXT).collect();
    };

    let start_char = content[..first.start()].chars().count();
    let end_char = start_char + first.as_str().chars().count();
    let chars: Vec<char> = content.chars().collect();
    let from = start_char.saturating_sub(CONTEXT);
    let to = (end_char + CONTEXT).min(chars.len());

    let slice: String = chars[from..to].iter().collect();
    let marked = mark_matches(&slice, pattern);
    let prefix = if from > 0 { "…" } else { "" };
    let suffix = if to < chars.len() { "…" } else { "" };
    format!("{prefix}{marked}{suffix}")
}

/// A pattern that matches the terms of a query, for marking a snippet.
///
/// The terms come from the parsed tree, so a boolean query marks the words it
/// actually looks for rather than its operators.
fn terms_pattern(query: &str, options: &SearchOptions) -> AppResult<Option<Regex>> {
    let terms = match boolean_query(query) {
        Ok(tree) => tree.terms(),
        Err(_) => vec![query.trim().to_string()],
    };
    let parts: Vec<String> = terms
        .iter()
        .map(|t| regex::escape(unquote(t.trim())))
        .filter(|t| !t.is_empty())
        .collect();
    if parts.is_empty() {
        return Ok(None);
    }
    let joined = parts.join("|");
    let pattern = if options.whole_word {
        format!(r"\b(?:{joined})\b")
    } else {
        joined
    };
    let regex = RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|e| AppError::InvalidArgument(format!("search term is not usable: {e}")))?;
    Ok(Some(regex))
}

/// The pattern that decides which of the rows a match found the reader meant.
///
/// FTS5's tokenizer folds case, so a case-sensitive search cannot be asked of
/// the index: the index finds the rows, and this decides which of them the
/// reader meant. `None` when the reader did not ask for case to matter, in
/// which case every row the index found is a row the reader wanted.
fn case_filter(query: &str, options: &SearchOptions) -> AppResult<Option<Regex>> {
    if !options.case_sensitive {
        return Ok(None);
    }
    terms_pattern(query, options)
}

// ── The annotations and the dictionary history (features 549, 550) ───────

/// Searches the reader's annotations (feature 549).
///
/// The annotation index is a second FTS5 table over the notes and the
/// selected text of every mark, and this search speaks the same query
/// language as the page search, so `cat AND dog` means the same thing in
/// both places.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty or is not a usable
/// expression.
pub fn search_annotations(
    db: &Database,
    query: &str,
    options: &SearchOptions,
) -> AppResult<Vec<SearchHit>> {
    search_annotations_in(db, None, query, options)
}

/// Searches one document's annotations (feature 549).
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty or is not a usable
/// expression.
pub fn search_annotations_in(
    db: &Database,
    document_id: Option<&str>,
    query: &str,
    options: &SearchOptions,
) -> AppResult<Vec<SearchHit>> {
    let expression = match_expression(query, options)?;
    let limit = options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 1000);

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut sql = String::from(
        "SELECT s.annotation_id, s.document_id, a.page_number, a.content, a.selected_text \
         FROM annotation_search s \
         JOIN annotations a ON a.id = s.annotation_id \
         WHERE annotation_search MATCH ?1 AND a.deleted_at IS NULL",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(expression)];
    if let Some(document_id) = document_id {
        sql.push_str(" AND s.document_id = ?2");
        args.push(Box::new(document_id.to_string()));
    }
    if options.case_sensitive {
        sql.push_str(" AND annotation_search ?1");
    }
    sql.push_str(&format!(" ORDER BY rank LIMIT ?{}", args.len() + 1));
    args.push(Box::new(limit));

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;

    let pattern = terms_pattern(query, options)?;
    let mut out: Vec<SearchHit> = Vec::new();
    for row in rows {
        let (annotation_id, document_id, page_number, content, selected_text) = row?;
        // The note is what the reader wrote, so it leads; the passage the
        // mark covers is the fallback.
        let text = if content.trim().is_empty() {
            selected_text.as_str()
        } else {
            content.as_str()
        };
        out.push(SearchHit {
            document_id,
            page_number,
            snippet: match &pattern {
                Some(pattern) => mark_matches(text, pattern),
                None => text.to_string(),
            },
            rank: 0.0,
            source: SearchHitSource::Annotation,
            record_id: Some(annotation_id),
        });
    }
    Ok(out)
}

/// Searches the reader's dictionary lookup history (feature 550).
///
/// The history is a list of words, not an index, so this is a match against
/// the words themselves. A word the reader looked up and did not find is in
/// the history too, and is in here too: "what did I look up before?" is the
/// question this answers.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty.
pub fn search_dictionary_history(
    db: &Database,
    query: &str,
    options: &SearchOptions,
) -> AppResult<Vec<SearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    let Some(pattern) = terms_pattern(trimmed, options)? else {
        return Ok(Vec::new());
    };

    let entries = saved_words::list_lookup_history(db)?;
    let limit = options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 1000);

    let mut out: Vec<SearchHit> = Vec::new();
    for entry in entries {
        if !pattern.is_match(&entry.headword) {
            continue;
        }
        out.push(SearchHit {
            document_id: String::new(),
            // A looked-up word is not on a page, so there is no page to point
            // at. Zero is not a page number.
            page_number: 0,
            snippet: mark_matches(&entry.headword, &pattern),
            rank: 0.0,
            source: SearchHitSource::DictionaryHistory,
            record_id: Some(entry.id),
        });
        if out.len() as i64 >= limit {
            break;
        }
    }
    Ok(out)
}

// ── The index itself (features 565, 568, 569) ────────────────────────────

/// The settings key holding the paths excluded from indexing.
const EXCLUDED_PATHS_KEY: &str = "search.index.excluded_paths";

/// The settings key holding the time the index was last built.
const LAST_INDEXED_KEY: &str = "search.index.last_indexed_at";

/// What the search index holds (feature 565).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct IndexStatus {
    /// Documents with at least one indexed page.
    pub documents_indexed: i64,
    /// Pages in the index.
    pub pages_indexed: i64,
    /// Documents in the library.
    pub documents_total: i64,
    /// Documents with no indexed text yet: still waiting to be indexed
    /// (feature 566).
    pub documents_pending: i64,
    /// Paths the reader has excluded from indexing (feature 569).
    pub excluded_paths: i64,
    /// When the index was last built or rebuilt.
    pub last_indexed_at: Option<String>,
}

/// Reads what the search index holds (feature 565).
pub fn index_status(db: &Database) -> AppResult<IndexStatus> {
    // The counts are read in one block and the guard is dropped before the
    // settings are read: the connection is behind a mutex, and taking it
    // twice would wait for itself.
    let (pages_indexed, documents_indexed, documents_total) = {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let pages: i64 = conn.query_row("SELECT COUNT(*) FROM search_index", [], |r| r.get(0))?;
        let documents: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT document_id) FROM search_index",
            [],
            |r| r.get(0),
        )?;
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))?;
        (pages, documents, total)
    };

    let excluded = list_excluded(db)?;
    let last_indexed_at = settings::get(db, LAST_INDEXED_KEY)?.map(|setting| setting.value);

    Ok(IndexStatus {
        documents_indexed,
        pages_indexed,
        documents_total,
        documents_pending: (documents_total - documents_indexed).max(0),
        excluded_paths: excluded.len() as i64,
        last_indexed_at,
    })
}

/// Rebuilds the search index from the text already in the database (feature 568).
///
/// This is a re-index, not a re-parse: the page text lives in the FTS5 table,
/// so the rebuild reads it out and writes it back. That is what makes it safe
/// to run at any time — it cannot fail because a PDF has moved — and what
/// recovers an index whose contents have drifted.
pub fn rebuild_index(db: &Database) -> AppResult<IndexStatus> {
    let now = {
        let mut conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let tx = conn.transaction()?;

        let rows: Vec<(String, i64, String)> = {
            let mut stmt =
                tx.prepare("SELECT document_id, page_number, content FROM search_index")?;
            let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };

        tx.execute("DELETE FROM search_index", [])?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO search_index (document_id, page_number, content) \
                 VALUES (?1, ?2, ?3)",
            )?;
            for (document_id, page_number, content) in rows {
                if content.trim().is_empty() {
                    continue;
                }
                stmt.execute(params![document_id, page_number, content])?;
            }
        }
        tx.commit()?;
        conn.query_row("SELECT datetime('now')", [], |row| row.get::<_, String>(0))?
    };

    settings::set(db, LAST_INDEXED_KEY, &now)?;
    index_status(db)
}

/// Excludes a path from indexing (feature 569).
///
/// The exclusion is a path prefix, so excluding a folder keeps everything
/// under it out of the index.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the path is blank.
pub fn exclude_from_index(db: &Database, path: &str) -> AppResult<()> {
    let path = path.trim();
    if path.is_empty() {
        return Err(AppError::InvalidArgument(
            "an excluded path cannot be blank".into(),
        ));
    }
    let mut paths = list_excluded(db)?;
    if !paths.iter().any(|existing| existing == path) {
        paths.push(path.to_string());
        paths.sort();
        settings::set_json(db, EXCLUDED_PATHS_KEY, &paths)?;
    }
    Ok(())
}

/// The paths excluded from indexing (feature 569).
pub fn list_excluded(db: &Database) -> AppResult<Vec<String>> {
    let Some(setting) = settings::get(db, EXCLUDED_PATHS_KEY)? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&setting.value)?)
}

// ── Phrases that repeat, and documents that quote (features 587, 588) ─────

/// A phrase that appears in more than one document (feature 587).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DuplicatePhrase {
    /// The repeated phrase.
    pub phrase: String,
    /// The document it was found in.
    pub document_id: String,
    /// The document's title.
    pub title: String,
    /// The document's author.
    pub author: String,
    /// The 1-based pages it appears on.
    pub pages: Vec<i64>,
    /// How many times it occurs across the whole library.
    pub occurrences: i64,
}

/// Finds the documents a phrase appears in (feature 587).
///
/// A phrase only one document contains is not a duplicate, so it is not
/// reported: the list is empty unless the phrase really does appear in more
/// than one place.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the phrase is empty.
pub fn find_duplicated_phrases(
    db: &Database,
    phrase: &str,
    limit: Option<i64>,
) -> AppResult<Vec<DuplicatePhrase>> {
    let trimmed = phrase.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    let expression = term_expression(trimmed, &SearchOptions::default())?;
    let cap = limit.filter(|l| *l > 0).unwrap_or(50).min(500) as usize;

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT search_index.document_id, search_index.page_number, documents.title, documents.author \
         FROM search_index \
         JOIN documents ON documents.id = search_index.document_id \
         WHERE search_index MATCH ?1 \
         ORDER BY search_index.document_id, search_index.page_number",
    )?;
    let rows = stmt.query_map(params![expression], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;

    let mut grouped: Vec<(String, String, String, Vec<i64>)> = Vec::new();
    for row in rows {
        let (document_id, page_number, title, author) = row?;
        let same = grouped
            .last()
            .map(|(id, _, _, _)| id == &document_id)
            .unwrap_or(false);
        if same {
            if let Some((_, _, _, pages)) = grouped.last_mut() {
                pages.push(page_number);
            }
        } else {
            grouped.push((document_id, title, author, vec![page_number]));
        }
    }

    if grouped.len() < 2 {
        return Ok(Vec::new());
    }

    let occurrences: i64 = grouped
        .iter()
        .map(|(_, _, _, pages)| pages.len() as i64)
        .sum();

    Ok(grouped
        .into_iter()
        .take(cap)
        .map(|(document_id, title, author, pages)| DuplicatePhrase {
            phrase: trimmed.to_string(),
            document_id,
            title,
            author,
            pages,
            occurrences,
        })
        .collect())
}

/// Another document that quotes this one (feature 588).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct CrossReference {
    /// The document that quotes.
    pub document_id: String,
    /// Its title.
    pub title: String,
    /// Its author.
    pub author: String,
    /// The 1-based page the quote is on.
    pub page_number: i64,
    /// The text around the quote.
    pub snippet: String,
}

/// Finds the documents that quote this one (feature 588).
///
/// A cross-reference is another document that names this one, so the title is
/// what is searched for. A document with no title cannot be referred to by
/// name, and says so by having no cross-references rather than by having
/// every document in the library.
pub fn cross_references(db: &Database, document_id: &str) -> AppResult<Vec<CrossReference>> {
    let (title, _) = document_label(db, document_id)?;
    if title.trim().is_empty() {
        return Ok(Vec::new());
    }
    let expression = term_expression(&title, &SearchOptions::default())?;

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT search_index.document_id, search_index.page_number, documents.title, \
                documents.author, snippet(search_index, 2, '<mark>', '</mark>', '…', 12) \
         FROM search_index \
         JOIN documents ON documents.id = search_index.document_id \
         WHERE search_index MATCH ?1 AND search_index.document_id <> ?2 \
         ORDER BY rank LIMIT 100",
    )?;
    let rows = stmt.query_map(params![expression, document_id], |row| {
        Ok(CrossReference {
            document_id: row.get(0)?,
            page_number: row.get(1)?,
            title: row.get(2)?,
            author: row.get(3)?,
            snippet: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ── The results, exported (feature 596) ──────────────────────────────────

/// Renders a search's results as CSV (feature 596).
///
/// The markers FTS5 puts around a match are a display concern, so they are
/// stripped: a CSV is data, and a reader opening it in a spreadsheet wants
/// the sentence, not the markup.
pub fn export_results_csv(
    db: &Database,
    scope: &SearchScope,
    options: &SearchOptions,
    query: &str,
) -> AppResult<String> {
    let response = search_with_options(db, scope, options, query)?;
    let mut out = String::from("document_id,title,author,page,field,rank,snippet\n");
    for group in &response.groups {
        for hit in &group.hits {
            match hit {
                LibraryHit::Text(hit) => {
                    out.push_str(&csv_row(&[
                        hit.document_id.clone(),
                        group.title.clone(),
                        group.author.clone(),
                        hit.page_number.to_string(),
                        String::new(),
                        format!("{:.4}", hit.rank),
                        strip_marks(&hit.snippet),
                    ]));
                }
                LibraryHit::Metadata {
                    document_id,
                    field,
                    snippet,
                    ..
                } => {
                    out.push_str(&csv_row(&[
                        document_id.clone(),
                        group.title.clone(),
                        group.author.clone(),
                        String::new(),
                        field.keyword().to_string(),
                        format!("{:.4}", group.score),
                        strip_marks(snippet),
                    ]));
                }
            }
        }
    }
    Ok(out)
}

/// One CSV row, with the quoting RFC 4180 asks for.
fn csv_row(cells: &[String]) -> String {
    let mut out = String::new();
    for (index, cell) in cells.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(&csv_cell(cell));
    }
    out.push('\n');
    out
}

/// One CSV cell, quoted when it has to be.
fn csv_cell(value: &str) -> String {
    let needs_quotes =
        value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r');
    if !needs_quotes {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('"', "\"\""))
}

/// Removes the markers a snippet carries.
fn strip_marks(snippet: &str) -> String {
    snippet.replace("<mark>", "").replace("</mark>", "")
}

/// Reads a document's title and author, or empty strings when it is gone.
///
/// An orphaned search index entry (a document deleted without re-indexing) must
/// not fail the whole search, so a missing row is a blank label rather than an
/// error.
fn document_label(db: &Database, document_id: &str) -> AppResult<(String, String)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let label = conn
        .query_row(
            "SELECT title, author FROM documents WHERE id = ?1",
            params![document_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    Ok(label.unwrap_or_default())
}

/// Finds text hits in every indexed document in scope (feature 547).
///
/// The per-document cap is applied *inside* the query with a window function
/// rather than in Rust. Applied afterwards, a flat `LIMIT` would be spent on
/// whichever book happened to rank highest — one chatty document would fill the
/// list and the other 299 books would not appear at all, which is the opposite
/// of what "which books mention this" is for.
///
/// The window therefore runs in a subquery that selects `rowid`s, and the outer
/// query reads those rows back out of the FTS table. That is not an accident of
/// layout: FTS5's `snippet()` refuses to run in a subquery ("unable to use
/// function snippet in the requested context"), so the only way to cap per
/// document is to leave the table itself in the top-level query.
///
/// A collection (feature 599) is one member clause, interpolated at every
/// stage where the whole library could leak in — the window, the outer read
/// and the truncation count — so the caps keep working and `truncated` still
/// tells the truth about this collection, not about the library it lives in.
fn library_text_hits(
    db: &Database,
    parsed: &ParsedQuery,
    definition: &SearchDefinition,
    overall: usize,
) -> AppResult<TextHitBatch> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let per_document = definition
        .options
        .per_document_limit
        .unwrap_or(DEFAULT_PER_DOCUMENT_LIMIT)
        .clamp(1, 1000);

    // The MATCH expression is built once and bound twice; SQLite allows a
    // positional index to be reused.
    let match_expr = match_expression(&parsed.free_text, &definition.options)?;

    // (feature 599) The member clause narrows every stage of the query to one
    // collection. It sits at the last bound position of each statement (`?4`
    // presses one slot per index, so SQLite would require the gaps too), and
    // only enters the SQL when a collection is in scope, so the library path
    // keeps the args it always had.
    let collection = match &definition.scope {
        SearchScope::Collection { collection_id } => Some(collection_id.clone()),
        _ => None,
    };
    let member = if collection.is_some() {
        " AND search_index.document_id IN ( \
         SELECT document_id FROM document_collections WHERE collection_id = ?4)"
    } else {
        ""
    };
    let member_count = if collection.is_some() {
        " AND search_index.document_id IN ( \
         SELECT document_id FROM document_collections WHERE collection_id = ?2)"
    } else {
        ""
    };

    let sql = format!(
        "SELECT search_index.document_id, search_index.page_number, \
                snippet(search_index, 2, '<mark>', '</mark>', '…', 12), rank, \
                documents.title, documents.author, search_index.content \
         FROM search_index \
         JOIN documents ON documents.id = search_index.document_id \
         WHERE search_index MATCH ?1 \
           AND search_index.rowid IN ( \
               SELECT rid FROM ( \
                   SELECT search_index.rowid AS rid, \
                          ROW_NUMBER() OVER ( \
                              PARTITION BY search_index.document_id ORDER BY rank \
                          ) AS row_in_document \
                   FROM search_index \
                   WHERE search_index MATCH ?1{member} \
               ) WHERE row_in_document <= ?2 \
           ){member} \
         ORDER BY rank LIMIT ?3"
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = vec![
        Box::new(match_expr.clone()),
        Box::new(per_document),
        Box::new(overall as i64),
    ];
    if let Some(collection_id) = &collection {
        args.push(Box::new(collection_id.clone()));
    }

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok((
            SearchHitRow {
                document_id: row.get(0)?,
                page_number: row.get(1)?,
                snippet: row.get(2)?,
                rank: row.get(3)?,
                title: row.get(4)?,
                author: row.get(5)?,
            },
            row.get::<_, String>(6)?,
        ))
    })?;
    let found: Vec<(SearchHitRow, String)> = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    // The index's tokenizer folds case, so "match case" cannot be asked of
    // it. The index finds the rows and this decides which of them the reader
    // meant.
    let filter = case_filter(&parsed.free_text, &definition.options)?;
    let hits: Vec<SearchHitRow> = found
        .into_iter()
        .filter(|(_, content)| match &filter {
            Some(filter) => filter.is_match(content),
            None => true,
        })
        .map(|(row, _)| row)
        .collect();

    // The per-document cap was applied inside the query, so the rows it dropped
    // never reach Rust and cannot be counted there. One count over the same
    // MATCH is what lets the caller be told the list is narrowed rather than
    // complete. For a collection (feature 599) the count is narrowed too, or
    // any match outside the collection would claim a truncation that never
    // happened to this search.
    let count_sql =
        format!("SELECT COUNT(*) FROM search_index WHERE search_index MATCH ?1{member_count}");
    let matched: i64 = match &collection {
        Some(collection_id) => {
            conn.query_row(&count_sql, params![match_expr, collection_id], |row| {
                row.get(0)
            })?
        }
        None => conn.query_row(&count_sql, params![match_expr], |row| row.get(0))?,
    };

    Ok(TextHitBatch {
        truncated: matched > hits.len() as i64,
        hits,
    })
}

/// Text hits from the whole library, plus whether the caps dropped any.
struct TextHitBatch {
    hits: Vec<SearchHitRow>,
    truncated: bool,
}

/// One text hit, with the document labels the result group needs.
struct SearchHitRow {
    document_id: String,
    page_number: i64,
    snippet: String,
    rank: f64,
    title: String,
    author: String,
}

/// A document's metadata, one entry per searchable field.
struct MetadataRow {
    document_id: String,
    title: String,
    author: String,
    /// `(field, value)` in [`MetadataField::ALL`] order. A tag field is the
    /// reader's tag names joined, which is why a tag search returns every tag a
    /// document carries rather than only the first.
    fields: Vec<(MetadataField, String)>,
}

/// Finds matches in library metadata (feature 548).
///
/// The metadata columns are read once and matched in Rust rather than through
/// SQL `LIKE`. SQLite folds case for ASCII only, so a `LIKE` filter and a Rust
/// `to_lowercase` check disagree the moment a title contains an accented
/// character — and there is no `LIKE` wildcard to escape when nothing is
/// interpolated. Everything the reader typed reaches the query as a bound
/// parameter or not at all.
fn metadata_hits(
    db: &Database,
    definition: &SearchDefinition,
    parsed: &ParsedQuery,
) -> AppResult<Vec<MetadataHitRow>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let rows = load_metadata_rows(&conn, &definition.scope)?;

    // One query for every tag in the library rather than one per document: a
    // library search over 300 books must not be 300 round trips. `ORDER BY`
    // because `group_concat` has no ordering guarantee (see the quirks list),
    // and this is the place that stands in for it.
    let mut tag_stmt = conn.prepare(
        "SELECT document_tags.document_id, tags.name \
         FROM document_tags \
         JOIN tags ON tags.id = document_tags.tag_id \
         ORDER BY tags.name",
    )?;
    let tags = tag_stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<HashMap<String, String>>>()?
        .into_iter()
        .fold(
            HashMap::<String, Vec<String>>::new(),
            |mut acc, (id, name)| {
                acc.entry(id).or_default().push(name);
                acc
            },
        );
    drop(tag_stmt);

    let mut out: Vec<MetadataHitRow> = Vec::new();

    let free_pattern = if parsed.free_text.trim().is_empty() {
        None
    } else {
        Some(metadata_pattern(&parsed.free_text, &definition.options)?)
    };

    for row in &rows {
        let mut fields: Vec<(MetadataField, String)> = row.fields.clone();
        if let Some(names) = tags.get(&row.document_id) {
            fields.push((MetadataField::Tag, names.join(", ")));
        }

        // Every term is a requirement, not a suggestion. `title:physics
        // author:newton` means both, so a book that fails one is not a result at
        // all — reporting the half that did match would put a wrong book in a
        // list whose entire claim is that it is filtered.
        let mut satisfied: Vec<(&FieldFilter, &str, Regex)> = Vec::new();
        let mut holds = true;
        for filter in &parsed.filters {
            let Some((_, value)) = fields.iter().find(|(f, _)| *f == filter.field) else {
                holds = false;
                break;
            };
            let pattern = metadata_pattern(&filter.value, &definition.options)?;
            if !pattern.is_match(value) {
                holds = false;
                break;
            }
            satisfied.push((filter, value.as_str(), pattern));
        }
        if !holds {
            continue;
        }

        for (filter, value, pattern) in &satisfied {
            out.push(MetadataHitRow {
                document_id: row.document_id.clone(),
                title: row.title.clone(),
                author: row.author.clone(),
                score: metadata_score(value, &filter.value, filter.field, &definition.options),
                keyword: filter.field.keyword(),
                hit: LibraryHit::Metadata {
                    document_id: row.document_id.clone(),
                    field: filter.field,
                    snippet: mark_matches(value, pattern),
                    score: 0.0,
                },
            });
        }

        // Free text matches metadata too, so `dune` finds the book by its title
        // whether or not its pages have ever been indexed. Like a field term it
        // narrows rather than widens: a book whose metadata never says it is not
        // a result.
        let Some(pattern) = &free_pattern else {
            continue;
        };
        let matched: Vec<(MetadataField, &String)> = fields
            .iter()
            .filter(|(_, value)| pattern.is_match(value))
            .map(|(field, value)| (*field, value))
            .collect();

        if matched.is_empty() {
            continue;
        }
        for (field, value) in matched {
            out.push(MetadataHitRow {
                document_id: row.document_id.clone(),
                title: row.title.clone(),
                author: row.author.clone(),
                score: metadata_score(value, &parsed.free_text, field, &definition.options),
                keyword: field.keyword(),
                hit: LibraryHit::Metadata {
                    document_id: row.document_id.clone(),
                    field,
                    snippet: mark_matches(value, pattern),
                    score: 0.0,
                },
            });
        }
    }

    // The score lives on the row as well as in the hit so the caller can order
    // without unwrapping the enum; keep the two in step.
    for row in &mut out {
        if let LibraryHit::Metadata { score, .. } = &mut row.hit {
            *score = row.score;
        }
    }

    Ok(out)
}

/// Reads the documents in scope and their metadata columns.
///
/// A collection (feature 599) reaches its members through one subquery, the
/// same shape the text paths use.
fn load_metadata_rows(conn: &Connection, scope: &SearchScope) -> AppResult<Vec<MetadataRow>> {
    const COLUMNS: &str = "id, title, author, subject, keywords, creator";

    let sql = match scope {
        SearchScope::Library => format!("SELECT {COLUMNS} FROM documents"),
        SearchScope::Collection { .. } => format!(
            "SELECT {COLUMNS} FROM documents \
             WHERE id IN (SELECT document_id FROM document_collections \
                          WHERE collection_id = ?1)"
        ),
        SearchScope::Document { .. } | SearchScope::Page { .. } => {
            format!("SELECT {COLUMNS} FROM documents WHERE id = ?1")
        }
    };

    let mut stmt = conn.prepare(&sql)?;
    let map = |row: &rusqlite::Row<'_>| {
        let document_id: String = row.get(0)?;
        let title: String = row.get(1)?;
        let author: String = row.get(2)?;
        Ok(MetadataRow {
            fields: vec![
                (MetadataField::Title, title.clone()),
                (MetadataField::Author, author.clone()),
                (MetadataField::Subject, row.get(3)?),
                (MetadataField::Keywords, row.get(4)?),
                (MetadataField::Creator, row.get(5)?),
            ],
            document_id,
            title,
            author,
        })
    };

    Ok(match scope {
        SearchScope::Library => stmt
            .query_map([], map)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        SearchScope::Collection { collection_id } => stmt
            .query_map(params![collection_id], map)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        SearchScope::Document { document_id } | SearchScope::Page { document_id, .. } => stmt
            .query_map(params![document_id], map)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
    })
}

/// Replaces the indexed text for a document with `pages`.
///
/// Pages absent from `pages` have their rows deleted. Called on import and on
/// re-index after the file changes.
pub fn index_document(
    db: &Database,
    document_id: &str,
    pages: &[(i64, String)],
) -> AppResult<usize> {
    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "DELETE FROM search_index WHERE document_id = ?1",
        params![document_id],
    )?;

    let mut count = 0usize;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO search_index (document_id, page_number, content) VALUES (?1, ?2, ?3)",
        )?;
        for (page_number, content) in pages {
            // Blank pages carry no signal and only bloat the index.
            if content.trim().is_empty() {
                continue;
            }
            stmt.execute(params![document_id, page_number, content])?;
            count += 1;
        }
    }

    tx.commit()?;
    Ok(count)
}

/// Removes a document's rows from the index.
pub fn remove_from_index(db: &Database, document_id: &str) -> AppResult<usize> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute(
        "DELETE FROM search_index WHERE document_id = ?1",
        params![document_id],
    )?;
    Ok(changed)
}

/// Number of indexed pages for a document.
pub fn indexed_page_count(db: &Database, document_id: &str) -> AppResult<usize> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM search_index WHERE document_id = ?1",
        params![document_id],
        |row| row.get(0),
    )?;
    Ok(count as usize)
}

/// Convenience for tests and diagnostics: raw indexed rows.
#[cfg(test)]
fn raw_rows(conn: &rusqlite::Connection, document_id: &str) -> Vec<(i64, String)> {
    let mut stmt = conn
        .prepare("SELECT page_number, content FROM search_index WHERE document_id = ?1 ORDER BY page_number")
        .unwrap();
    stmt.query_map(params![document_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CreateDocumentParams;
    use crate::services::library;

    fn db_with_text(pages: &[(&str, &str)]) -> (Database, String) {
        let db = Database::open_in_memory().unwrap();
        let id = "doc-1".to_string();
        let owned: Vec<(i64, String)> = pages
            .iter()
            .enumerate()
            .map(|(i, (_, t))| ((i + 1) as i64, t.to_string()))
            .collect();
        index_document(&db, &id, &owned).unwrap();
        (db, id)
    }

    // ── helpers for the library-shaped tests ────────────────────────────

    /// A document with metadata, indexed with `pages` of text.
    fn document(
        db: &Database,
        id: &str,
        title: &str,
        author: &str,
        pages: &[(i64, &str)],
    ) -> String {
        let doc = library::create(
            db,
            CreateDocumentParams {
                title: title.into(),
                author: author.into(),
                path: format!("/{id}.pdf"),
                hash: format!("hash-{id}"),
                pages: pages.len() as i64,
                file_size: 100,
                cover_path: None,
                subject: None,
                keywords: None,
                creator: None,
                producer: None,
            },
        )
        .unwrap();
        let indexed: Vec<(i64, String)> = pages
            .iter()
            .map(|(n, text)| (*n, text.to_string()))
            .collect();
        index_document(db, &doc.id, &indexed).unwrap();
        doc.id
    }

    fn tags(db: &Database, document_id: &str, names: &[&str]) {
        let conn = db.conn().lock().unwrap();
        for name in names {
            let existing: Option<String> = conn
                .query_row("SELECT id FROM tags WHERE name = ?1", params![name], |r| {
                    r.get(0)
                })
                .ok();
            // `tags.id` is a primary key with no default, so an insert has to
            // supply one; `OR IGNORE` would swallow the NOT NULL violation and
            // leave the library with no row at all.
            let tag_id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            conn.execute(
                "INSERT OR IGNORE INTO tags (id, name) VALUES (?1, ?2)",
                params![tag_id, name],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO document_tags (document_id, tag_id) VALUES (?1, ?2)",
                params![document_id, tag_id],
            )
            .unwrap();
        }
    }

    fn definition(query: &str, scope: SearchScope) -> SearchDefinition {
        SearchDefinition {
            query: query.into(),
            scope,
            ..Default::default()
        }
    }

    fn library_scope() -> SearchScope {
        SearchScope::Library
    }

    /// The titles of the returned groups, in order.
    fn titles(response: &SearchResponse) -> Vec<&str> {
        response.groups.iter().map(|g| g.title.as_str()).collect()
    }

    fn text_hits(group: &DocumentResultGroup) -> Vec<&SearchHit> {
        group
            .hits
            .iter()
            .filter_map(|h| match h {
                LibraryHit::Text(hit) => Some(hit),
                LibraryHit::Metadata { .. } => None,
            })
            .collect()
    }

    fn metadata_fields(group: &DocumentResultGroup) -> Vec<MetadataField> {
        group
            .hits
            .iter()
            .filter_map(|h| match h {
                LibraryHit::Metadata { field, .. } => Some(*field),
                LibraryHit::Text(_) => None,
            })
            .collect()
    }

    // ── 561 · field syntax ──────────────────────────────────────────────

    #[test]
    fn a_bare_word_is_free_text() {
        let parsed = parse_query("dune").unwrap();
        assert_eq!(parsed.free_text, "dune");
        assert!(parsed.filters.is_empty());
    }

    #[test]
    fn field_terms_are_separated_from_free_text() {
        let parsed = parse_query("author:smith title:physics").unwrap();
        assert_eq!(parsed.free_text, "");
        assert_eq!(
            parsed.filters,
            vec![
                FieldFilter {
                    field: MetadataField::Author,
                    value: "smith".into(),
                },
                FieldFilter {
                    field: MetadataField::Title,
                    value: "physics".into(),
                },
            ]
        );
    }

    #[test]
    fn field_terms_combine_with_free_text() {
        let parsed = parse_query("author:smith entropy").unwrap();
        assert_eq!(parsed.free_text, "entropy");
        assert_eq!(parsed.filters.len(), 1);
        assert_eq!(parsed.filters[0].field, MetadataField::Author);
    }

    #[test]
    fn a_quoted_value_may_contain_spaces() {
        let parsed = parse_query(r#"title:"quantum mechanics" spin"#).unwrap();
        assert_eq!(parsed.free_text, "spin");
        assert_eq!(parsed.filters.len(), 1);
        assert_eq!(parsed.filters[0].value, "quantum mechanics");
    }

    #[test]
    fn an_unknown_prefix_is_not_a_filter() {
        // A reader typing a time, a URL or a cross-reference must not be told
        // their query is malformed.
        for raw in ["12:30", "see also: chapter 2", "http://example.com"] {
            let parsed = parse_query(raw).unwrap();
            assert!(parsed.filters.is_empty(), "{raw} should not filter");
            assert_eq!(parsed.free_text, raw, "{raw} should stay free text");
        }
    }

    #[test]
    fn a_field_with_no_value_is_rejected() {
        let err = parse_query("author:").unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn fts5_operators_survive_field_parsing_unchanged() {
        // The parser must not swallow the characters FTS5 needs quoted, or a
        // query that used to work starts returning nothing.
        for raw in ["NEAR", "*", "(", ")", "^", "\"", ":"] {
            assert_eq!(parse_query(raw).unwrap().free_text, raw, "{raw}");
        }
        assert_eq!(parse_query(r#""hello""#).unwrap().free_text, r#""hello""#);
    }

    #[test]
    fn an_empty_query_parses_to_nothing() {
        for raw in ["", "   ", "\t\n"] {
            assert!(parse_query(raw).unwrap().is_empty(), "{raw:?}");
        }
    }

    #[test]
    fn a_quoted_query_still_finds_its_text_through_the_entry_point() {
        // The parser keeps quote characters in the token it hands to FTS5, and
        // this is the observable consequence: a reader searching for a quoted
        // phrase still finds it.
        let db = Database::open_in_memory().unwrap();
        document(
            &db,
            "a",
            "Anything",
            "A",
            &[(1, r#"he said "hello" loudly"#)],
        );

        let response = search(&db, &definition(r#""hello""#, library_scope())).unwrap();

        assert_eq!(response.total_hits, 1);
    }

    #[test]
    fn a_quoted_query_still_finds_its_text_in_document_scope() {
        let db = Database::open_in_memory().unwrap();
        let id = document(
            &db,
            "a",
            "Anything",
            "A",
            &[(1, r#"he said "hello" loudly"#)],
        );

        let response = search(
            &db,
            &definition(r#""hello""#, SearchScope::Document { document_id: id }),
        )
        .unwrap();

        assert_eq!(response.total_hits, 1);
    }

    #[test]
    fn case_sensitivity_is_honoured_by_a_metadata_search() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Dune", "", &[]);

        let loose = search(&db, &definition("title:dune", library_scope())).unwrap();
        assert_eq!(loose.total_documents, 1);

        let strict = search(
            &db,
            &SearchDefinition {
                query: "title:dune".into(),
                options: SearchOptions {
                    case_sensitive: true,
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .unwrap();
        assert!(
            strict.groups.is_empty(),
            "a lower-case needle must not match a capitalised title when the \
             reader asked for case to matter"
        );
    }

    #[test]
    fn whole_word_is_honoured_by_a_metadata_search() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Entanglement", "", &[]);

        let loose = search(&db, &definition("title:entangle", library_scope())).unwrap();
        assert_eq!(
            loose.total_documents, 1,
            "a prefix match is fine by default"
        );

        let strict = search(
            &db,
            &SearchDefinition {
                query: "title:entangle".into(),
                options: SearchOptions {
                    whole_word: true,
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .unwrap();
        assert!(
            strict.groups.is_empty(),
            "whole-word mode must not match inside a longer word"
        );
    }

    // ── 548 · metadata search ───────────────────────────────────────────

    #[test]
    fn a_field_search_finds_a_document_by_metadata() {
        let db = Database::open_in_memory().unwrap();
        let a = document(
            &db,
            "a",
            "Principles of Physics",
            "Newton",
            &[(1, "irrelevant")],
        );
        let b = document(&db, "b", "Neuroscience", "Smith", &[(1, "irrelevant")]);

        let response = search(&db, &definition("author:smith", library_scope())).unwrap();

        assert_eq!(
            response.groups.len(),
            1,
            "only the book by Smith should come back"
        );
        assert_eq!(response.groups[0].document_id, b);
        assert_ne!(
            a, b,
            "the two documents must be distinguishable for the assertion"
        );
        assert_eq!(
            metadata_fields(&response.groups[0]),
            vec![MetadataField::Author]
        );
    }

    #[test]
    fn a_metadata_hit_is_marked_up() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "A Brief History of Time", "Hawking", &[]);

        let response = search(&db, &definition("author:hawking", library_scope())).unwrap();
        let LibraryHit::Metadata { snippet, .. } = &response.groups[0].hits[0] else {
            panic!("expected a metadata hit");
        };
        assert_eq!(snippet, "<mark>Hawking</mark>");
    }

    #[test]
    fn several_field_terms_all_have_to_hold() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Principles of Physics", "Newton", &[]);
        document(&db, "b", "Principles of Biology", "Darwin", &[]);
        document(&db, "c", "Foundations of Physics", "Halliday", &[]);

        let response = search(
            &db,
            &definition("title:physics author:newton", library_scope()),
        )
        .unwrap();

        assert_eq!(
            titles(&response),
            vec!["Principles of Physics"],
            "only the book satisfying both terms comes back"
        );
    }

    #[test]
    fn tags_are_searchable_as_metadata() {
        let db = Database::open_in_memory().unwrap();
        let tagged = document(&db, "a", "Untitled A", "", &[]);
        document(&db, "b", "Untitled B", "", &[]);
        tags(&db, &tagged, &["physics"]);

        let response = search(&db, &definition("tag:physics", library_scope())).unwrap();

        assert_eq!(response.groups.len(), 1);
        assert_eq!(response.groups[0].document_id, tagged);
        assert_eq!(
            metadata_fields(&response.groups[0]),
            vec![MetadataField::Tag]
        );
    }

    #[test]
    fn every_tag_on_a_document_is_searchable() {
        let db = Database::open_in_memory().unwrap();
        let tagged = document(&db, "a", "Untitled A", "", &[]);
        tags(&db, &tagged, &["alpha", "beta"]);

        // The second tag alphabetically: a lookup that took only the first
        // `group_concat` row would miss it.
        let response = search(&db, &definition("tag:beta", library_scope())).unwrap();
        assert_eq!(response.groups.len(), 1);
        assert_eq!(response.groups[0].document_id, tagged);
    }

    #[test]
    fn a_title_match_outranks_an_author_match() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Entropy", "Someone Else", &[]);
        document(&db, "b", "Something Unrelated", "Entropy", &[]);

        let response = search(&db, &definition("entropy", library_scope())).unwrap();

        assert_eq!(titles(&response), vec!["Entropy", "Something Unrelated"]);
    }

    #[test]
    fn metadata_search_ignores_page_text() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Untitled", "", &[(1, "the mitochondrion")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "mitochondrion".into(),
                scope: library_scope(),
                target: SearchTarget::Metadata,
                options: SearchOptions::default(),
            },
        )
        .unwrap();

        assert!(
            response.groups.is_empty(),
            "a metadata-only search must not read the text index"
        );
    }

    #[test]
    fn a_wildcard_in_a_field_value_is_matched_literally() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "100% Cotton", "", &[]);
        document(&db, "b", "Nothing To See", "", &[]);

        let response = search(&db, &definition("title:%", library_scope())).unwrap();

        assert_eq!(
            titles(&response),
            vec!["100% Cotton"],
            "% must be searched for, not honoured as a wildcard"
        );
    }

    #[test]
    fn a_hostile_field_value_matches_nothing_and_harms_nothing() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Harmless", "", &[]);

        for hostile in [
            "title:'; DROP TABLE documents; --",
            "title:' OR '1'='1",
            "title:100%",
            "title:_",
        ] {
            let response = search(&db, &definition(hostile, library_scope())).unwrap();
            assert!(
                response.groups.is_empty(),
                "{hostile} must not match anything"
            );
        }

        let documents: i64 = db
            .conn()
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(documents, 1, "the documents table must survive");
    }

    // ── 547 · library-wide text search ──────────────────────────────────

    #[test]
    fn a_library_search_returns_a_group_per_matching_document() {
        let db = Database::open_in_memory().unwrap();
        let a = document(
            &db,
            "a",
            "Book Alpha",
            "A",
            &[(1, "shared term"), (2, "shared term")],
        );
        let b = document(&db, "b", "Book Beta", "B", &[(1, "shared term")]);
        document(&db, "c", "Book Gamma", "C", &[(1, "unrelated text")]);

        let response = search(&db, &definition("shared", library_scope())).unwrap();

        assert_eq!(response.groups.len(), 2);
        assert_eq!(response.total_documents, 2);
        assert_eq!(response.total_hits, 3, "two pages in Alpha, one in Beta");

        let alpha = response
            .groups
            .iter()
            .find(|g| g.document_id == a)
            .expect("Alpha must be in the results");
        assert_eq!(alpha.title, "Book Alpha");
        assert_eq!(text_hits(alpha).len(), 2);
        assert!(text_hits(alpha)
            .iter()
            .all(|h| h.snippet.contains("<mark>")));

        let beta = response
            .groups
            .iter()
            .find(|g| g.document_id == b)
            .expect("Beta must be in the results");
        assert_eq!(text_hits(beta)[0].page_number, 1);
    }

    #[test]
    fn a_library_search_does_not_let_one_document_crowd_out_the_others() {
        let db = Database::open_in_memory().unwrap();
        // One book repeats the term twenty times on each of 40 pages; four other
        // books mention it once, on one page each.
        //
        // The repetition is deliberate. FTS5's bm25 ranks a page that repeats
        // the term more highly than one that mentions it once, so the loud
        // book's pages occupy the top of the ranking — which is exactly the
        // situation in which a flat LIMIT over the index spends the whole result
        // budget on one book and never reaches the others.
        let repeat = "recurring ".repeat(20);
        let loud_page = repeat.trim();
        let loud_pages: Vec<(i64, &str)> = (1..=40).map(|n| (n, loud_page)).collect();
        let sparse = vec![(1, "recurring")];

        let loud = document(&db, "loud", "The Loud Book", "L", &loud_pages);
        document(&db, "q1", "Quiet One", "Q", &sparse);
        document(&db, "q2", "Quiet Two", "Q", &sparse);
        document(&db, "q3", "Quiet Three", "Q", &sparse);
        document(&db, "q4", "Quiet Four", "Q", &sparse);

        // Ten hits is far fewer than the 44 on offer, so the cap is what decides
        // which books the reader hears about.
        let response = search(
            &db,
            &SearchDefinition {
                query: "recurring".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    limit: Some(10),
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert_eq!(
            response.total_documents, 5,
            "every book that mentions the term must be reported, not just the \
             one whose pages rank highest"
        );
        assert!(
            response.truncated,
            "the caps dropped hits, and that is reported"
        );

        let first = response
            .groups
            .iter()
            .find(|g| g.document_id == loud)
            .expect("the loud book must be reported too");
        assert_eq!(
            text_hits(first).len(),
            5,
            "the default per-document cap is five"
        );
        assert!(
            response.total_hits <= 10,
            "the overall cap still applies: {}",
            response.total_hits
        );
    }

    #[test]
    fn the_per_document_cap_is_configurable() {
        let db = Database::open_in_memory().unwrap();
        let pages: Vec<(i64, &str)> = (1..=10).map(|n| (n, "recurring")).collect();
        document(&db, "a", "Loud Book", "L", &pages);

        let response = search(
            &db,
            &SearchDefinition {
                query: "recurring".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    per_document_limit: Some(2),
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert_eq!(text_hits(&response.groups[0]).len(), 2);
        assert!(response.truncated);
    }

    #[test]
    fn a_library_search_covers_metadata_and_text_together() {
        let db = Database::open_in_memory().unwrap();
        let in_text = document(&db, "a", "Untitled A", "", &[(1, "the word sandman")]);
        let in_meta = document(&db, "b", "The Sandman", "", &[]);

        let response = search(&db, &definition("sandman", library_scope())).unwrap();

        assert_eq!(response.total_documents, 2);
        // A page match is the stronger answer, so the book that matched in its
        // text leads and the metadata-only match follows it.
        assert_eq!(text_hits(&response.groups[0]).len(), 1);
        assert_eq!(response.groups[0].document_id, in_text);
        assert_eq!(response.groups[1].document_id, in_meta);
        assert_eq!(
            metadata_fields(&response.groups[1]),
            vec![MetadataField::Title]
        );
        assert_eq!(
            response.groups[1].hits[0],
            LibraryHit::Metadata {
                document_id: in_meta.clone(),
                field: MetadataField::Title,
                snippet: "The <mark>Sandman</mark>".into(),
                score: response.groups[1].score,
            },
            "a metadata hit says which field it matched and marks the term"
        );
    }

    #[test]
    fn a_text_only_search_ignores_metadata() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Dune", "", &[(1, "desert planet")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "dune".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions::default(),
            },
        )
        .unwrap();

        assert!(
            response.groups.is_empty(),
            "a text-only search must not fall back to metadata"
        );
    }

    // ── 546 · scope switch ──────────────────────────────────────────────

    #[test]
    fn page_scope_returns_only_that_page() {
        let db = Database::open_in_memory().unwrap();
        let id = document(
            &db,
            "a",
            "The Book",
            "B",
            &[(1, "shared"), (2, "shared"), (3, "shared")],
        );

        let response = search(
            &db,
            &definition(
                "shared",
                SearchScope::Page {
                    document_id: id,
                    page_number: 2,
                },
            ),
        )
        .unwrap();

        assert_eq!(response.total_hits, 1);
        assert_eq!(text_hits(&response.groups[0])[0].page_number, 2);
    }

    #[test]
    fn document_scope_returns_every_page_of_that_document() {
        let db = Database::open_in_memory().unwrap();
        let id = document(&db, "a", "The Book", "B", &[(1, "shared"), (2, "shared")]);
        document(&db, "b", "Other Book", "O", &[(1, "shared")]);

        let response = search(
            &db,
            &definition("shared", SearchScope::Document { document_id: id }),
        )
        .unwrap();

        assert_eq!(response.total_documents, 1);
        assert_eq!(response.total_hits, 2);
    }

    #[test]
    fn document_scope_ignores_a_stale_page_in_the_options() {
        // The scope is what decides which page is searched. A page left over in
        // the options must not quietly narrow a document-wide search.
        let db = Database::open_in_memory().unwrap();
        let id = document(&db, "a", "The Book", "B", &[(1, "shared"), (2, "shared")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "shared".into(),
                scope: SearchScope::Document { document_id: id },
                target: SearchTarget::Text,
                options: SearchOptions {
                    page: Some(1),
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert_eq!(
            response.total_hits, 2,
            "the scope overrode the stale page option"
        );
    }

    #[test]
    fn a_document_outside_the_scope_is_not_reached() {
        let db = Database::open_in_memory().unwrap();
        let wanted = document(&db, "a", "Wanted", "W", &[(1, "shared")]);
        document(&db, "b", "Other", "O", &[(1, "shared")]);

        let response = search(
            &db,
            &definition(
                "shared",
                SearchScope::Document {
                    document_id: wanted.clone(),
                },
            ),
        )
        .unwrap();

        assert_eq!(response.groups.len(), 1);
        assert_eq!(response.groups[0].document_id, wanted);
    }

    #[test]
    fn metadata_respects_the_scope_too() {
        let db = Database::open_in_memory().unwrap();
        let a = document(&db, "a", "Dune", "Herbert", &[]);
        document(&db, "b", "Dune Messiah", "Herbert", &[]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "dune".into(),
                scope: SearchScope::Document {
                    document_id: a.clone(),
                },
                target: SearchTarget::Metadata,
                options: SearchOptions::default(),
            },
        )
        .unwrap();

        assert_eq!(response.total_documents, 1);
        assert_eq!(response.groups[0].document_id, a);
    }

    // ── rejections ──────────────────────────────────────────────────────

    #[test]
    fn an_empty_query_is_rejected_by_the_entry_point() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Anything", "A", &[(1, "text")]);

        for bad in ["", "   ", "\t\n"] {
            let err = search(&db, &definition(bad, library_scope())).unwrap_err();
            assert!(matches!(err, AppError::InvalidArgument(_)), "{bad:?}");
        }
    }

    #[test]
    fn a_query_that_is_only_syntax_searches_nothing_without_erroring() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Anything", "A", &[(1, "text")]);

        // `12:30` is free text, not a filter, so it is a real (empty) search
        // rather than a malformed query.
        assert!(search(&db, &definition("12:30", library_scope()))
            .unwrap()
            .groups
            .is_empty());
    }

    #[test]
    fn a_regex_search_is_answered_at_every_scope() {
        let db = Database::open_in_memory().unwrap();
        let id = document(
            &db,
            "a",
            "Book A",
            "A",
            &[(1, "the price: 100"), (2, "the price: 1000")],
        );

        let options = SearchOptions {
            regex: true,
            ..Default::default()
        };

        // The library finds the page that matches the pattern; the page scope
        // narrows to the one page the reader is asking about.
        let library = search(
            &db,
            &SearchDefinition {
                query: r"price: \d{3}$".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: options.clone(),
            },
        )
        .unwrap();
        assert_eq!(library.total_documents, 1, "both pages are in one document");
        assert_eq!(
            text_hits(&library.groups[0]).len(),
            1,
            "only the three-digit price matches the pattern"
        );

        let page = search(
            &db,
            &SearchDefinition {
                query: r"price: \d{3}$".into(),
                scope: SearchScope::Page {
                    document_id: id.clone(),
                    page_number: 1,
                },
                target: SearchTarget::Text,
                options,
            },
        )
        .unwrap();
        assert_eq!(page.total_hits, 1, "only the page that matches is a result");
        assert_eq!(text_hits(&page.groups[0])[0].page_number, 1);
    }

    #[test]
    fn the_response_echoes_the_search_it_ran() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Anything", "A", &[(1, "text")]);

        let asked = SearchDefinition {
            query: "text".into(),
            scope: library_scope(),
            target: SearchTarget::Text,
            options: SearchOptions {
                limit: Some(7),
                ..Default::default()
            },
        };
        let response = search(&db, &asked).unwrap();
        assert_eq!(response.definition, asked);
    }

    // ── the original in-document suite, unchanged ───────────────────────

    #[test]
    fn matches_exact_phrase() {
        let (db, id) = db_with_text(&[("p1", "the quick brown fox jumps")]);
        let hits = search_document(&db, &id, "brown fox", &SearchOptions::default()).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].page_number, 1);
    }

    #[test]
    fn does_not_match_across_page_boundaries() {
        let (db, id) = db_with_text(&[("p1", "alpha"), ("p2", "omega")]);
        let hits = search_document(&db, &id, "alpha omega", &SearchOptions::default()).unwrap();
        assert!(hits.is_empty(), "FTS5 must not join across pages");
    }

    #[test]
    fn porter_stemming_matches_inflections() {
        let (db, id) = db_with_text(&[("p1", "running quickly")]);
        let hits = search_document(&db, &id, "run", &SearchOptions::default()).unwrap();
        assert_eq!(hits.len(), 1, "'run' should stem-match 'running'");
    }

    #[test]
    fn snippet_is_marked_up() {
        let (db, id) = db_with_text(&[("p1", "the mitochondrion is the powerhouse")]);
        let hits = search_document(&db, &id, "mitochondrion", &SearchOptions::default()).unwrap();
        assert!(hits[0].snippet.contains("<mark>"));
        assert!(hits[0].snippet.contains("</mark>"));
    }

    #[test]
    fn page_filter_narrows_results() {
        let (db, id) = db_with_text(&[("p1", "shared"), ("p2", "shared"), ("p3", "shared")]);

        let all = search_document(&db, &id, "shared", &SearchOptions::default()).unwrap();
        assert_eq!(all.len(), 3);

        let one = search_document(
            &db,
            &id,
            "shared",
            &SearchOptions {
                page: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].page_number, 2);
    }

    #[test]
    fn results_are_scoped_to_one_document() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "doc-a", &[(1, "shared phrase here".to_string())]).unwrap();
        index_document(&db, "doc-b", &[(1, "shared phrase here".to_string())]).unwrap();

        let hits = search_document(&db, "doc-a", "shared", &SearchOptions::default()).unwrap();
        assert_eq!(hits.len(), 1, "must not leak another document's hits");
        assert_eq!(hits[0].document_id, "doc-a");
    }

    #[test]
    fn results_are_ordered_by_rank() {
        let (db, id) = db_with_text(&[("p1", "term"), ("p2", "term term term"), ("p3", "term")]);
        let hits = search_document(&db, &id, "term", &SearchOptions::default()).unwrap();
        assert_eq!(hits.len(), 3);
        // bm25 returns more-negative scores for better matches.
        assert!(
            hits[0].rank <= hits[1].rank,
            "expected ascending rank, got {:?}",
            hits.iter().map(|h| h.rank).collect::<Vec<_>>()
        );
    }

    #[test]
    fn limit_is_respected_and_bounded() {
        let db = Database::open_in_memory().unwrap();
        let pages: Vec<(i64, String)> = (1..=50).map(|i| (i, "repeat".to_string())).collect();
        index_document(&db, "d", &pages).unwrap();

        let hits = search_document(
            &db,
            "d",
            "repeat",
            &SearchOptions {
                limit: Some(5),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(hits.len(), 5);
    }

    #[test]
    fn oversized_limit_is_clamped() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "d", &[(1, "x".into())]).unwrap();

        // Must not error or allocate unboundedly.
        let hits = search_document(
            &db,
            "d",
            "x",
            &SearchOptions {
                limit: Some(999_999),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn empty_query_is_rejected() {
        let (db, id) = db_with_text(&[("p1", "text")]);

        for bad in ["", "   ", "\t\n"] {
            let err = search_document(&db, &id, bad, &SearchOptions::default()).unwrap_err();
            assert!(matches!(err, AppError::InvalidArgument(_)));
        }
    }

    #[test]
    fn fts5_operators_in_user_input_are_treated_literally() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "d", &[(1, "plain text".to_string())]).unwrap();

        // Without quoting these would be FTS5 syntax errors or wrong results.
        for query in ["NEAR", "AND", "OR", "*", "(", ")", "\"", "^", ":"] {
            let result = search_document(&db, "d", query, &SearchOptions::default());
            assert!(result.is_ok(), "query {query:?} must not error: {result:?}");
        }
    }

    #[test]
    fn quote_in_query_does_not_break_the_expression() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "d", &[(1, r#"he said "hello" loudly"#.to_string())]).unwrap();

        let hits = search_document(&db, "d", r#""hello""#, &SearchOptions::default()).unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn a_regex_search_matches_the_pattern_rather_than_the_literal_text() {
        let db = Database::open_in_memory().unwrap();
        let id = document(&db, "a", "Book A", "A", &[(1, "a cat and a dog")]);

        let hits = search_document(
            &db,
            &id,
            "d.g",
            &SearchOptions {
                regex: true,
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(hits.len(), 1, "the pattern matches the page");
        assert!(
            hits[0].snippet.contains("<mark>"),
            "the matched text is marked: {}",
            hits[0].snippet
        );
    }

    #[test]
    fn whole_word_mode_requires_a_boundary() {
        let (db, id) = db_with_text(&[("p1", "cat concatenate cat")]);

        let loose = search_document(&db, &id, "cat", &SearchOptions::default()).unwrap();
        assert_eq!(loose.len(), 1);

        let strict = search_document(
            &db,
            &id,
            "cat",
            &SearchOptions {
                whole_word: true,
                ..Default::default()
            },
        )
        .unwrap();
        // Prefix matching is directional: `cat*` matches "cat" but the query is
        // a full phrase so "concatenate" alone must not count.
        assert_eq!(strict.len(), 1);
    }

    #[test]
    fn blank_pages_are_not_indexed() {
        let db = Database::open_in_memory().unwrap();
        let count = index_document(
            &db,
            "d",
            &[(1, "real".into()), (2, "   ".into()), (3, String::new())],
        )
        .unwrap();
        assert_eq!(count, 1, "only the non-blank page should be stored");
        assert_eq!(indexed_page_count(&db, "d").unwrap(), 1);
    }

    #[test]
    fn reindexing_replaces_previous_rows() {
        let db = Database::open_in_memory().unwrap();

        index_document(
            &db,
            "d",
            &[(1, "first version".into()), (2, "second".into())],
        )
        .unwrap();
        assert_eq!(indexed_page_count(&db, "d").unwrap(), 2);

        index_document(&db, "d", &[(1, "revised version".into())]).unwrap();

        assert_eq!(indexed_page_count(&db, "d").unwrap(), 1);

        // The stale word must be gone.
        let hits = search_document(&db, "d", "second", &SearchOptions::default()).unwrap();
        assert!(
            hits.is_empty(),
            "old page content must not survive a reindex"
        );

        let conn = db.conn().lock().unwrap();
        let rows = raw_rows(&conn, "d");
        assert_eq!(rows.len(), 1);
        assert!(rows[0].1.contains("revised"));
    }

    #[test]
    fn reindexing_with_no_pages_clears_the_document() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "d", &[(1, "content".into())]).unwrap();
        index_document(&db, "d", &[]).unwrap();
        assert_eq!(indexed_page_count(&db, "d").unwrap(), 0);
    }

    #[test]
    fn remove_from_index_clears_only_the_target_document() {
        let db = Database::open_in_memory().unwrap();
        index_document(&db, "a", &[(1, "shared".into())]).unwrap();
        index_document(&db, "b", &[(1, "shared".into())]).unwrap();

        assert_eq!(remove_from_index(&db, "a").unwrap(), 1);
        assert_eq!(indexed_page_count(&db, "a").unwrap(), 0);
        assert_eq!(indexed_page_count(&db, "b").unwrap(), 1);
    }

    #[test]
    fn no_match_returns_empty_not_an_error() {
        let (db, id) = db_with_text(&[("p1", "hello")]);
        let hits = search_document(&db, &id, "goodbye", &SearchOptions::default()).unwrap();
        assert!(hits.is_empty());
    }

    #[test]
    fn search_on_an_unindexed_document_is_empty() {
        let db = Database::open_in_memory().unwrap();
        let hits =
            search_document(&db, "never-indexed", "anything", &SearchOptions::default()).unwrap();
        assert!(hits.is_empty());
    }

    // ── 557 · boolean queries ────────────────────────────────────────────

    #[test]
    fn a_group_is_a_different_tree_from_the_same_words_without_one() {
        let grouped = boolean_query("a AND (b OR c)").unwrap();
        let flat = boolean_query("a OR b AND c").unwrap();

        assert_eq!(
            grouped.root,
            BoolNode::And {
                left: Box::new(BoolNode::Term(TermNode { text: "a".into() })),
                right: Box::new(BoolNode::Or {
                    left: Box::new(BoolNode::Term(TermNode { text: "b".into() })),
                    right: Box::new(BoolNode::Term(TermNode { text: "c".into() })),
                }),
            },
            "the parenthesis is the grouping"
        );

        assert_eq!(
            flat.root,
            BoolNode::Or {
                left: Box::new(BoolNode::Term(TermNode { text: "a".into() })),
                right: Box::new(BoolNode::And {
                    left: Box::new(BoolNode::Term(TermNode { text: "b".into() })),
                    right: Box::new(BoolNode::Term(TermNode { text: "c".into() })),
                }),
            },
            "AND binds tighter than OR, so this is not the same tree"
        );

        assert_ne!(grouped.root, flat.root);
    }

    #[test]
    fn a_grouped_query_derives_the_expression_its_tree_says() {
        let grouped = boolean_query("a AND (b OR c)").unwrap();
        assert_eq!(
            grouped.fts_expression(&SearchOptions::default()).unwrap(),
            "(\"a\" AND (\"b\" OR \"c\"))"
        );

        let flat = boolean_query("a OR b AND c").unwrap();
        assert_eq!(
            flat.fts_expression(&SearchOptions::default()).unwrap(),
            "(\"a\" OR (\"b\" AND \"c\"))"
        );
    }

    #[test]
    fn a_not_is_fts5s_own_binary_not() {
        let query = boolean_query("a AND NOT b").unwrap();
        assert_eq!(
            query.fts_expression(&SearchOptions::default()).unwrap(),
            "(\"a\" NOT \"b\")"
        );
    }

    #[test]
    fn a_not_with_nothing_on_its_left_cannot_be_answered() {
        let query = boolean_query("NOT b").unwrap();
        let err = query
            .fts_expression(&SearchOptions::default())
            .expect_err("there is nothing for the NOT to exclude itself from");
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_not_inside_an_or_cannot_be_answered() {
        let query = boolean_query("a OR NOT b").unwrap();
        let err = query
            .fts_expression(&SearchOptions::default())
            .expect_err("FTS5 has no OR-NOT");
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn an_and_query_narrows_the_result() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "cat and dog")]);
        document(&db, "b", "Book B", "B", &[(1, "cat and bird")]);

        let response = search(&db, &definition("cat AND dog", library_scope())).unwrap();

        assert_eq!(
            response.total_documents, 1,
            "only the book with both words is a result"
        );
        assert_eq!(response.groups[0].title, "Book A");
    }

    #[test]
    fn an_or_query_widens_the_result() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "cat")]);
        document(&db, "b", "Book B", "B", &[(1, "dog")]);
        document(&db, "c", "Book C", "C", &[(1, "bird")]);

        let response = search(&db, &definition("cat OR dog", library_scope())).unwrap();

        assert_eq!(response.total_documents, 2, "either word is enough");
    }

    #[test]
    fn a_not_query_leaves_out_what_it_excludes() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "cat and dog")]);
        document(&db, "b", "Book B", "B", &[(1, "cat and bird")]);

        let response = search(&db, &definition("cat AND NOT dog", library_scope())).unwrap();

        assert_eq!(
            response.total_documents, 1,
            "the book that also says dog is excluded"
        );
        assert_eq!(response.groups[0].title, "Book B");
    }

    #[test]
    fn a_query_that_matches_nothing_is_an_empty_result_and_not_an_error() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "some text")]);

        let response = search(&db, &definition("nothingmatchesthis", library_scope())).unwrap();

        assert_eq!(response.total_hits, 0);
        assert_eq!(response.total_documents, 0);
        assert!(response.groups.is_empty());
    }

    #[test]
    fn a_word_that_reads_like_an_operator_is_still_a_word() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "rock and roll")]);

        let response = search(&db, &definition("and", library_scope())).unwrap();

        assert!(
            response.total_hits > 0,
            "a reader searching for the word `and` finds the documents that contain it"
        );
    }

    // ── 545 · the options ────────────────────────────────────────────────

    #[test]
    fn a_whole_word_search_does_not_match_inside_a_longer_word() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "concatenate")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "cat".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    whole_word: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert!(
            response.groups.is_empty(),
            "a whole-word search for `cat` must not match `concatenate`"
        );
    }

    #[test]
    fn a_whole_word_search_still_finds_the_word_itself() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "a cat sat on the mat")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: "cat".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    whole_word: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert_eq!(response.total_hits, 1, "the whole word itself matches");
    }

    #[test]
    fn a_case_sensitive_search_does_not_fold_case() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "Dune")]);

        let loose = search(&db, &definition("dune", library_scope())).unwrap();
        assert!(loose.total_hits > 0, "the default search folds case");

        let strict = search(
            &db,
            &SearchDefinition {
                query: "dune".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    case_sensitive: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert_eq!(
            strict.total_hits, 0,
            "a case-sensitive search does not fold case"
        );
    }

    #[test]
    fn a_regex_search_matches_a_pattern_the_index_cannot_answer() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "the price: 100")]);
        document(&db, "b", "Book B", "B", &[(1, "the price: 1000")]);

        let response = search(
            &db,
            &SearchDefinition {
                query: r"price: \d{3}$".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    regex: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();

        assert_eq!(
            response.total_documents, 1,
            "only the three-digit price matches the pattern"
        );
        assert_eq!(response.groups[0].title, "Book A");
    }

    #[test]
    fn a_regex_search_that_cannot_be_compiled_is_refused() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "text")]);

        let err = search(
            &db,
            &SearchDefinition {
                query: "cat(".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    regex: true,
                    ..Default::default()
                },
            },
        )
        .expect_err("an unbalanced bracket is not a pattern");

        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    // ── 559, 560 · proximity and wildcards ───────────────────────────────

    #[test]
    fn a_proximity_query_names_its_two_terms_and_its_distance() {
        let query = proximity_query("quantum NEAR/5 mechanics").unwrap();
        assert_eq!(query.left, "quantum");
        assert_eq!(query.right, "mechanics");
        assert_eq!(query.distance, 5);
    }

    #[test]
    fn a_bare_near_takes_the_default_distance() {
        let query = proximity_query("quantum NEAR mechanics").unwrap();
        assert_eq!(query.distance, DEFAULT_NEAR_DISTANCE);
    }

    #[test]
    fn a_query_with_no_near_in_it_is_not_a_proximity_query() {
        let err = proximity_query("quantum mechanics").expect_err("there is no NEAR in it");
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_near_query_matches_only_the_terms_that_are_close_together() {
        let db = Database::open_in_memory().unwrap();
        document(
            &db,
            "a",
            "Close",
            "A",
            &[(1, "the quantum mechanics of the desert")],
        );
        document(
            &db,
            "b",
            "Far",
            "B",
            &[(1, "quantum and then several other words entirely mechanics")],
        );

        let response = search(
            &db,
            &definition("quantum NEAR/2 mechanics", library_scope()),
        )
        .unwrap();

        assert_eq!(
            response.total_documents, 1,
            "only the pair that is close enough is a result"
        );
        assert_eq!(response.groups[0].title, "Close");
    }

    #[test]
    fn a_trailing_star_asks_for_a_prefix_match() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "the cat sat on the mat")]);
        document(&db, "b", "Book B", "B", &[(1, "the dog sat on the mat")]);

        let response = search(&db, &definition("ca*", library_scope())).unwrap();

        assert_eq!(
            response.total_documents, 1,
            "only the page whose word starts with `ca` matches"
        );
        assert_eq!(response.groups[0].title, "Book A");
    }

    // ── 558 · phrase search ──────────────────────────────────────────────

    #[test]
    fn a_quoted_phrase_is_searched_for_as_a_phrase() {
        let db = Database::open_in_memory().unwrap();
        document(&db, "a", "Book A", "A", &[(1, "the quick brown fox jumps")]);
        document(&db, "b", "Book B", "B", &[(1, "the brown quick fox jumps")]);

        let response = search(&db, &definition(r#""quick brown""#, library_scope())).unwrap();

        assert_eq!(
            response.total_documents, 1,
            "the words have to be in that order, and the quote marks are not part of it"
        );
        assert_eq!(response.groups[0].title, "Book A");
    }

    // ── 599 · search per collection ──────────────────────────────────────

    /// A collection named `name`, with the listed documents as members.
    fn collection(db: &Database, name: &str, document_ids: &[&str]) -> String {
        let made = library::create_collection(db, name, None, None, None, None).unwrap();
        for id in document_ids {
            library::add_to_collection(db, id, &made.id).unwrap();
        }
        made.id
    }

    fn collection_scope(collection_id: &str) -> SearchScope {
        SearchScope::Collection {
            collection_id: collection_id.to_string(),
        }
    }

    #[test]
    fn a_collection_scope_narrows_a_library_search() {
        let db = Database::open_in_memory().unwrap();
        let member = document(
            &db,
            "member",
            "The Quiet Land",
            "D",
            &[(1, "the beach was quiet that evening")],
        );
        document(
            &db,
            "visitor",
            "The Loud Land",
            "E",
            &[(1, "the beach was busy elsewhere")],
        );
        let collection_id = collection(&db, "Holidays", &[&member]);

        // The same match over the whole library finds both books.
        let library = search(&db, &definition("beach", library_scope())).unwrap();
        assert_eq!(library.total_documents, 2);

        // Scoped to the collection, only the member may answer. The search is
        // narrowed, never widened: a book outside the shelf cannot borrow its
        // way in.
        let scoped = search(&db, &definition("beach", collection_scope(&collection_id))).unwrap();
        assert_eq!(
            scoped.total_documents, 1,
            "only the member of the collection answers"
        );
        assert_eq!(titles(&scoped), ["The Quiet Land"]);
    }

    #[test]
    fn a_collection_scope_reports_no_truncation_it_did_not_cause() {
        let db = Database::open_in_memory().unwrap();
        let member = document(
            &db,
            "member",
            "The Quiet Land",
            "D",
            &[(1, "the beach was quiet that evening")],
        );
        document(
            &db,
            "visitor",
            "The Loud Land",
            "E",
            &[(1, "the beach was busy elsewhere")],
        );
        let collection_id = collection(&db, "Holidays", &[&member]);

        // A non-member matches the same word. If the truncation count ran over
        // the whole library, the scoped search would claim the list was
        // narrowed when every member hit was in fact returned.
        let scoped = search(&db, &definition("beach", collection_scope(&collection_id))).unwrap();
        assert!(
            !scoped.truncated,
            "every hit the collection holds was returned"
        );

        // And a repetition inside the collection still reports the narrowing
        // it caused.
        let tide = document(
            &db,
            "tide",
            "The Turning Tide",
            "F",
            &[(1, "the tide turns"), (2, "the tide returns")],
        );
        library::add_to_collection(&db, &tide, &collection_id).unwrap();
        let capped = search(
            &db,
            &SearchDefinition {
                query: "tide".into(),
                scope: collection_scope(&collection_id),
                target: SearchTarget::Text,
                options: SearchOptions {
                    per_document_limit: Some(1),
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert!(
            capped.truncated,
            "one page of the tide was held back by the cap"
        );
    }

    #[test]
    fn an_empty_collection_search_is_honestly_empty() {
        let db = Database::open_in_memory().unwrap();
        document(
            &db,
            "resident",
            "The Quiet Land",
            "D",
            &[(1, "the beach was quiet that evening")],
        );
        let empty = collection(&db, "Empty shelf", &[]);

        let scoped = search(&db, &definition("beach", collection_scope(&empty))).unwrap();
        assert_eq!(scoped.total_documents, 0, "no member means no hits");
        assert!(!scoped.truncated, "a silent search is not a narrowed one");
    }

    #[test]
    fn metadata_search_respects_the_collection_scope() {
        let db = Database::open_in_memory().unwrap();
        let member = document(
            &db,
            "member",
            "Housing the archive",
            "D",
            &[(1, "plain text")],
        );
        document(
            &db,
            "visitor",
            "Housing the guests",
            "E",
            &[(1, "plain text")],
        );
        let collection_id = collection(&db, "Records", &[&member]);

        let library = search(&db, &definition("housing", library_scope())).unwrap();
        assert_eq!(
            library.total_documents, 2,
            "unscoped, both books are titled something about housing"
        );

        let scoped = search(
            &db,
            &definition("housing", collection_scope(&collection_id)),
        )
        .unwrap();
        assert_eq!(
            titles(&scoped),
            ["Housing the archive"],
            "the metadata search stops at the collection's members"
        );
    }

    #[test]
    fn regex_search_respects_the_collection_scope() {
        let db = Database::open_in_memory().unwrap();
        let member = document(
            &db,
            "member",
            "The Quiet Land",
            "D",
            &[(1, "the seismograph trembles once")],
        );
        document(
            &db,
            "visitor",
            "The Loud Land",
            "E",
            &[(1, "the seismograph listens twice")],
        );
        let collection_id = collection(&db, "Holidays", &[&member]);

        let library = search(
            &db,
            &SearchDefinition {
                query: r"seismo[a-z]+".into(),
                scope: library_scope(),
                target: SearchTarget::Text,
                options: SearchOptions {
                    regex: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert_eq!(library.total_documents, 2, "unscoped, both pages match");

        let scoped = search(
            &db,
            &SearchDefinition {
                query: r"seismo[a-z]+".into(),
                scope: collection_scope(&collection_id),
                target: SearchTarget::Text,
                options: SearchOptions {
                    regex: true,
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert_eq!(
            titles(&scoped),
            ["The Quiet Land"],
            "the regex scan also stops at the collection's members"
        );
    }

    #[test]
    fn a_collection_scope_round_trips_its_wire_form() {
        // The frontend switches scope as a discriminated union; the collection
        // has to arrive with its id, not be flattened into the whole library.
        let scope = collection_scope("coll-1");
        let json = serde_json::to_value(&scope).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "collection", "collection_id": "coll-1"})
        );
        let back: SearchScope = serde_json::from_value(json).unwrap();
        assert_eq!(back, scope);
    }
}
