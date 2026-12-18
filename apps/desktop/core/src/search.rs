//! Searching the project's text, with ripgrep's own parts: files git ignores are skipped, and
//! files that are not text are passed over. A search a newer one has replaced stops early.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::overrides::OverrideBuilder;
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};

use crate::{answer, Answer};

/// The longest line shown whole; a longer one is cut around its first match.
const LINE_LIMIT: usize = 400;

#[derive(Default)]
pub struct Searches {
    /// The number of the newest search; an older one gives up when it sees a newer number.
    newest: Arc<AtomicU64>,
}

#[derive(Deserialize)]
pub struct Run {
    root: String,
    query: String,
    /// The query is a regular expression rather than the words themselves.
    regex: bool,
    /// Capital and small letters are told apart.
    case: bool,
    /// Only whole words match.
    word: bool,
    /// Globs of the files searched (`src/**`, `*.ts`), and with a leading `!` of those left out.
    globs: Vec<String>,
    /// The most matches answered with.
    limit: usize,
}

#[derive(Serialize, Clone)]
struct Match {
    /// The line's number, from 1.
    line: u64,
    /// The line, cut around the match when it is long.
    text: String,
    /// Where the match starts and ends in `text`, in UTF-16 units as a browser counts them.
    start: usize,
    end: usize,
    /// The column of the match in the whole line, from 0, in UTF-16 units.
    column: usize,
}

#[derive(Serialize)]
struct Found {
    path: String,
    matches: Vec<Match>,
}

#[derive(Serialize)]
struct Results {
    files: Vec<Found>,
    count: usize,
    /// Whether there were more matches than the limit.
    truncated: bool,
    /// Whether a newer search replaced this one before it finished.
    replaced: bool,
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The nearest character boundary at or before `index`.
fn floor(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// One match of a line, with the line cut to a window around it when the line is long.
fn shown(line: u64, text: &str, start: usize, end: usize) -> Match {
    let column = units(&text[..start]);
    if text.len() <= LINE_LIMIT {
        return Match { line, text: text.to_string(), start: column, end: column + units(&text[start..end]), column };
    }
    let from = floor(text, start.saturating_sub(60));
    let to = floor(text, (from + LINE_LIMIT).max(end.min(from + LINE_LIMIT)));
    let window = &text[from..to];
    let within = units(&text[from..start]);
    let length = units(&text[start..end.min(to)]);
    Match { line, text: window.to_string(), start: within, end: within + length, column }
}

impl Searches {
    pub fn run(&self, run: Run) -> Answer {
        let number = self.newest.fetch_add(1, Ordering::SeqCst) + 1;
        if run.query.is_empty() {
            return answer(Results { files: Vec::new(), count: 0, truncated: false, replaced: false });
        }
        let matcher = RegexMatcherBuilder::new()
            .case_insensitive(!run.case)
            .word(run.word)
            .fixed_strings(!run.regex)
            .build(&run.query)
            .map_err(|error| format!("検索の式が正しくありません: {error}"))?;
        let root = PathBuf::from(&run.root);
        let mut overrides = OverrideBuilder::new(&root);
        for glob in run.globs.iter().filter(|glob| !glob.trim().is_empty()) {
            overrides.add(glob.trim()).map_err(|error| format!("絞り込みの書き方が正しくありません: {error}"))?;
        }
        let overrides = overrides.build().map_err(|error| error.to_string())?;
        let limit = run.limit.clamp(1, 20_000);
        let found: Arc<Mutex<Vec<Found>>> = Arc::default();
        let count = Arc::new(AtomicUsize::new(0));
        let full = Arc::new(AtomicBool::new(false));
        let newest = self.newest.clone();

        WalkBuilder::new(&root).hidden(false).overrides(overrides).filter_entry(|entry| entry.file_name() != ".git").build_parallel().run(|| {
            let matcher = matcher.clone();
            let root = root.clone();
            let found = found.clone();
            let count = count.clone();
            let full = full.clone();
            let newest = newest.clone();
            let mut searcher = SearcherBuilder::new().binary_detection(BinaryDetection::quit(0)).line_number(true).build();
            Box::new(move |entry| {
                if full.load(Ordering::Relaxed) || newest.load(Ordering::Relaxed) != number {
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else { return WalkState::Continue };
                if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                    return WalkState::Continue;
                }
                let mut matches: Vec<Match> = Vec::new();
                let searched = searcher.search_path(
                    &matcher,
                    entry.path(),
                    UTF8(|number, line| {
                        let text = line.trim_end_matches(['\n', '\r']);
                        let _ = matcher.find_iter(text.as_bytes(), |found| {
                            matches.push(shown(number, text, found.start(), found.end()));
                            matches.len() < 200
                        });
                        Ok(matches.len() < 200)
                    }),
                );
                if searched.is_err() || matches.is_empty() {
                    return WalkState::Continue;
                }
                let before = count.fetch_add(matches.len(), Ordering::SeqCst);
                if before + matches.len() >= limit {
                    full.store(true, Ordering::Relaxed);
                    matches.truncate(limit.saturating_sub(before));
                }
                if matches.is_empty() {
                    return WalkState::Quit;
                }
                let path = entry.path().strip_prefix(&root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
                if let Ok(mut found) = found.lock() {
                    found.push(Found { path, matches });
                }
                WalkState::Continue
            })
        });

        let mut files = std::mem::take(&mut *found.lock().map_err(|error| error.to_string())?);
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let total = files.iter().map(|file| file.matches.len()).sum();
        answer(Results { files, count: total, truncated: full.load(Ordering::Relaxed), replaced: self.newest.load(Ordering::Relaxed) != number })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &std::path::Path, query: &str, regex: bool, case: bool, globs: &[&str]) -> serde_json::Value {
        Searches::default()
            .run(Run { root: root.to_string_lossy().into_owned(), query: query.to_string(), regex, case, word: false, globs: globs.iter().map(|glob| (*glob).to_string()).collect(), limit: 100 })
            .unwrap()
    }

    #[test]
    fn finds_words_as_written_and_counts_columns_as_a_browser_does() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("a.ts"), "const 名前 = 'x';\nconst other = 名前 + (1);\n").unwrap();
        std::fs::write(folder.path().join("b.md"), "nothing here\n").unwrap();

        let results = run(folder.path(), "名前", false, false, &[]);
        assert_eq!(results["count"], 2);
        assert_eq!(results["files"][0]["path"], "a.ts");
        assert_eq!(results["files"][0]["matches"][1]["line"], 2);
        assert_eq!(results["files"][0]["matches"][1]["start"], 14);
        assert_eq!(results["files"][0]["matches"][1]["end"], 16);

        // Words as written: the brackets are not a group.
        assert_eq!(run(folder.path(), "(1)", false, false, &[])["count"], 1);
        assert_eq!(run(folder.path(), "CONST", false, true, &[])["count"], 0);
        assert_eq!(run(folder.path(), "CONST", false, false, &[])["count"], 2);
        assert_eq!(run(folder.path(), "o\\w+r", true, false, &[])["count"], 1);
        assert_eq!(run(folder.path(), "nothing", false, false, &["*.ts"])["count"], 0);
        assert_eq!(run(folder.path(), "nothing", false, false, &["!*.ts"])["count"], 1);
    }

    #[test]
    fn cuts_a_long_line_around_its_match() {
        let line = format!("{}needle{}", "a".repeat(1000), "b".repeat(1000));
        let shown = shown(1, &line, 1000, 1006);
        assert!(shown.text.len() <= LINE_LIMIT);
        assert_eq!(&shown.text[shown.start..shown.end], "needle");
        assert_eq!(shown.column, 1000);
    }
}
