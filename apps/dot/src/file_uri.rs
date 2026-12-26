/// Decode an absolute local file URI suitable for single-line terminal output.
pub fn local_path(uri: &str) -> Option<String> {
    let path = uri.strip_prefix("file:///")?;
    let path = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .ok()?;
    (!path.contains(char::is_control)).then(|| format!("/{path}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_local_paths_and_rejects_remote_or_unsafe_values() {
        assert_eq!(
            local_path("file:///a%20b/%E7%8C%AB").as_deref(),
            Some("/a b/猫")
        );
        for uri in [
            "file://server/share",
            "file:///x%0Ay",
            "file:///%ff",
            "https://example.org",
        ] {
            assert!(local_path(uri).is_none());
        }
    }
}
