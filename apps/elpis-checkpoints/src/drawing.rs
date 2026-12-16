//! An in-memory compatibility probe. Input and output are streams, never file paths.
//! The optional ID and x coordinate exercise an edit on a disposable copy.
use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::HashSet;
use std::ffi::OsString;
use std::io::{self, Write};

#[derive(Deserialize)]
struct Scene<'a> {
    #[serde(borrow)]
    elements: Vec<Element<'a>>,
}

#[derive(Deserialize)]
struct Element<'a> {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(borrow)]
    x: &'a RawValue,
}

fn payload(source: &str) -> Result<&str, &'static str> {
    if source.trim_start().starts_with('{') {
        return Ok(source);
    }

    // Only the Drawing section owns a scene. A note may contain JSON examples.
    let mut lines = source.split_inclusive('\n');
    let mut in_drawing = false;
    let mut offset = 0;
    while let Some(line) = lines.next() {
        offset += line.len();
        let marker = line.trim();
        if marker.starts_with('#') {
            if in_drawing {
                break;
            }
            in_drawing = marker.trim_start_matches('#').trim() == "Drawing";
            continue;
        }
        if !marker.starts_with("```") {
            continue;
        }
        if in_drawing && marker == "```compressed-json" {
            return Err("Compressed drawings are unsupported");
        }
        let start = offset;
        loop {
            let body = lines.next().ok_or("Unclosed Markdown block")?;
            offset += body.len();
            if body.trim() == "```" {
                if in_drawing && marker == "```json" {
                    return Ok(&source[start..offset - body.len()]);
                }
                break;
            }
        }
    }
    Err("Missing Drawing section or JSON block")
}

pub fn roundtrip(args: Vec<OsString>) -> Result<(), Box<dyn std::error::Error>> {
    let mut source = io::read_to_string(io::stdin().lock())?;
    let scene: Scene<'_> = serde_json::from_str(payload(&source)?)?;
    let mut ids = HashSet::new();
    for element in &scene.elements {
        serde_json::from_str::<f64>(element.x.get())?;
        if element.id.trim().is_empty()
            || element.kind.trim().is_empty()
            || !ids.insert(&element.id)
        {
            return Err("Invalid drawing element type or identifier".into());
        }
    }

    match args.as_slice() {
        [] => {}
        [id, coordinate] => {
            let id = id.to_str().ok_or("Invalid element identifier")?;
            let coordinate = coordinate.to_str().ok_or("Invalid coordinate")?;
            let x: f64 = serde_json::from_str(coordinate)?;
            let raw = scene
                .elements
                .iter()
                .find(|element| element.id == id)
                .ok_or("Missing element")?
                .x
                .get();
            if serde_json::from_str::<f64>(raw)? != x {
                // RawValue borrows this exact token from source. Re-encoding the
                // whole scene could round unknown numbers or reorder plugin data.
                let start = raw.as_ptr() as usize - source.as_ptr() as usize;
                source.replace_range(start..start + raw.len(), coordinate.trim());
            }
        }
        _ => return Err("Usage: --drawing-roundtrip [ELEMENT_ID X]".into()),
    }
    io::stdout().lock().write_all(source.as_bytes())?;
    Ok(())
}
