//! 数据存放逻辑，与 Electron 版 data-store.js 完全同格式、同行为：
//! - 优先存 exe 同目录 data.json；同目录不可写时回退用户数据目录。
//! - 原子写（临时文件 + 改名），覆盖前把旧 data.json 备份为 data.json.bak
//!   （仅当旧文件可正常解析时，避免损坏文件冲掉好备份）。
//! - data.json 损坏时自动从 data.json.bak 恢复；两者都坏则以空列表打开且不覆盖原文件。
//! - 文件格式：{"version":1,"accounts":[{id,platform,account,password,secret,note,createdAt,updatedAt}],"groupOrder":["平台名",...],"expandedGroups":["平台名",...],"sortMode":"free"|"alpha"}
//!   groupOrder 是用户自定义的分组顺序（自由排序）、expandedGroups 是已展开的分组、
//!   sortMode 是排序模式（free 自由排序 / alpha 字母排序仅显示，不改 groupOrder），都可缺省；
//!   expandedGroups 缺省/为空 = 全部分组默认收起，sortMode 缺省 = free。旧版 data.json（无此字段或裸数组）
//!   拷到新版 exe 旁边即可直接使用。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DATA_FILE: &str = "data.json";
pub const BACKUP_FILE: &str = "data.json.bak";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub platform: String,
    pub account: String,
    pub password: String,
    pub secret: String,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadResult {
    pub accounts: Vec<Account>,
    pub group_order: Vec<String>,
    pub expanded_groups: Vec<String>,
    pub sort_mode: String,
    pub data_path: String,
    pub recovered: bool,
    pub corrupted: bool,
    pub source: String,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".2fa-write-test-{}", std::process::id()));
    let ok = fs::write(&probe, b"ok").is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

/// 决定数据目录：portable_dir（exe 同目录）可写就用它，否则 fallback_dir。
/// 返回 (目录, 来源标识 "portable" / "userData")，与 Electron 版一致。
pub fn resolve_data_dir(portable_dir: Option<&Path>, fallback_dir: &Path) -> (PathBuf, &'static str) {
    if let Some(dir) = portable_dir {
        if is_writable_dir(dir) {
            return (dir.to_path_buf(), "portable");
        }
    }
    let _ = fs::create_dir_all(fallback_dir);
    (fallback_dir.to_path_buf(), "userData")
}

fn str_field(v: &Value) -> String {
    match v.as_str() {
        Some(s) => s.chars().take(4096).collect(),
        None => String::new(),
    }
}

fn gen_id() -> String {
    // 与前端 uid() 同风格：'a' + 时间36进制 + 随机36进制
    let t = now_ms();
    let mut x = (t as u64) ^ ((std::process::id() as u64) << 32);
    // xorshift 取随机段
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    format!("a{:x}{:x}", t, x & 0xffff_ffff)
}

/// 清洗任意 JSON 输入为合法账号列表（与 Electron 版 sanitizeAccounts 同规则）。
pub fn sanitize_accounts(input: &Value) -> Vec<Account> {
    let arr = match input.as_array() {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for raw in arr {
        if !raw.is_object() {
            continue;
        }
        let account = str_field(&raw["account"]);
        if account.is_empty() {
            continue;
        }
        let id = str_field(&raw["id"]);
        let ts = |k: &str| raw[k].as_i64().unwrap_or_else(now_ms);
        out.push(Account {
            id: if id.is_empty() { gen_id() } else { id },
            platform: str_field(&raw["platform"]),
            account,
            password: str_field(&raw["password"]),
            secret: str_field(&raw["secret"]),
            note: str_field(&raw["note"]),
            created_at: ts("createdAt"),
            updated_at: ts("updatedAt"),
        });
        if out.len() >= 10000 {
            break;
        }
    }
    out
}

/// 清洗平台名列表（分组顺序/已展开分组共用）：只保留非空字符串、去重、限长。
pub fn sanitize_name_list(input: &Value) -> Vec<String> {
    let arr = match input.as_array() {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut out: Vec<String> = Vec::new();
    for raw in arr {
        let name = match raw.as_str() {
            Some(s) => s.trim().chars().take(256).collect::<String>(),
            None => continue,
        };
        if name.is_empty() || out.contains(&name) {
            continue;
        }
        out.push(name);
        if out.len() >= 1000 {
            break;
        }
    }
    out
}

/// 清洗排序模式：只有 "alpha" 是字母排序，其余（含缺省/非法值）一律自由排序。
pub fn sanitize_sort_mode(input: Option<&Value>) -> String {
    match input.and_then(|v| v.as_str()) {
        Some("alpha") => "alpha".to_string(),
        _ => "free".to_string(),
    }
}

/// 解析 data.json 文本，返回 (账号列表, 分组顺序, 已展开分组, 排序模式)。
/// 旧格式完全兼容：裸数组、或无 groupOrder/expandedGroups 字段时两者均为空
/// （expandedGroups 为空 = 全部分组默认收起），无 sortMode 时默认 free。
pub fn parse_data_text(
    text: &str,
) -> Result<(Vec<Account>, Vec<String>, Vec<String>, String), String> {
    let parsed: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    if parsed.is_array() {
        return Ok((
            sanitize_accounts(&parsed),
            Vec::new(),
            Vec::new(),
            "free".to_string(),
        ));
    }
    if let Some(accounts) = parsed.get("accounts") {
        if accounts.is_array() {
            let group_order = parsed
                .get("groupOrder")
                .map(sanitize_name_list)
                .unwrap_or_default();
            let expanded_groups = parsed
                .get("expandedGroups")
                .map(sanitize_name_list)
                .unwrap_or_default();
            let sort_mode = sanitize_sort_mode(parsed.get("sortMode"));
            return Ok((
                sanitize_accounts(accounts),
                group_order,
                expanded_groups,
                sort_mode,
            ));
        }
    }
    Err("数据格式不正确".to_string())
}

fn write_data_file(
    dir: &Path,
    accounts: &[Account],
    group_order: &[String],
    expanded_groups: &[String],
    sort_mode: &str,
    keep_backup: bool,
) -> Result<PathBuf, String> {
    let data_path = dir.join(DATA_FILE);
    let backup_path = dir.join(BACKUP_FILE);
    let tmp_path = dir.join(format!("{}.tmp-{}", DATA_FILE, std::process::id()));
    let payload = serde_json::to_string_pretty(&serde_json::json!({
        "version": 1,
        "accounts": accounts,
        "groupOrder": group_order,
        "expandedGroups": expanded_groups,
        "sortMode": sort_mode,
    }))
    .map_err(|e| e.to_string())?;

    {
        let mut f = fs::File::create(&tmp_path).map_err(|e| e.to_string())?;
        f.write_all(payload.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    if !keep_backup && data_path.exists() {
        // 只有旧文件能正常解析时才拿它当备份
        if let Ok(old) = fs::read_to_string(&data_path) {
            if parse_data_text(&old).is_ok() {
                let _ = fs::copy(&data_path, &backup_path);
            }
        }
    }
    // Windows 上 rename 不能覆盖已存在文件，先删旧文件再改名；
    // 旧内容已备份到 .bak，此处失败也能靠 .bak 恢复。
    #[cfg(windows)]
    {
        if data_path.exists() {
            let _ = fs::remove_file(&data_path);
        }
    }
    fs::rename(&tmp_path, &data_path).map_err(|e| e.to_string())?;
    Ok(data_path)
}

pub fn load_data(dir: &Path, source: &str) -> LoadResult {
    let data_path = dir.join(DATA_FILE);
    let backup_path = dir.join(BACKUP_FILE);
    let main_exists = data_path.exists();
    if main_exists {
        if let Ok(text) = fs::read_to_string(&data_path) {
            if let Ok((accounts, group_order, expanded_groups, sort_mode)) = parse_data_text(&text)
            {
                return LoadResult {
                    accounts,
                    group_order,
                    expanded_groups,
                    sort_mode,
                    data_path: data_path.to_string_lossy().into_owned(),
                    recovered: false,
                    corrupted: false,
                    source: source.to_string(),
                };
            }
        }
    }
    if backup_path.exists() {
        if let Ok(text) = fs::read_to_string(&backup_path) {
            if let Ok((accounts, group_order, expanded_groups, sort_mode)) = parse_data_text(&text)
            {
                let _ =
                    write_data_file(dir, &accounts, &group_order, &expanded_groups, &sort_mode, true);
                return LoadResult {
                    accounts,
                    group_order,
                    expanded_groups,
                    sort_mode,
                    data_path: data_path.to_string_lossy().into_owned(),
                    recovered: true,
                    corrupted: false,
                    source: source.to_string(),
                };
            }
        }
    }
    LoadResult {
        accounts: Vec::new(),
        group_order: Vec::new(),
        expanded_groups: Vec::new(),
        sort_mode: "free".to_string(),
        data_path: data_path.to_string_lossy().into_owned(),
        recovered: false,
        corrupted: main_exists,
        source: source.to_string(),
    }
}

pub fn save_data(
    dir: &Path,
    accounts_json: &Value,
    group_order_json: Option<&Value>,
    expanded_groups_json: Option<&Value>,
    sort_mode_json: Option<&Value>,
) -> Result<PathBuf, String> {
    let clean = sanitize_accounts(accounts_json);
    // 调用方没传顺序/展开状态/排序模式时保留现有文件里的，避免误清
    let existing = if group_order_json.is_none()
        || expanded_groups_json.is_none()
        || sort_mode_json.is_none()
    {
        fs::read_to_string(dir.join(DATA_FILE))
            .ok()
            .and_then(|text| parse_data_text(&text).ok())
    } else {
        None
    };
    let group_order = match group_order_json {
        Some(v) => sanitize_name_list(v),
        None => existing
            .as_ref()
            .map(|(_, order, _, _)| order.clone())
            .unwrap_or_default(),
    };
    let expanded_groups = match expanded_groups_json {
        Some(v) => sanitize_name_list(v),
        None => existing
            .as_ref()
            .map(|(_, _, expanded, _)| expanded.clone())
            .unwrap_or_default(),
    };
    let sort_mode = match sort_mode_json {
        Some(v) => sanitize_sort_mode(Some(v)),
        None => existing
            .as_ref()
            .map(|(_, _, _, mode)| mode.clone())
            .unwrap_or_else(|| "free".to_string()),
    };
    write_data_file(dir, &clean, &group_order, &expanded_groups, &sort_mode, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("2fa-store-test-{}-{}-{}", std::process::id(), tag, n));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample() -> Value {
        json!([
            {"id":"a1","platform":"GitHub","account":"me@example.com","password":"pw","secret":"JBSWY3DPEHPK3PXP","note":"主号","createdAt":111,"updatedAt":222},
            {"id":"a2","platform":"","account":"second","password":"","secret":"","note":"","createdAt":333,"updatedAt":444}
        ])
    }

    #[test]
    fn save_and_load_roundtrip_same_format() {
        let dir = temp_dir("roundtrip");
        let path = save_data(&dir, &sample(), None, None, None).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["version"], 1);
        assert_eq!(v["accounts"][0]["createdAt"], 111);
        let loaded = load_data(&dir, "portable");
        assert_eq!(loaded.accounts.len(), 2);
        assert_eq!(loaded.accounts[0].account, "me@example.com");
        assert!(!loaded.recovered && !loaded.corrupted);
        assert_eq!(loaded.source, "portable");
    }

    #[test]
    fn electron_format_array_and_object_both_parse() {
        // Electron 版格式：{version,accounts}；裸数组也兼容
        let obj = r#"{"version":1,"accounts":[{"id":"x","platform":"Google","account":"u","password":"p","secret":"s","note":"n","createdAt":1,"updatedAt":2}]}"#;
        let (rows, order, expanded, mode) = parse_data_text(obj).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(order.is_empty(), "旧格式无 groupOrder 字段时顺序为空");
        assert!(expanded.is_empty(), "旧格式无 expandedGroups 字段时全部分组默认收起");
        assert_eq!(mode, "free", "旧格式无 sortMode 字段时默认自由排序");
        let arr = r#"[{"account":"u2","secret":"s"}]"#;
        let (rows, order, expanded_arr, mode_arr) = parse_data_text(arr).unwrap();
        assert!(order.is_empty(), "裸数组旧格式无分组顺序");
        assert!(expanded_arr.is_empty(), "裸数组旧格式无展开状态，默认全收起");
        assert_eq!(mode_arr, "free", "裸数组旧格式无排序模式，默认自由排序");
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].id.is_empty());
        assert!(parse_data_text("{}").is_err());
        assert!(parse_data_text("not json").is_err());
    }

    #[test]
    fn group_order_roundtrip_and_sanitize() {
        let dir = temp_dir("grouporder");
        // 保存时带顺序（含重复、空串、非字符串，应被清洗）
        let order = json!(["Google", "GitHub", "Google", "", 123, " 未分类 "]);
        let path = save_data(&dir, &sample(), Some(&order), None, None).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["groupOrder"], json!(["Google", "GitHub", "未分类"]));
        let loaded = load_data(&dir, "portable");
        assert_eq!(loaded.group_order, vec!["Google", "GitHub", "未分类"]);
        assert_eq!(loaded.accounts.len(), 2);
        // 不传顺序保存时保留已有顺序，不误清
        save_data(&dir, &sample(), None, None, None).unwrap();
        assert_eq!(
            load_data(&dir, "portable").group_order,
            vec!["Google", "GitHub", "未分类"]
        );
        // 显式传空数组则清空
        save_data(&dir, &sample(), Some(&json!([])), None, None).unwrap();
        assert!(load_data(&dir, "portable").group_order.is_empty());
        // 清洗规则：非数组 -> 空
        assert!(sanitize_name_list(&json!("nope")).is_empty());
        assert!(sanitize_name_list(&json!(null)).is_empty());
    }

    #[test]
    fn expanded_groups_roundtrip_and_sanitize() {
        let dir = temp_dir("expanded");
        // 保存展开状态（含重复、空串、非字符串，应被清洗）
        let expanded = json!(["GitHub", "GitHub", "", 42, " Google "]);
        let path = save_data(&dir, &sample(), None, Some(&expanded), None).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["expandedGroups"], json!(["GitHub", "Google"]));
        assert_eq!(load_data(&dir, "portable").expanded_groups, vec!["GitHub", "Google"]);
        // 不传展开状态保存时保留已有，不误清
        save_data(&dir, &sample(), None, None, None).unwrap();
        assert_eq!(load_data(&dir, "portable").expanded_groups, vec!["GitHub", "Google"]);
        // 显式传空数组 = 全部收起
        save_data(&dir, &sample(), None, Some(&json!([])), None).unwrap();
        assert!(load_data(&dir, "portable").expanded_groups.is_empty());
        // 从备份恢复时展开状态一并恢复
        save_data(&dir, &sample(), None, Some(&json!(["GitHub"])), None).unwrap();
        save_data(&dir, &json!([{"account":"only","secret":"s"}]), None, Some(&json!([])), None).unwrap();
        fs::write(dir.join(DATA_FILE), "{broken").unwrap();
        let loaded = load_data(&dir, "portable");
        assert!(loaded.recovered);
        assert_eq!(loaded.expanded_groups, vec!["GitHub"]);
    }

    #[test]
    fn sort_mode_roundtrip_and_default() {
        let dir = temp_dir("sortmode");
        // 保存字母模式，文件与读取都应是 alpha
        let path = save_data(&dir, &sample(), None, None, Some(&json!("alpha"))).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["sortMode"], json!("alpha"));
        assert_eq!(load_data(&dir, "portable").sort_mode, "alpha");
        // 不传模式保存时保留已有模式，不误清
        save_data(&dir, &sample(), None, None, None).unwrap();
        assert_eq!(load_data(&dir, "portable").sort_mode, "alpha");
        // 切回自由排序
        save_data(&dir, &sample(), None, None, Some(&json!("free"))).unwrap();
        assert_eq!(load_data(&dir, "portable").sort_mode, "free");
        // 非法值一律按自由排序
        save_data(&dir, &sample(), None, None, Some(&json!("junk"))).unwrap();
        assert_eq!(load_data(&dir, "portable").sort_mode, "free");
        assert_eq!(sanitize_sort_mode(None), "free");
        assert_eq!(sanitize_sort_mode(Some(&json!(42))), "free");
        // 从备份恢复时排序模式一并恢复
        save_data(&dir, &sample(), None, None, Some(&json!("alpha"))).unwrap();
        save_data(
            &dir,
            &json!([{"account":"only","secret":"s"}]),
            None,
            None,
            Some(&json!("free")),
        )
        .unwrap();
        fs::write(dir.join(DATA_FILE), "{broken").unwrap();
        let loaded = load_data(&dir, "portable");
        assert!(loaded.recovered);
        assert_eq!(loaded.sort_mode, "alpha");
    }

    #[test]
    fn backup_created_and_corruption_recovered() {
        let dir = temp_dir("backup");
        save_data(&dir, &sample(), None, None, None).unwrap();
        // 第二次保存应生成 .bak（上一版内容）
        save_data(&dir, &json!([{"account":"only","secret":"s"}]), None, None, None).unwrap();
        assert!(dir.join(BACKUP_FILE).exists());
        // 弄坏 data.json，应从 .bak 恢复出上一版 2 条
        fs::write(dir.join(DATA_FILE), "{broken").unwrap();
        let loaded = load_data(&dir, "portable");
        assert!(loaded.recovered);
        assert_eq!(loaded.accounts.len(), 2);
        // 恢复后 data.json 已写回可解析
        assert!(parse_data_text(&fs::read_to_string(dir.join(DATA_FILE)).unwrap()).is_ok());
    }

    #[test]
    fn both_corrupted_reports_corrupted_and_keeps_files() {
        let dir = temp_dir("bothbad");
        fs::write(dir.join(DATA_FILE), "xx").unwrap();
        fs::write(dir.join(BACKUP_FILE), "yy").unwrap();
        let loaded = load_data(&dir, "portable");
        assert!(loaded.corrupted);
        assert!(loaded.accounts.is_empty());
        assert_eq!(fs::read_to_string(dir.join(DATA_FILE)).unwrap(), "xx");
    }

    #[test]
    fn first_run_empty_and_sanitize_rules() {
        let dir = temp_dir("first");
        let loaded = load_data(&dir, "userData");
        assert!(loaded.accounts.is_empty() && !loaded.corrupted && !loaded.recovered);
        let cleaned = sanitize_accounts(&json!([
            {"account":""},
            {"nope":1},
            "junk",
            {"account":"ok","password":123,"secret":"s"}
        ]));
        assert_eq!(cleaned.len(), 1);
        assert_eq!(cleaned[0].password, "");
    }

    #[test]
    fn resolve_dir_portable_then_fallback() {
        let portable = temp_dir("portable");
        let fallback = temp_dir("fallback");
        let (dir, source) = resolve_data_dir(Some(&portable), &fallback);
        assert_eq!(source, "portable");
        assert_eq!(dir, portable);
        // portable 是个文件（不可写为目录）时回退
        let file_path = fallback.join("a-file");
        fs::write(&file_path, "x").unwrap();
        let (dir2, source2) = resolve_data_dir(Some(&file_path), &fallback);
        assert_eq!(source2, "userData");
        assert_eq!(dir2, fallback);
    }
}
