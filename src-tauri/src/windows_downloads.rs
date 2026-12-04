use crate::config::atomic_write;
use crate::error::{actionable, message, RecoveryAction, Result};
use crate::settings::{http_client, validate_service_url, Settings};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::Duration;

#[derive(Deserialize)]
pub(crate) struct DownloadFile {
    pub url: String,
    size: u64,
    sha256: String,
}

#[derive(Deserialize)]
pub(crate) struct WindowsDownload {
    app: String,
    platform: String,
    arch: String,
    pub package: DownloadFile,
    license: Option<DownloadFile>,
}

impl DownloadFile {
    fn valid(&self, limit: u64) -> bool {
        self.size > 0 && self.size <= limit && self.sha256.len() == 64
            && self.sha256.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    }
}

impl WindowsDownload {
    fn validate(&self, app: &str, arch: &str) -> Result<()> {
        if self.app != app || self.platform != "windows" || self.arch != arch
            || !["x86_64", "aarch64"].contains(&arch)
            || !["codex", "claude-desktop"].contains(&app)
            || !self.package.valid(4 * 1024 * 1024 * 1024)
            || (app == "codex" && (arch != "x86_64" || self.license.is_none()))
            || (app == "claude-desktop" && self.license.is_some())
        {
            return Err(message("Windows 下载清单与应用或芯片不匹配"));
        }
        let url = validate_service_url(&self.package.url)?;
        let parts: Vec<_> = url.path_segments().into_iter().flatten().collect();
        let mut tag = format!("mirror-{app}-windows-{arch}-{}", self.package.sha256);
        let mut compact_tag = tag.clone();
        if let Some(license) = &self.license {
            if !license.valid(1024 * 1024) {
                return Err(message("Codex 离线许可证清单无效"));
            }
            tag.push_str(&format!("-{}", license.sha256));
            let digest = Sha256::digest(format!("{}:{}", self.package.sha256, license.sha256).as_bytes());
            compact_tag = format!("mirror-{app}-windows-{arch}-{digest:x}");
        }
        let legacy = app == "codex" && parts.last() == Some(&"ChatGPT-x64.msix");
        let name = if app == "codex" { if legacy { "ChatGPT-x64.msix" } else { "Codex-x86_64.msix" }.into() } else { format!("Claude-{arch}.msix") };
        if url.host_str() != Some("gitcode.com") || url.port().is_some()
            || parts.len() != 6 || parts[..2].iter().any(|s| s.is_empty() || *s == "." || *s == "..")
            || (parts[2..] != ["releases", "download", &tag, &name]
                && parts[2..] != ["releases", "download", &compact_tag, &name])
        {
            return Err(message("GitCode Windows 安装包地址无效"));
        }
        if let Some(license) = &self.license {
            let base = self.package.url.rsplit_once('/').unwrap().0;
            let license_name = if legacy { "ChatGPT-License.xml" } else { "Codex-License.xml" };
            if license.url != format!("{base}/{license_name}") {
                return Err(message("Codex 安装包与离线许可证未配对"));
            }
        }
        Ok(())
    }

    pub async fn save_license(&self, path: &Path) -> Result<()> {
        let Some(license) = &self.license else { return Ok(()); };
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 || !allowed_redirect(attempt.url()) {
                    attempt.error("invalid GitCode redirect")
                } else {
                    attempt.follow()
                }
            }))
            .timeout(Duration::from_secs(45)).build().map_err(|_| message("无法初始化下载"))?;
        let mut response = client.get(&license.url).send().await
            .map_err(|_| actionable("无法下载 Codex 离线许可证，请检查网络后重试", RecoveryAction::Retry))?;
        if !response.status().is_success() || response.content_length().is_some_and(|n| n > license.size) {
            return Err(message("无法下载 Codex 离线许可证"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| message("无法读取 Codex 离线许可证"))? {
            if bytes.len() as u64 + chunk.len() as u64 > license.size {
                return Err(message("Codex 离线许可证大小异常"));
            }
            bytes.extend_from_slice(&chunk);
        }
        save_verified_license(license, &bytes, path)
    }
}

fn allowed_redirect(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.port().is_none()
        && matches!(url.host_str(), Some("gitcode.com" | "file-cdn.gitcode.com"))
        && url.username().is_empty() && url.password().is_none() && url.fragment().is_none()
}

fn verify_license(file: &DownloadFile, bytes: &[u8]) -> Result<()> {
    if bytes.len() as u64 != file.size || format!("{:x}", Sha256::digest(bytes)) != file.sha256 {
        return Err(message("Codex 离线许可证完整性检查未通过，请重试"));
    }
    Ok(())
}

fn save_verified_license(file: &DownloadFile, bytes: &[u8], path: &Path) -> Result<()> {
    verify_license(file, bytes)?;
    atomic_write(path, bytes)
}

pub(crate) async fn manifest(settings: &Settings, app: &str, arch: &str) -> Result<WindowsDownload> {
    let base = settings.service_url.as_deref().ok_or_else(|| message("安装包服务尚未配置"))?;
    validate_service_url(base)?;
    let mut response = http_client()?.get(format!(
        "{}/v1/installer-downloads/{app}/windows/{arch}", base.trim_end_matches('/')))
        .send().await.map_err(|_| actionable("无法连接安装包服务，请检查网络后重试", RecoveryAction::Retry))?;
    if !response.status().is_success() {
        return Err(actionable("GitCode 安装包尚未发布或暂不可用，请稍后重试", RecoveryAction::Retry));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| message("无法读取 Windows 下载清单"))? {
        if data.len() + chunk.len() > 16 * 1024 { return Err(message("Windows 下载清单大小异常")); }
        data.extend_from_slice(&chunk);
    }
    let value: WindowsDownload = serde_json::from_slice(&data)?;
    value.validate(app, arch)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(app: &str, arch: &str) -> WindowsDownload {
        let hash = "a".repeat(64);
        let tag = format!("mirror-{app}-windows-{arch}-{hash}{}", if app == "codex" { format!("-{hash}") } else { String::new() });
        let base = format!("https://gitcode.com/example/releases/releases/download/{tag}");
        let name = if app == "codex" { "ChatGPT-x64.msix".into() } else { format!("Claude-{arch}.msix") };
        serde_json::from_value(json!({
            "app": app, "platform":"windows", "arch": arch,
            "package": {"url":format!("{base}/{name}"), "sha256":hash, "size":100},
            "license": if app == "codex" { json!({"url":format!("{base}/ChatGPT-License.xml"),"sha256":hash,"size":25}) } else { json!(null) }
        })).unwrap()
    }

    #[test]
    fn accepts_compact_tag_bound_to_both_hashes() {
        let mut value = entry("codex", "x86_64");
        let old = format!("{}-{}", "a".repeat(64), "a".repeat(64));
        let digest = "3bef8b777d4b0dc782fbba98c00b622da35e098642e8e103b94e395679b5499a";
        value.package.url = value.package.url.replace(&old, digest);
        value.license.as_mut().unwrap().url = value.license.as_ref().unwrap().url.replace(&old, digest);
        value.package.url = value.package.url.replace("ChatGPT-x64.msix", "Codex-x86_64.msix");
        value.license.as_mut().unwrap().url = value.license.as_ref().unwrap().url.replace("ChatGPT-License.xml", "Codex-License.xml");
        assert!(value.validate("codex", "x86_64").is_ok());
        value.license.as_mut().unwrap().sha256 = "b".repeat(64);
        assert!(value.validate("codex", "x86_64").is_err());
        value.license.as_mut().unwrap().sha256 = "a".repeat(64);
        value.package.sha256 = "b".repeat(64);
        assert!(value.validate("codex", "x86_64").is_err());
    }

    #[test]
    fn validates_architecture_and_pairs_codex_license_in_one_release() {
        for (app, arch) in [("codex", "x86_64"), ("claude-desktop", "x86_64"), ("claude-desktop", "aarch64")] {
            let value = entry(app, arch);
            assert!(value.validate(app, arch).is_ok());
            assert!(value.validate(app, "x86").is_err());
        }
        let mut value = entry("codex", "x86_64");
        value.license = None;
        assert!(value.validate("codex", "x86_64").is_err());
        let mut value = entry("codex", "x86_64");
        value.license.as_mut().unwrap().url = "https://evil.test/license.xml".into();
        assert!(value.validate("codex", "x86_64").is_err());
        let mut value = entry("claude-desktop", "aarch64");
        value.package.url = value.package.url.replace("aarch64.msix", "x86_64.msix");
        assert!(value.validate("claude-desktop", "aarch64").is_err());
    }

    #[test]
    fn license_bytes_must_match_feed_before_existing_file_is_replaced() {
        let bytes = b"<License>offline</License>";
        let file = DownloadFile { url: String::new(), size: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(bytes)) };
        assert!(verify_license(&file, bytes).is_ok());
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ChatGPT-License.xml");
        std::fs::write(&path, b"old-license").unwrap();
        assert!(save_verified_license(&file, b"<License>changed</License>", &path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"old-license");
        save_verified_license(&file, bytes, &path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert!(!allowed_redirect(&reqwest::Url::parse("https://evil.test/license.xml").unwrap()));
        assert!(!allowed_redirect(&reqwest::Url::parse("http://gitcode.com/file").unwrap()));
        assert!(allowed_redirect(&reqwest::Url::parse("https://file-cdn.gitcode.com/file?signature=abc").unwrap()));
    }
}
