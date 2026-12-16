use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::UNIX_EPOCH;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

const SKIP_SCAN_DIR_NAMES: &[&str] = &[
    "Library",
    "Applications",
    "Pictures",
    "Movies",
    "Music",
    "Downloads",
    "Public",
    "OrbStack",
];

const AGENT_WORKTREE_CONTAINERS: &[&str] = &[
    ".claude/worktrees",
    ".ideafactory/worktrees",
    ".worktrees",
];

const REBUILDABLE_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".venv",
    "venv",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".astro",
    "dist",
    "build",
    ".turbo",
    ".cache",
    ".parcel-cache",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".gradle",
    "Pods",
    "DerivedData",
    "coverage",
    ".tox",
    ".nox",
    ".output",
    ".vite",
    ".angular",
    "out",
    ".godot",
    ".vercel",
    ".bundle",
    "dist-test",
];

const NON_GIT_REBUILDABLE_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".next",
    ".nuxt",
    ".turbo",
    ".parcel-cache",
    ".vite",
    "Pods",
];

fn is_rebuildable_name(name: &str) -> bool {
    REBUILDABLE_DIR_NAMES.contains(&name)
}

fn is_non_git_rebuildable_name(name: &str) -> bool {
    NON_GIT_REBUILDABLE_DIR_NAMES.contains(&name)
}

fn is_skip_scan_name(name: &str) -> bool {
    SKIP_SCAN_DIR_NAMES.contains(&name)
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(unix)]
fn entry_allocated_bytes(meta: &fs::Metadata, seen_inodes: &mut HashSet<(u64, u64)>) -> u64 {
    let key = (meta.dev(), meta.ino());
    if !seen_inodes.insert(key) {
        return 0;
    }
    // blocks() is in 512-byte units, matching `du -sk`
    meta.blocks().saturating_mul(512)
}

#[cfg(not(unix))]
fn entry_allocated_bytes(meta: &fs::Metadata, _seen_inodes: &mut HashSet<(u64, u64)>) -> u64 {
    meta.len()
}

fn dir_size_bytes(root: &Path) -> u64 {
    let mut seen: HashSet<(u64, u64)> = HashSet::new();
    let mut stack = vec![root.to_path_buf()];
    let mut total: u64 = 0;

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                total = total.saturating_add(entry_allocated_bytes(&meta, &mut seen));
                stack.push(entry.path());
            } else if meta.is_file() {
                total = total.saturating_add(entry_allocated_bytes(&meta, &mut seen));
            }
        }
    }
    total
}

fn is_stub_dir(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut has_stub = false;
    let mut has_git = false;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if s == ".reposhelf.json" {
            has_stub = true;
        } else if s == ".git" {
            has_git = true;
        }
    }
    has_stub && !has_git
}

#[derive(Clone)]
struct Discovered {
    full_path: PathBuf,
    kind: &'static str, // "stub" | "git" | "non-git"
    is_agent_worktree: bool,
    display_name_override: Option<String>,
}

fn discover_nested_agent_worktrees(
    parent_repo: &Path,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<Discovered>,
) {
    let parent_name = parent_repo
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();

    for rel_container in AGENT_WORKTREE_CONTAINERS {
        let container = parent_repo.join(rel_container);
        let Ok(entries) = fs::read_dir(&container) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let full_path = entry.path();
            if visited.contains(&full_path) {
                continue;
            }
            if is_stub_dir(&full_path) {
                visited.insert(full_path.clone());
                out.push(Discovered {
                    full_path,
                    kind: "stub",
                    is_agent_worktree: true,
                    display_name_override: Some(format!("{parent_name}/{name}")),
                });
                continue;
            }
            if fs::symlink_metadata(full_path.join(".git")).is_ok() {
                visited.insert(full_path.clone());
                out.push(Discovered {
                    full_path,
                    kind: "git",
                    is_agent_worktree: true,
                    display_name_override: Some(format!("{parent_name}/{name}")),
                });
            }
        }
    }
}

fn discover_targets(roots: &[(PathBuf, usize)], include_non_git: bool) -> Vec<Discovered> {
    let mut out = Vec::new();
    let mut visited: HashSet<PathBuf> = HashSet::new();

    fn walk(
        dir: &Path,
        depth: usize,
        max_depth: usize,
        include_non_git: bool,
        visited: &mut HashSet<PathBuf>,
        out: &mut Vec<Discovered>,
    ) {
        let Ok(resolved) = fs::canonicalize(dir) else {
            return;
        };
        if !visited.insert(resolved) {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.ends_with(".app") {
                continue;
            }
            if is_skip_scan_name(&name) || is_rebuildable_name(&name) {
                continue;
            }
            let full_path = entry.path();
            if visited.contains(&full_path) {
                continue;
            }
            if is_stub_dir(&full_path) {
                visited.insert(full_path.clone());
                out.push(Discovered {
                    full_path,
                    kind: "stub",
                    is_agent_worktree: false,
                    display_name_override: None,
                });
                continue;
            }
            if fs::symlink_metadata(full_path.join(".git")).is_ok() {
                visited.insert(full_path.clone());
                discover_nested_agent_worktrees(&full_path, visited, out);
                out.push(Discovered {
                    full_path,
                    kind: "git",
                    is_agent_worktree: false,
                    display_name_override: None,
                });
                continue;
            }
            if depth == 0 && include_non_git {
                out.push(Discovered {
                    full_path: full_path.clone(),
                    kind: "non-git",
                    is_agent_worktree: false,
                    display_name_override: None,
                });
            }
            if depth + 1 < max_depth {
                walk(&full_path, depth + 1, max_depth, include_non_git, visited, out);
            }
        }
    }

    for (root, max_depth) in roots {
        walk(root, 0, *max_depth, include_non_git, &mut visited, &mut out);
    }
    out
}

fn parse_git_worktree_and_remote(repo_path: &Path) -> (bool, Option<String>, Option<String>) {
    let dot_git = repo_path.join(".git");
    let Ok(meta) = fs::symlink_metadata(&dot_git) else {
        return (false, None, None);
    };

    let (is_worktree, common_dir) = if meta.is_file() {
        let Ok(content) = fs::read_to_string(&dot_git) else {
            return (true, None, None);
        };
        let gitdir_raw = content
            .lines()
            .find_map(|l| l.strip_prefix("gitdir:"))
            .map(|s| s.trim())
            .unwrap_or("");
        if gitdir_raw.is_empty() {
            return (true, None, None);
        }
        let gitdir = if Path::new(gitdir_raw).is_absolute() {
            PathBuf::from(gitdir_raw)
        } else {
            repo_path.join(gitdir_raw)
        };
        let common = match fs::read_to_string(gitdir.join("commondir")) {
            Ok(c) => {
                let trimmed = c.trim();
                let p = if Path::new(trimmed).is_absolute() {
                    PathBuf::from(trimmed)
                } else {
                    gitdir.join(trimmed)
                };
                fs::canonicalize(&p).unwrap_or(p)
            }
            Err(_) => gitdir.clone(),
        };
        (true, common)
    } else {
        (false, dot_git)
    };

    let main_worktree_path = if is_worktree {
        if common_dir.file_name().map(|n| n == ".git").unwrap_or(false) {
            common_dir.parent().map(|p| p.to_string_lossy().into_owned())
        } else {
            None
        }
    } else {
        None
    };

    let remote_url = parse_remote_from_git_config(&common_dir.join("config"));
    (is_worktree, main_worktree_path, remote_url)
}

fn parse_remote_from_git_config(config_path: &Path) -> Option<String> {
    let content = fs::read_to_string(config_path).ok()?;
    let mut current_remote: Option<String> = None;
    let mut origin_url: Option<String> = None;
    let mut first_url: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            current_remote = None;
            if let Some(rest) = line.strip_prefix("[remote \"") {
                if let Some(name) = rest.strip_suffix("\"]") {
                    current_remote = Some(name.to_string());
                }
            }
            continue;
        }
        if let Some(ref remote_name) = current_remote {
            if let Some(val) = line.strip_prefix("url") {
                let val = val.trim_start();
                if let Some(url) = val.strip_prefix('=') {
                    let u = url.trim().to_string();
                    if remote_name == "origin" {
                        origin_url = Some(u);
                        break;
                    } else if first_url.is_none() {
                        first_url = Some(u);
                    }
                }
            }
        }
    }
    origin_url.or(first_url)
}

struct ArtifactCandidate {
    rel_path: String,
    abs_path: String,
    size_bytes: u64,
}

struct OversizedCandidate {
    rel_path: String,
    size_bytes: u64,
}

fn scan_repo_internals(
    repo_path: &Path,
    is_git: bool,
    max_oversized_bytes: u64,
) -> (u64, Vec<ArtifactCandidate>, Vec<OversizedCandidate>) {
    let mut seen: HashSet<(u64, u64)> = HashSet::new();
    let mut total_bytes: u64 = 0;
    let mut artifacts: Vec<ArtifactCandidate> = Vec::new();
    let mut oversized: Vec<OversizedCandidate> = Vec::new();

    // Stack item: (abs_dir, rel_prefix, depth, in_rebuildable)
    let mut stack: Vec<(PathBuf, String, usize, bool)> =
        vec![(repo_path.to_path_buf(), String::new(), 0, false)];

    while let Some((dir, rel_prefix, depth, in_rebuildable)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();

            if meta.is_dir() {
                total_bytes = total_bytes.saturating_add(entry_allocated_bytes(&meta, &mut seen));
                if depth == 0 && name == ".git" {
                    // Size .git directory but don't scan it for artifacts or oversized files
                    total_bytes = total_bytes.saturating_add(dir_size_bytes(&entry.path()));
                    continue;
                }

                let rel_path = if rel_prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{rel_prefix}/{name}")
                };

                if rel_path == ".claude/worktrees"
                    || rel_path == ".ideafactory/worktrees"
                    || rel_path == ".worktrees"
                {
                    // Still count its bytes (parent deduplication subtracts child worktree sizes)
                    total_bytes = total_bytes.saturating_add(dir_size_bytes(&entry.path()));
                    continue;
                }

                if !in_rebuildable && depth <= 4 {
                    let is_art = if is_git {
                        is_rebuildable_name(&name)
                    } else if is_non_git_rebuildable_name(&name) {
                        true
                    } else if name == "target" {
                        dir.join("Cargo.toml").exists()
                    } else {
                        false
                    };

                    if is_art {
                        let art_size = dir_size_bytes(&entry.path());
                        total_bytes = total_bytes.saturating_add(art_size);
                        artifacts.push(ArtifactCandidate {
                            rel_path,
                            abs_path: entry.path().to_string_lossy().into_owned(),
                            size_bytes: art_size,
                        });
                        continue;
                    }
                }

                stack.push((entry.path(), rel_path, depth + 1, in_rebuildable));
            } else if meta.is_file() {
                total_bytes = total_bytes.saturating_add(entry_allocated_bytes(&meta, &mut seen));
                if !in_rebuildable && max_oversized_bytes > 0 && meta.len() > max_oversized_bytes {
                    let rel_path = if rel_prefix.is_empty() {
                        name
                    } else {
                        format!("{rel_prefix}/{name}")
                    };
                    oversized.push(OversizedCandidate {
                        rel_path,
                        size_bytes: meta.len(),
                    });
                }
            }
        }
    }

    artifacts.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    oversized.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    (total_bytes, artifacts, oversized)
}

fn dir_mtime_ms(path: &Path) -> Option<u128> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    modified
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis())
}

fn cmd_scan_workspace(args: &[String]) {
    if args.len() < 3 {
        eprintln!("Usage: scan-workspace <include_non_git:0|1> <max_oversized_bytes> <root::depth>...");
        std::process::exit(2);
    }
    let include_non_git = args[0] == "1";
    let max_oversized_bytes: u64 = args[1].parse().unwrap_or(95 * 1024 * 1024);

    let mut roots: Vec<(PathBuf, usize)> = Vec::new();
    for spec in &args[2..] {
        if let Some((dir, depth_str)) = spec.rsplit_once("::") {
            let depth = depth_str.parse().unwrap_or(3);
            roots.push((PathBuf::from(dir), depth));
        } else {
            roots.push((PathBuf::from(spec), 3));
        }
    }

    let targets = discover_targets(&roots, include_non_git);
    let results: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::with_capacity(targets.len())));
    let queue: Arc<Mutex<Vec<Discovered>>> = Arc::new(Mutex::new(targets));

    let num_threads = thread::available_parallelism()
        .map(|n| n.get().min(12))
        .unwrap_or(4);

    let mut handles = Vec::with_capacity(num_threads);
    for _ in 0..num_threads {
        let q = Arc::clone(&queue);
        let res = Arc::clone(&results);
        handles.push(thread::spawn(move || loop {
            let item = {
                let mut guard = q.lock().unwrap();
                guard.pop()
            };
            let Some(t) = item else { break };

            let (size_bytes, artifacts, oversized, is_wt, main_wt, remote_url, mtime_ms) =
                if t.kind == "stub" {
                    (0, Vec::new(), Vec::new(), false, None, None, dir_mtime_ms(&t.full_path))
                } else {
                    let is_git = t.kind == "git";
                    let (sz, arts, ov) = scan_repo_internals(&t.full_path, is_git, max_oversized_bytes);
                    let (wt, main_wt, rem) = if is_git {
                        parse_git_worktree_and_remote(&t.full_path)
                    } else {
                        (false, None, None)
                    };
                    (sz, arts, ov, wt, main_wt, rem, dir_mtime_ms(&t.full_path))
                };

            let arts_json = artifacts
                .iter()
                .map(|a| {
                    format!(
                        "{{\"relPath\":{},\"absPath\":{},\"sizeBytes\":{}}}",
                        json_escape(&a.rel_path),
                        json_escape(&a.abs_path),
                        a.size_bytes
                    )
                })
                .collect::<Vec<_>>()
                .join(",");

            let ov_json = oversized
                .iter()
                .map(|o| {
                    format!(
                        "{{\"relPath\":{},\"sizeBytes\":{}}}",
                        json_escape(&o.rel_path),
                        o.size_bytes
                    )
                })
                .collect::<Vec<_>>()
                .join(",");

            let entry_json = format!(
                "{{\"fullPath\":{},\"kind\":{},\"isAgentWorktree\":{},\"displayNameOverride\":{},\"sizeBytes\":{},\"isWorktree\":{},\"mainWorktreePath\":{},\"remoteUrl\":{},\"mtimeMs\":{},\"artifacts\":[{}],\"oversized\":[{}]}}",
                json_escape(&t.full_path.to_string_lossy()),
                json_escape(t.kind),
                t.is_agent_worktree,
                t.display_name_override.as_deref().map(json_escape).unwrap_or_else(|| "null".to_string()),
                size_bytes,
                is_wt,
                main_wt.as_deref().map(json_escape).unwrap_or_else(|| "null".to_string()),
                remote_url.as_deref().map(json_escape).unwrap_or_else(|| "null".to_string()),
                mtime_ms.map(|m| m.to_string()).unwrap_or_else(|| "null".to_string()),
                arts_json,
                ov_json
            );

            res.lock().unwrap().push(entry_json);
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    let final_entries = results.lock().unwrap();
    println!("{{\"targets\":[{}]}}", final_entries.join(","));
}

fn cmd_size_paths(args: &[String]) {
    let queue: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(args.to_vec()));
    let results: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::with_capacity(args.len())));
    let num_threads = thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(4)
        .min(args.len().max(1));

    let mut handles = Vec::with_capacity(num_threads);
    for _ in 0..num_threads {
        let q = Arc::clone(&queue);
        let res = Arc::clone(&results);
        handles.push(thread::spawn(move || loop {
            let item = {
                let mut guard = q.lock().unwrap();
                guard.pop()
            };
            let Some(p) = item else { break };
            let bytes = dir_size_bytes(Path::new(&p));
            res.lock().unwrap().push(format!("{}:{}", json_escape(&p), bytes));
        }));
    }
    for h in handles {
        let _ = h.join();
    }
    let final_entries = results.lock().unwrap();
    println!("{{\"sizes\":{{{}}}}}", final_entries.join(","));
}

fn cmd_oversized(args: &[String]) {
    if args.len() < 2 {
        eprintln!("Usage: oversized <repoPath> <maxBytes>");
        std::process::exit(2);
    }
    let repo_path = Path::new(&args[0]);
    let max_bytes: u64 = args[1].parse().unwrap_or(95 * 1024 * 1024);
    let (_, _, oversized) = scan_repo_internals(repo_path, true, max_bytes);
    let items = oversized
        .iter()
        .map(|o| {
            format!(
                "{{\"relPath\":{},\"sizeBytes\":{}}}",
                json_escape(&o.rel_path),
                o.size_bytes
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    println!("{{\"files\":[{items}]}}");
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("Usage: reposhelf-fast <scan-workspace|size-paths|oversized> ...");
        std::process::exit(2);
    }
    match args[0].as_str() {
        "scan-workspace" => cmd_scan_workspace(&args[1..]),
        "size-paths" => cmd_size_paths(&args[1..]),
        "oversized" => cmd_oversized(&args[1..]),
        other => {
            eprintln!("Unknown subcommand: {other}");
            std::process::exit(2);
        }
    }
}
