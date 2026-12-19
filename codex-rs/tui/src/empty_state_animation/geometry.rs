//! Sample the same Elpis silhouette for the welcome replay and the recap.

use std::ops::Range;
use std::sync::LazyLock;

use super::HEIGHT;
use super::MARK;
use super::WIDTH;
use super::renderer::DOT_BITS;

pub(super) const GRID: usize = 160;
pub(super) const EXTENT: f64 = 1.08;
pub(super) const STEP: f64 = EXTENT * 2.0 / (GRID - 1) as f64;
pub(super) static FIELD: LazyLock<Vec<f32>> = LazyLock::new(field);

// The square desktop SVG is centered in a 120 × 84 Braille dot grid.
// Frame zero is the intact silhouette, with four bytes per terminal cell.
const SIDE: usize = HEIGHT as usize * 4;
const LEFT: usize = (WIDTH as usize * 2 - SIDE) / 2;

fn ink(x: usize, y: usize) -> bool {
    let x = LEFT + x;
    let cell = y / 4 * WIDTH as usize + x / 2;
    MARK[cell * 4] & DOT_BITS[(y % 4) * 2 + x % 2] != 0
}

/// Distribute the area of each lit dot across the pixels it overlaps. Both
/// ranges are in output pixels and can begin between pixels on small terminals.
pub(crate) fn blossom_coverage(x: Range<f64>, y: Range<f64>) -> Vec<f32> {
    let width = (x.end.ceil() - x.start.floor()) as usize;
    let height = (y.end.ceil() - y.start.floor()) as usize;
    let mut mask = vec![0.; width * height];
    let dx = (x.end - x.start) / SIDE as f64;
    let dy = (y.end - y.start) / SIDE as f64;
    for row in 0..SIDE {
        let top = y.start.fract() + row as f64 * dy;
        let bottom = top + dy;
        for col in 0..SIDE {
            if !ink(col, row) {
                continue;
            }
            let left = x.start.fract() + col as f64 * dx;
            let right = left + dx;
            for j in top.floor() as usize..height.min(bottom.ceil() as usize) {
                let h = bottom.min(j as f64 + 1.) - top.max(j as f64);
                for i in left.floor() as usize..width.min(right.ceil() as usize) {
                    let w = right.min(i as f64 + 1.) - left.max(i as f64);
                    mask[j * width + i] += (w * h) as f32;
                }
            }
        }
    }
    mask
}

fn field() -> Vec<f32> {
    let mut inside = vec![false; GRID * GRID];
    for row in 0..GRID {
        for column in 0..GRID {
            inside[row * GRID + column] = ink(column * SIDE / GRID, row * SIDE / GRID);
        }
    }
    let mut distance = vec![GRID as f32; GRID * GRID];
    for row in 1..GRID - 1 {
        for column in 1..GRID - 1 {
            let i = row * GRID + column;
            if [i - 1, i + 1, i - GRID, i + GRID]
                .into_iter()
                .any(|j| inside[i] != inside[j])
            {
                distance[i] = 0.5;
            }
        }
    }
    for reverse in [false, true] {
        for row in 1..GRID - 1 {
            for column in 1..GRID - 1 {
                let i = if reverse {
                    (GRID - 1 - row) * GRID + GRID - 1 - column
                } else {
                    row * GRID + column
                };
                let neighbors = if reverse {
                    [i + 1, i + GRID, i + GRID - 1, i + GRID + 1]
                } else {
                    [i - 1, i - GRID, i - GRID - 1, i - GRID + 1]
                };
                let value = neighbors
                    .into_iter()
                    .zip([1.0, 1.0, std::f64::consts::SQRT_2, std::f64::consts::SQRT_2])
                    .fold(f64::from(distance[i]), |d, (j, step)| {
                        d.min(f64::from(distance[j]) + step)
                    });
                distance[i] = value as f32;
            }
        }
    }
    for (i, distance) in distance.iter_mut().enumerate() {
        *distance = (f64::from(*distance) * STEP * if inside[i] { 1.0 } else { -1.0 }) as f32;
    }
    distance
}
