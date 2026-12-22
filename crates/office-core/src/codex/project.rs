//! Keep only the name of the last folder of a Codex working directory. Pure: the path goes no further.

const MAX_NAME: usize = 80;

/// The last folder of `cwd`, or nothing when it names no folder. A drive, a volume, a UNC
/// server and the filesystem root are not folders.
pub(super) fn project_leaf(cwd: &str) -> Option<String> {
    if cwd.chars().any(char::is_control) {
        return None;
    }
    let path = cwd.replace('\\', "/");
    let drive = matches!(path.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic());
    let mut parts = path[if drive { 2 } else { 0 }..]
        .split('/')
        .filter(|part| !part.is_empty());
    // A leading `//` starts a UNC server, or a `?` or `.` device prefix and its volume.
    if path.starts_with("//")
        && matches!(parts.next(), Some("?" | "."))
        && parts
            .next()
            .is_some_and(|volume| volume.eq_ignore_ascii_case("UNC"))
    {
        parts.next();
    }
    let leaf = parts.last()?;
    if matches!(leaf.trim(), "" | "." | "..") {
        return None;
    }
    Some(leaf.chars().take(MAX_NAME).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_folder_is_a_name() {
        for cwd in [
            r"C:\PRIV-U\trabajo\demo",
            "C:/PRIV-U/demo/",
            "/home/PRIV-U/demo",
            r"\\?\C:\PRIV-U\demo",
            r"\\PRIV-SRV\compartido\demo",
            r"\\?\UNC\PRIV-SRV\compartido\demo",
        ] {
            assert_eq!(project_leaf(cwd).as_deref(), Some("demo"), "{cwd}");
        }
        assert_eq!(
            project_leaf(r"\\PRIV-SRV\compartido").as_deref(),
            Some("compartido")
        );
    }

    #[test]
    fn roots_servers_and_unusable_values_have_no_name() {
        for cwd in [
            r"\\PRIV-SRV",
            r"\\?\UNC\PRIV-SRV",
            r"C:\",
            "C:",
            "/",
            r"\\?\C:\",
            "",
            "   ",
            ".",
            "..",
            "C:/PRIV-U/..",
            "C:/PRIV-U/de\nmo",
            "C:/PRIV-U\u{7}/demo",
        ] {
            assert_eq!(project_leaf(cwd), None, "{cwd:?}");
        }
    }

    #[test]
    fn long_names_are_cut_between_characters() {
        let name = "ñ".repeat(MAX_NAME + 5);
        assert_eq!(
            project_leaf(&format!("/home/PRIV-U/{name}")),
            Some("ñ".repeat(MAX_NAME))
        );
    }
}
