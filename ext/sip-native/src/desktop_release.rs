/**
 * [INPUT]: 检查当前程序目录和资料路径。通过 http_client 获取 Sip 最近一次正式发布及其文件清单。
 * [OUTPUT]: can_replace_windows 检查独立目录。latest_windows 返回有完整安装包的正式版本号和文件大小。
 * [POS]: 只读检查。NSH 负责验签、下载和替换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

// NSH 替换程序目录下的所有条目。拒绝混放资料、目录链接和解压到公共目录的副本。
pub(crate) fn can_replace_windows(state: &crate::state::SipState) -> bool {
    cfg!(windows)
        && std::env::current_exe().is_ok_and(|exe| {
            exe.parent().is_some_and(|root| {
                dedicated_directory(root, &[&state.data_dir, &state.subcast.data]).unwrap_or(false)
            })
        })
}

fn dedicated_directory(root: &Path, data_dirs: &[&Path]) -> Result<bool> {
    let root = root.canonicalize()?;
    for dir in data_dirs {
        if dir.canonicalize()?.starts_with(&root) {
            return Ok(false);
        }
    }
    if !root.join("Sip.exe").is_file() || !root.join("nsh/assets/nsh-updater.json").is_file() {
        return Ok(false);
    }
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name();
        let known = match name.to_str() {
            Some("nsh") => kind.is_dir(),
            Some(
                "Sip.exe"
                | "dxcompiler.dll"
                | "dxcompiler.LICENSE-LLVM.txt"
                | "dxcompiler.LICENSE-MIT.txt"
                | "dxcompiler.LICENSE-MS.txt",
            ) => kind.is_file(),
            _ => false,
        };
        if !known {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(crate) async fn latest_windows() -> Result<Value> {
    let release = crate::http_client::client()
        .get("https://api.github.com/repos/joeseesun/sip/releases/latest")
        .header("User-Agent", "Sip-Desktop")
        .timeout(Duration::from_secs(12))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    windows_asset(&release)
}

fn windows_asset(release: &Value) -> Result<Value> {
    ensure!(
        release["draft"] == false && release["prerelease"] == false,
        "没有可用的正式版"
    );
    let version = release["tag_name"]
        .as_str()
        .and_then(|tag| tag.strip_prefix('v'))
        .context("无法读取正式版本号")?;
    ensure!(
        version.split('.').count() == 3
            && version.split('.').all(|part| {
                !part.is_empty()
                    && part.bytes().all(|b| b.is_ascii_digit())
                    && part.parse::<u32>().is_ok()
            }),
        "发布版本号异常"
    );
    let name = format!("Sip-{version}-windows-x86_64.zip");
    let url = format!("https://github.com/joeseesun/sip/releases/download/v{version}/{name}");
    let size = release["assets"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|a| {
                a["name"] == name && a["state"] == "uploaded" && a["browser_download_url"] == url
            })
        })
        .and_then(|a| a["size"].as_u64())
        .filter(|&n| n > 0)
        .context("Windows 安装包仍在准备中，请稍后重新检查")?;
    Ok(json!({"version":version, "size": size}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_desktop_replacement_requires_a_dedicated_directory() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let app = temp.path().join("Sip 测试");
        std::fs::create_dir_all(app.join("nsh/assets"))?;
        for file in ["Sip.exe", "nsh/assets/nsh-updater.json", "dxcompiler.dll"] {
            std::fs::write(app.join(file), b"test")?;
        }
        assert!(dedicated_directory(&app, &[temp.path()])?);
        assert!(!dedicated_directory(&app, &[&app.join("nsh")])?);
        std::fs::write(app.join("笔记.txt"), b"keep")?;
        assert!(!dedicated_directory(&app, &[])?);
        assert_eq!(std::fs::read(app.join("笔记.txt"))?, b"keep");
        Ok(())
    }

    #[test]
    fn windows_desktop_ignores_drafts_other_platforms_and_unrelated_downloads() -> Result<()> {
        let release = json!({
            "draft":false, "prerelease":false, "tag_name":"v1.2.3",
            "assets":[{"name":"Sip-1.2.3-windows-x86_64.zip","size":123,"state":"uploaded",
            "browser_download_url":"https://github.com/joeseesun/sip/releases/download/v1.2.3/Sip-1.2.3-windows-x86_64.zip"}]
        });
        assert_eq!(
            windows_asset(&release)?,
            json!({"version":"1.2.3","size":123})
        );
        for (field, value) in [
            ("draft", json!(true)),
            ("prerelease", json!(true)),
            ("assets", json!([])),
            ("tag_name", json!("v1.2.3/other")),
        ] {
            let mut changed = release.clone();
            changed[field] = value;
            assert!(windows_asset(&changed).is_err());
        }
        let mut redirected = release;
        redirected["assets"][0]["browser_download_url"] = json!("https://example.org/app.zip");
        assert!(windows_asset(&redirected).is_err());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "发布前显式读取 GitHub 最新正式版"]
    async fn live_windows_release_manifest() -> Result<()> {
        let result = latest_windows().await?;
        println!("Current Windows release {result}");
        Ok(())
    }
}
