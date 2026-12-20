fn main() {
    // 只在目标为 Windows 时跑 Tauri 构建（嵌入前端资源、图标、manifest）。
    // 本机 Linux 上跑 cargo test 时跳过，方便测数据层逻辑。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        tauri_build::build();
    }
}
