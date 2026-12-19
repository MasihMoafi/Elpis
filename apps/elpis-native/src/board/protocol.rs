//! Versioned serialized process boundary. No Rust pointers or ABI cross it.
//! Adapted from Rustidian. See RUSTIDIAN-LICENSE.
use eframe::egui;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    io::{Read, Write},
    path::PathBuf,
};

pub const VERSION: u32 = 3;
pub const MAX_TEXTURE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_PACKET: usize = 32 * 1024 * 1024;

#[derive(Serialize)]
pub struct Frame {
    pub protocol: u32,
    pub sequence: u64,
    pub key: (u64, PathBuf),
    pub text: String,
    pub vault: PathBuf,
    pub input: egui::RawInput,
    pub style: egui::Style,
    pub show_drawing: bool,
    pub disabled: bool,
}

#[derive(Deserialize)]
pub struct Mesh {
    pub clip: egui::Rect,
    pub mesh: egui::epaint::Mesh,
}

#[derive(Deserialize)]
pub struct Painted {
    pub protocol: u32,
    pub sequence: u64,
    pub text: Option<String>,
    pub fallthrough: bool,
    pub meshes: Vec<Mesh>,
    #[serde(deserialize_with = "textures::deserialize")]
    pub textures: Vec<(egui::TextureId, Vec<egui::epaint::ImageDelta>)>,
    pub free: Vec<egui::TextureId>,
    pub platform: egui::PlatformOutput,
    pub text_focus: bool,
    pub repaint_ms: u64,
    pub viewport_commands: Vec<egui::ViewportCommand>,
}

/// Pixel arrays are particularly wasteful as JSON numbers. Keep meshes and
/// commands readable, but transfer texture patches as lossless compressed RGBA.
mod textures {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use flate2::read::ZlibDecoder;
    use serde::Deserializer;

    type Updates = Vec<(egui::TextureId, Vec<egui::epaint::ImageDelta>)>;

    #[derive(Deserialize)]
    struct Packed {
        size: [usize; 2],
        source_size: egui::Vec2,
        pixels: String,
        options: egui::TextureOptions,
        pos: Option<[usize; 2]>,
    }

    fn reserve(size: [usize; 2], used: &mut usize) -> Result<usize, String> {
        let bytes = size[0]
            .checked_mul(size[1])
            .and_then(|pixels| pixels.checked_mul(4))
            .filter(|bytes| *bytes > 0 && *bytes <= MAX_TEXTURE_BYTES)
            .ok_or("Plugin texture dimensions exceed the decoded limit")?;
        *used = used
            .checked_add(bytes)
            .filter(|total| *total <= MAX_TEXTURE_BYTES)
            .ok_or("Plugin texture updates exceed the decoded limit")?;
        Ok(bytes)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Updates, D::Error> {
        let packed = Vec::<(egui::TextureId, Vec<Packed>)>::deserialize(deserializer)?;
        let updates: Result<Updates, String> = {
            let mut used = 0;
            packed
                .into_iter()
                .map(|(id, changes)| {
                    let changes = changes
                        .into_iter()
                        .map(|change| {
                            let expected = reserve(change.size, &mut used)?;
                            if !change.source_size.is_finite()
                                || change.source_size.x <= 0.0
                                || change.source_size.y <= 0.0
                            {
                                return Err("Plugin texture has an invalid source size".into());
                            }
                            let compressed =
                                STANDARD.decode(change.pixels).map_err(|e| e.to_string())?;
                            let mut rgba = Vec::with_capacity(expected);
                            ZlibDecoder::new(compressed.as_slice())
                                .take(expected as u64 + 1)
                                .read_to_end(&mut rgba)
                                .map_err(|e| e.to_string())?;
                            if rgba.len() != expected {
                                return Err("Plugin texture has an invalid decoded length".into());
                            }
                            let image =
                                egui::ColorImage::from_rgba_premultiplied(change.size, &rgba)
                                    .with_source_size(change.source_size);
                            Ok(egui::epaint::ImageDelta {
                                image: image.into(),
                                options: change.options,
                                pos: change.pos,
                            })
                        })
                        .collect::<Result<_, String>>()?;
                    Ok((id, changes))
                })
                .collect()
        };
        updates.map_err(serde::de::Error::custom)
    }
}

/// JSON cannot represent infinity; an effectively unbounded scroll speed
/// preserves the host's zero-duration scrolling without emitting null.
pub fn wire_style(style: &egui::Style) -> egui::Style {
    let mut style = style.clone();
    if !style.scroll_animation.points_per_second.is_finite() {
        style.scroll_animation.points_per_second = f32::MAX;
    }
    style
}

pub fn write<T: Serialize>(writer: &mut impl Write, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_PACKET {
        return Err("Plugin message exceeds the size limit".into());
    }
    writer
        .write_all(&(bytes.len() as u32).to_le_bytes())
        .and_then(|()| writer.write_all(&bytes))
        .and_then(|()| writer.flush())
        .map_err(|e| e.to_string())
}

pub fn read<T: DeserializeOwned>(reader: &mut impl Read) -> Result<T, String> {
    let mut length = [0; 4];
    reader.read_exact(&mut length).map_err(|e| e.to_string())?;
    let length = u32::from_le_bytes(length) as usize;
    if length > MAX_PACKET {
        return Err("Plugin message exceeds the size limit".into());
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}
