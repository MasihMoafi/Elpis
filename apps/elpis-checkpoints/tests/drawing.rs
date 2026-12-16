use std::io::Write;
use std::process::{Command, Output, Stdio};

fn roundtrip(source: &str, args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_elpis-checkpoints"))
        .arg("--drawing-roundtrip")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(source.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

const SCENE: &str = r#"{
    "type":"excalidraw", "elements":[
        {"id":"a","type":"text","x":1.00,"text":"سلام Hello ```","link":"[[Board]]",
         "boundElements":[{"type":"arrow","id":"b"}]},
        {"id":"b","type":"arrow","x":1.00,"startBinding":{"elementId":"a","focus":0}},
        {"id":"c","type":"image","x":2,"fileId":"img","future":{"n":123456789012345678901}}
    ],
    "files":{"img":{"dataURL":"data:image/png;base64,iVBORw0KGgo="}},
    "appState":{"future":true},"custom":"untouched"
}"#;

#[test]
fn plain_scene_preserves_exact_bytes_and_only_changes_the_selected_coordinate() {
    let source = format!("  {SCENE}\n");
    for args in [&[][..], &["a", "1"][..]] {
        let output = roundtrip(&source, args);
        assert!(output.status.success());
        assert_eq!(output.stdout, source.as_bytes());
    }
    let edited = roundtrip(&source, &["a", "-3.5"]);
    assert!(edited.status.success());
    assert_eq!(edited.stdout, source.replacen("1.00", "-3.5", 1).as_bytes());
}

#[test]
fn markdown_keeps_other_fences_image_references_and_line_endings() {
    let source = format!(
        "---\nexcalidraw-plugin: parsed\n---\n```json\n{SCENE}\n```\n## Embedded Files\nimg: [[photo.png]]\n## Drawing\n```json\n{SCENE}\n```\n%%\nپایان\n"
    )
    .replace('\n', "\r\n");
    let unchanged = roundtrip(&source, &[]);
    assert!(unchanged.status.success());
    assert_eq!(unchanged.stdout, source.as_bytes());
    let edited = roundtrip(&source, &["c", "42"]);
    let (before, after) = source.split_once("## Drawing").unwrap();
    let expected = format!("{before}## Drawing{}", after.replace("\"x\":2", "\"x\":42"));
    assert!(edited.status.success());
    assert_eq!(edited.stdout, expected.as_bytes());
}

#[test]
fn invalid_or_unsupported_input_never_emits_a_partial_or_substitute_scene() {
    for source in [
        "{\"elements\":[",
        "{\"elements\":[false]}",
        r#"{"elements":[{"id":"a","type":"text","x":"bad"}]}"#,
        r#"{"elements":[{"id":"a","type":"text","x":1},{"id":"a","type":"image","x":2}]}"#,
        "## Drawing\n```json\n{\"elements\":[]}\n",
        "## Drawing\n```compressed-json\nBIUwNmD2Q===\n```\n```json\n{\"elements\":[]}\n```",
        "## Drawing\n```json\n{bad}\n```\n```json\n{\"elements\":[]}\n```",
    ] {
        let output = roundtrip(source, &[]);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    }
    for args in [["missing", "1"], ["a", "NaN"]] {
        let output = roundtrip(SCENE, &args);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    }
}
