#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

//! 2FA 账号管理（Windows 小体积版，Tauri + 系统 WebView2）
//! 桥接命令与 Electron 版 preload 暴露的接口一一对应，返回结构相同。

#[cfg(not(windows))]
fn main() {
    eprintln!("此程序为 Windows 版，请在 Windows 上运行。");
}

#[cfg(windows)]
fn main() {
    windows_app::run();
}

#[cfg(windows)]
mod windows_app {
    use serde::Serialize;
    use serde_json::Value;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::{Manager, State};
    use twofa_manager_lib::store;

    struct DataDir {
        dir: PathBuf,
        source: &'static str,
    }

    struct AppState {
        data_dir: Mutex<Option<DataDir>>,
    }

    fn fallback_dir() -> PathBuf {
        // 与 Electron 版 userData 位置一致：%APPDATA%\2FA账号管理
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.is_empty() {
                return PathBuf::from(appdata).join("2FA账号管理");
            }
        }
        std::env::temp_dir().join("2FA账号管理")
    }

    fn ensure_data_dir(state: &AppState) -> (PathBuf, &'static str) {
        let mut guard = state.data_dir.lock().unwrap();
        if guard.is_none() {
            let portable = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()));
            let (dir, source) = store::resolve_data_dir(portable.as_deref(), &fallback_dir());
            *guard = Some(DataDir { dir, source });
        }
        let info = guard.as_ref().unwrap();
        (info.dir.clone(), info.source)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SaveResult {
        ok: bool,
        data_path: String,
        source: String,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct OkResult {
        ok: bool,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct DialogResult {
        ok: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        canceled: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        file_path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AppInfo {
        version: String,
        data_path: String,
        source: String,
    }

    #[tauri::command]
    fn load_data(state: State<'_, AppState>) -> store::LoadResult {
        let (dir, source) = ensure_data_dir(&state);
        store::load_data(&dir, source)
    }

    #[tauri::command]
    fn save_data(
        state: State<'_, AppState>,
        accounts: Value,
        group_order: Option<Value>,
        expanded_groups: Option<Value>,
        sort_mode: Option<Value>,
    ) -> Result<SaveResult, String> {
        let (dir, source) = ensure_data_dir(&state);
        let data_path = store::save_data(
            &dir,
            &accounts,
            group_order.as_ref(),
            expanded_groups.as_ref(),
            sort_mode.as_ref(),
        )?;
        Ok(SaveResult {
            ok: true,
            data_path: data_path.to_string_lossy().into_owned(),
            source: source.to_string(),
        })
    }

    #[tauri::command]
    fn copy_text(text: String) -> Result<OkResult, String> {
        clipboard_win::set_clipboard_string(&text).map_err(|e| e.to_string())?;
        Ok(OkResult { ok: true })
    }

    fn today_stamp() -> String {
        // Unix 天数 -> 公历日期（Howard Hinnant 算法），避免引入日期库
        let days = (store::now_ms() / 86_400_000) as i64;
        let z = days + 719_468;
        let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = if m <= 2 { y + 1 } else { y };
        format!("{:04}-{:02}-{:02}", y, m, d)
    }

    #[tauri::command]
    async fn export_json(json_text: String) -> Result<DialogResult, String> {
        let file = rfd::AsyncFileDialog::new()
            .set_title("导出账号备份")
            .set_file_name(format!("2fa-accounts-{}.json", today_stamp()))
            .add_filter("JSON 文件", &["json"])
            .save_file()
            .await;
        match file {
            None => Ok(DialogResult {
                ok: false,
                canceled: true,
                file_path: None,
                text: None,
            }),
            Some(handle) => {
                let path = handle.path().to_path_buf();
                std::fs::write(&path, json_text.as_bytes()).map_err(|e| e.to_string())?;
                Ok(DialogResult {
                    ok: true,
                    canceled: false,
                    file_path: Some(path.to_string_lossy().into_owned()),
                    text: None,
                })
            }
        }
    }

    #[tauri::command]
    async fn import_json() -> Result<DialogResult, String> {
        let file = rfd::AsyncFileDialog::new()
            .set_title("导入账号备份")
            .add_filter("JSON 文件", &["json"])
            .pick_file()
            .await;
        match file {
            None => Ok(DialogResult {
                ok: false,
                canceled: true,
                file_path: None,
                text: None,
            }),
            Some(handle) => {
                let path = handle.path().to_path_buf();
                let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
                Ok(DialogResult {
                    ok: true,
                    canceled: false,
                    file_path: Some(path.to_string_lossy().into_owned()),
                    text: Some(text),
                })
            }
        }
    }

    #[tauri::command]
    fn app_info(state: State<'_, AppState>) -> AppInfo {
        let (dir, source) = ensure_data_dir(&state);
        AppInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            data_path: dir.join(store::DATA_FILE).to_string_lossy().into_owned(),
            source: source.to_string(),
        }
    }

    pub fn run() {
        tauri::Builder::default()
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }))
            .manage(AppState {
                data_dir: Mutex::new(None),
            })
            .invoke_handler(tauri::generate_handler![
                load_data,
                save_data,
                copy_text,
                export_json,
                import_json,
                app_info
            ])
            .run(tauri::generate_context!())
            .expect("应用启动失败");
    }
}
