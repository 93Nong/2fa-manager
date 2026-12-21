# 2FA 账号管理（2FA Manager）

一个本地运行的 Windows 2FA 账号管理小工具：保存账号、密码和 TOTP 密钥，
点一下就能用密钥生成动态码并自动复制。Tauri 2 + 系统 WebView2，
exe 约 3 MB，免安装、断网可用，数据只存在本机。

![2FA 账号管理界面](screenshot-gpt-claude.png)

## 功能

- 手动添加 / 编辑 / 删除账号：类型/平台、账号、密码、密钥、备注
- 按类型/平台分组列表，一行看全：账号 | 密码 | 密钥 | 动态码 | 备注 | 操作；分组默认收起，点分组头展开/收起，展开状态会记住（搜索时匹配账号直接显示）；分组排序有「自由排序 / 字母排序」两种模式可切换：自由排序按住分组头前面的手柄可自由拖动调整顺序，也可用分组头右侧 ↑↓ 上下移动；字母排序只按首字母显示方便查找，不改变自由排序的顺序，切回自由排序即恢复原样；排序方式和顺序都保存在 data.json 里
- 密码和密钥默认隐藏，点眼睛显示/隐藏，一键复制（隐藏状态也能复制原文）
- 「获取动态码」按钮：自动用该行已保存的密钥算出当前动态码并复制到剪贴板
- 顶部快速取码：粘贴 `otpauth://` 链接或 Base32 密钥立即出码，可保存到列表
- 标准 TOTP（RFC 6238）：默认 6 位 / 30 秒 / SHA-1，支持 otpauth 参数
  digits / period / algorithm（SHA256 / SHA512）
- 搜索、批量选择/删除、一键全部隐藏
- JSON 导入/导出（导入兼容包含 `secret` 的 JSON 数组，`accountName` 可选）

## 数据存放

数据存在 exe 同目录的 `data.json`（同目录不可写时回退到
`%APPDATA%\2FA账号管理`）。每次保存自动保留上一版 `data.json.bak`，
数据文件损坏时自动从备份恢复。备份就是拷走 `data.json`。

> ⚠️ 注意：`data.json` 是明文 JSON（没有主密码加密，这是本工具的设计取舍：
> 打开即用）。请把程序文件夹放在只有自己能访问的位置，
> 不要把 `data.json` 上传到公开仓库或发给别人。

## 运行要求

- Windows 10 / 11 64 位
- WebView2 Runtime（Win10/11 一般自带；缺失时到微软官网安装
  Microsoft Edge WebView2 Runtime）

首次打开未签名的 exe 时，Windows SmartScreen 可能拦截，
点「更多信息」→「仍要运行」即可。

## 直接使用（推荐：git clone）

仓库根目录附带现成的 `2FA-Manager.exe`，clone 下来双击即可使用，
不需要安装 Rust，也不会触发 SmartScreen 拦截：

```bash
git clone https://github.com/93Nong/2fa-manager.git
cd 2fa-manager
# 双击 2FA-Manager.exe
```

更新时在该目录执行 `git pull` 即可，`data.json`（你的账号数据）
已被 .gitignore 排除，不会被覆盖或上传。

注意：不要用 GitHub 页面上的 Code → Download ZIP 下载，
浏览器下载的 exe 会带「来自互联网」标记，首次打开会被
SmartScreen 拦截（点「更多信息」→「仍要运行」可放行）。

## 从源码构建

需要 Rust 工具链。图标文件以 base64 文本形式存放在
`src-tauri/icons/*.b64`，构建前先还原：

```bash
python scripts/restore-icons.py
cd src-tauri
cargo build --release
```

产物在 `src-tauri/target/release/`。在 Linux 上交叉编译 Windows 版
可用 cargo-xwin（需要 clang/lld），细节见原开发记录。

测试：

```bash
node scripts/test-totp.js        # RFC 6238 向量测试
cd src-tauri && cargo test --lib # 数据层测试
```

## 结构

- `ui/index.html` — 界面（单文件，无外部资源）
- `src-tauri/src/main.rs` — Tauri 入口 + 桥接命令
- `src-tauri/src/store.rs` — 数据存放（原子写、备份、损坏恢复）
- `scripts/` — 测试脚本与图标还原脚本
