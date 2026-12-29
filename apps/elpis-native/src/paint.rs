//! Software rendering for Elpis and the board's egui meshes. All channels stay
//! in premultiplied gamma space, including texture filtering and compositing.
use eframe::egui::{
    self, Color32, ColorImage, TextureId,
    epaint::{Primitive, Vertex},
};
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub struct Painter {
    textures: HashMap<TextureId, Arc<ColorImage>>,
}

impl Painter {
    pub fn paint(
        &mut self,
        output: &mut [u32],
        width: usize,
        height: usize,
        scale: f32,
        primitives: &[egui::ClippedPrimitive],
        mut delta: egui::TexturesDelta,
    ) -> Result<(), &'static str> {
        // TexturesDelta checks that both collections are consumed, even on error.
        let sets = std::mem::take(&mut delta.set);
        let free = std::mem::take(&mut delta.free);
        if width.checked_mul(height) != Some(output.len()) || !scale.is_finite() || scale <= 0.0 {
            return Err("Invalid software surface");
        }
        for (id, updates) in sets {
            for update in updates {
                let egui::ImageData::Color(image) = update.image;
                let [w, h] = image.size;
                if w == 0 || h == 0 || w.checked_mul(h) != Some(image.pixels.len()) {
                    return Err("Invalid texture size");
                }
                if let Some([x, y]) = update.pos {
                    let target = self
                        .textures
                        .get_mut(&id)
                        .ok_or("Missing texture for patch")?;
                    let [stride, rows] = target.size;
                    if w > stride.saturating_sub(x) || h > rows.saturating_sub(y) {
                        return Err("Texture patch out of bounds");
                    }
                    let pixels = &mut Arc::make_mut(target).pixels;
                    for (row, src) in image.pixels.chunks_exact(w).enumerate() {
                        let start = (y + row) * stride + x;
                        pixels[start..start + w].copy_from_slice(src);
                    }
                } else {
                    self.textures.insert(id, image);
                }
            }
        }
        for item in primitives {
            let Primitive::Mesh(mesh) = &item.primitive else {
                return Err("Software painting requires a mesh");
            };
            let texture = self
                .textures
                .get(&mesh.texture_id)
                .ok_or("Missing mesh texture")?;
            let corner = |p: egui::Pos2| {
                [
                    ((p.x * scale).round() as usize).min(width),
                    ((p.y * scale).round() as usize).min(height),
                ]
            };
            let clip = [corner(item.clip_rect.min), corner(item.clip_rect.max)];
            if !mesh.is_valid() || !mesh.indices.len().is_multiple_of(3) {
                return Err("Invalid triangle mesh");
            }
            for indices in mesh.triangles() {
                let vertices = indices.map(|i| mesh.vertices[i as usize]);
                triangle(output, width, clip, scale, vertices, texture);
            }
        }
        for id in free {
            self.textures.remove(&id);
        }
        Ok(())
    }
}

type Rgba = [f32; 4];

fn channels(color: Color32) -> Rgba {
    color.to_array().map(f32::from)
}

fn sample(image: &ColorImage, u: f32, v: f32) -> Rgba {
    let [w, h] = image.size;
    let axis = |uv: f32, size: usize| {
        let x = (uv * size as f32 - 0.5).clamp(0.0, (size - 1) as f32);
        let i = (x as usize).min(size - 1);
        (i, (i + 1).min(size - 1), x.fract())
    };
    let (x, right, tx) = axis(u, w);
    let (y, bottom, ty) = axis(v, h);
    let mix =
        |a: Rgba, b: Rgba, t: f32| -> Rgba { std::array::from_fn(|i| a[i] + t * (b[i] - a[i])) };
    let row = |j| mix(channels(image[(x, j)]), channels(image[(right, j)]), tx);
    mix(row(y), row(bottom), ty)
}

fn over(src: Rgba, dst: u32) -> u32 {
    let keep = 1.0 - src[3] / 255.0;
    let channel =
        |i: usize, shift: u32| (src[i] + keep * ((dst >> shift) & 255) as f32 + 0.5) as u8;
    u32::from_be_bytes([0, channel(0, 16), channel(1, 8), channel(2, 0)])
}

fn triangle(
    output: &mut [u32],
    width: usize,
    [[left, top], [right, bottom]]: [[usize; 2]; 2],
    scale: f32,
    vertices: [Vertex; 3],
    texture: &ColorImage,
) {
    // Snap once to 1/256 pixel. Shared edges then have identical integer
    // intersections regardless of winding. Limit products to fit in i64.
    let fixed = |x: f32| ((x * scale * 256.0).round() as i64).clamp(-(1 << 28), 1 << 28);
    let [a, b, c] = vertices.map(|v| [fixed(v.pos.x), fixed(v.pos.y)]);
    let cross = |p: [i64; 2], q: [i64; 2], r: [i64; 2]| {
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    };
    let area = cross(a, b, c);
    if area == 0 || right <= left {
        return;
    }
    let inv = 1.0 / area as f32;
    let colors = vertices.map(|v| channels(v.color));
    let plain = vertices.iter().all(|v| v.uv == egui::epaint::WHITE_UV)
        && texture.pixels[0] == Color32::WHITE;
    let solid = plain && colors[0] == colors[1] && colors[0] == colors[2];
    let first = |y: i64| ((y + 127).div_euclid(256)).max(0) as usize;
    for y in top.max(first(a[1].min(b[1]).min(c[1])))..bottom.min(first(a[1].max(b[1]).max(c[1]))) {
        let cy = y as i64 * 256 + 128;
        let (mut start, mut end) = (right, left);
        for (mut p, mut q) in [(a, b), (b, c), (c, a)] {
            if p[1] > q[1] {
                std::mem::swap(&mut p, &mut q);
            }
            if p[1] <= cy && cy < q[1] {
                // First pixel center at or beyond this edge. Both axes use
                // half-open spans so exactly one triangle owns an edge pixel.
                let dy = q[1] - p[1];
                let num = (p[0] - 128) * dy + (cy - p[1]) * (q[0] - p[0]);
                let x = ((-(-num).div_euclid(256 * dy)).max(0) as usize).clamp(left, right);
                start = start.min(x);
                end = end.max(x);
            }
        }
        if start >= end {
            continue;
        }
        let span = &mut output[y * width + start..y * width + end];
        if solid {
            if colors[0][3] == 255.0 {
                span.fill(over(colors[0], 0));
            } else {
                for pixel in span {
                    *pixel = over(colors[0], *pixel);
                }
            }
            continue;
        }
        for (i, pixel) in span.iter_mut().enumerate() {
            let p = [(start + i) as i64 * 256 + 128, cy];
            let s = cross(b, c, p) as f32 * inv;
            let t = cross(c, a, p) as f32 * inv;
            let interpolate = |x: f32, y: f32, z: f32| z + s * (x - z) + t * (y - z);
            let mut src: Rgba =
                std::array::from_fn(|k| interpolate(colors[0][k], colors[1][k], colors[2][k]));
            if !plain {
                let [u, v, w] = vertices.map(|v| v.uv);
                let texel = sample(
                    texture,
                    interpolate(u.x, v.x, w.x),
                    interpolate(u.y, v.y, w.y),
                );
                for k in 0..4 {
                    src[k] *= texel[k] / 255.0;
                }
            }
            *pixel = over(src, *pixel);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{ClippedPrimitive, Mesh, Rect, TextureOptions, epaint::ImageDelta, pos2};

    #[test]
    fn scaled_translucent_quad_has_no_seam_and_respects_clip() {
        let mut mesh = Mesh::default();
        mesh.add_colored_rect(
            Rect::from_min_max(pos2(0.0, 0.0), pos2(2.0, 2.0)),
            Color32::from_rgba_premultiplied(128, 0, 0, 128),
        );
        let item = ClippedPrimitive {
            clip_rect: Rect::from_min_max(pos2(0.5, 0.0), pos2(2.0, 2.0)),
            primitive: Primitive::Mesh(mesh),
        };
        let mut delta = egui::TexturesDelta::default();
        delta.push(
            TextureId::default(),
            ImageDelta::full(
                ColorImage::filled([1, 1], Color32::WHITE),
                TextureOptions::LINEAR,
            ),
        );
        let mut pixels = [0x0000ff; 16];
        Painter::default()
            .paint(&mut pixels, 4, 4, 2.0, &[item], delta)
            .unwrap();
        for row in pixels.as_chunks::<4>().0 {
            assert_eq!(row, &[0x0000ff, 0x80007f, 0x80007f, 0x80007f]);
        }
    }

    #[test]
    fn filters_patched_atlas_before_freeing_it() {
        let id = TextureId::Managed(1);
        let mut mesh = Mesh::with_texture(id);
        let rect = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
        mesh.add_rect_with_uv(rect, rect, Color32::GREEN);
        let items = [ClippedPrimitive {
            clip_rect: rect,
            primitive: Primitive::Mesh(mesh),
        }];
        let mut delta = egui::TexturesDelta::default();
        delta.push(
            id,
            ImageDelta::full(
                ColorImage::filled([2, 1], Color32::TRANSPARENT),
                TextureOptions::LINEAR,
            ),
        );
        delta.push(
            id,
            ImageDelta::partial(
                [1, 0],
                ColorImage::filled([1, 1], Color32::WHITE),
                TextureOptions::LINEAR,
            ),
        );
        delta.free(id);
        let mut painter = Painter::default();
        let mut pixel = [0];
        painter.paint(&mut pixel, 1, 1, 1.0, &items, delta).unwrap();
        assert_eq!(pixel, [0x008000]);
        assert!(
            painter
                .paint(&mut pixel, 1, 1, 1.0, &items, Default::default())
                .is_err()
        );
    }
}
