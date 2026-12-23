//! Is this the same picture, only sharper? Pure image maths, no I/O.
//!
//! Two measures on a 32×32 reduction of each image, because each is blind
//! where the other sees:
//!
//! * **correlation** of brightness compares the drawing. It ignores overall
//!   colour, so two volumes of a series that share a drawing, one red and
//!   one blue, score 0.97.
//! * **colour difference** is the mean distance per channel (0–255). It
//!   catches such a pair (87 in one real case), but says little about the drawing.
//!
//! A third measure, **detail**, is what is lost by halving the resolution.
//! It rejects files that are large but were blown up from a small original.

use std::io::Cursor;

use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits, codecs::jpeg::JpegEncoder};

/// Covers at least this big (short side) are left alone, and a replacement
/// has to reach it. It is the size the record page asks for.
pub const TARGET_PX: u32 = 1200;
/// Short side of the stored thumbnail source.
pub const SMALL_PX: u32 = 400;

const SAMPLE: u32 = 32;
const SAME_CORRELATION: f32 = 0.96;
const SAME_COLOUR: f32 = 20.0;
/// Below this it is another picture, not another scan.
const MAYBE_CORRELATION: f32 = 0.80;
const MIN_DETAIL_GAIN: f32 = 1.15;
/// Decoder limits: these bytes come from the internet.
const MAX_SIDE: u32 = 8000;
const MAX_ALLOC: u64 = 256 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
#[error("not a readable image: {0}")]
pub struct BadImage(String);

/// Decode with limits, honouring the camera/scanner orientation tag.
pub fn decode(bytes: &[u8]) -> Result<DynamicImage, BadImage> {
    let bad = |e: &dyn std::fmt::Display| BadImage(e.to_string());
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| bad(&e))?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| bad(&e))?;
    let orientation = decoder.orientation().map_err(|e| bad(&e))?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|e| bad(&e))?;
    image.apply_orientation(orientation);
    Ok(DynamicImage::ImageRgb8(image.into_rgb8()))
}

pub fn short_side(image: &DynamicImage) -> u32 {
    image.width().min(image.height())
}

/// The reduced form two images are compared in.
#[derive(Clone, Debug)]
pub struct Fingerprint(Vec<[f32; 3]>);

impl Fingerprint {
    pub fn of(image: &DynamicImage) -> Self {
        let small = image
            .resize_exact(SAMPLE, SAMPLE, FilterType::Lanczos3)
            .into_rgb8();
        Self(small.pixels().map(|p| p.0.map(f32::from)).collect())
    }

    pub fn compare(&self, other: &Self) -> Likeness {
        let grey = |f: &Self| -> Vec<f32> {
            f.0.iter().map(|p| p.iter().sum::<f32>() / 3.0).collect()
        };
        let total: f32 = self
            .0
            .iter()
            .flatten()
            .zip(other.0.iter().flatten())
            .map(|(a, b)| (a - b).abs())
            .sum();
        #[allow(clippy::cast_precision_loss)] // 32 × 32 × 3
        let channels = (self.0.len() * 3) as f32;
        Likeness {
            correlation: correlation(&grey(self), &grey(other)),
            colour_diff: total / channels,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Likeness {
    pub correlation: f32,
    pub colour_diff: f32,
}

impl Likeness {
    /// Close enough that the full-size file is worth downloading.
    pub fn is_possible(self) -> bool {
        self.correlation >= MAYBE_CORRELATION
    }

    fn is_same(self) -> bool {
        self.correlation >= SAME_CORRELATION && self.colour_diff <= SAME_COLOUR
    }
}

/// Pearson correlation; 0 when either side is a flat colour.
fn correlation(a: &[f32], b: &[f32]) -> f32 {
    #[allow(clippy::cast_precision_loss)] // 1024 samples
    let n = a.len() as f32;
    let (mean_a, mean_b) = (a.iter().sum::<f32>() / n, b.iter().sum::<f32>() / n);
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        let (dx, dy) = (x - mean_a, y - mean_b);
        ab += dx * dy;
        aa += dx * dx;
        bb += dy * dy;
    }
    let scale = (aa * bb).sqrt();
    if scale < f32::EPSILON { 0.0 } else { ab / scale }
}

/// Mean brightness change when a [`TARGET_PX`] version is halved and
/// enlarged again: how much fine structure there is to lose.
pub fn detail(image: &DynamicImage) -> f32 {
    let full = image
        .resize_exact(TARGET_PX, TARGET_PX, FilterType::Triangle)
        .into_luma8();
    let grey = DynamicImage::ImageLuma8(full.clone());
    let blurred = grey
        .resize_exact(TARGET_PX / 2, TARGET_PX / 2, FilterType::Triangle)
        .resize_exact(TARGET_PX, TARGET_PX, FilterType::Triangle)
        .into_luma8();
    let total: u64 = full
        .as_raw()
        .iter()
        .zip(blurred.as_raw())
        .map(|(a, b)| u64::from(a.abs_diff(*b)))
        .sum();
    #[allow(clippy::cast_precision_loss)] // a ratio; precision is irrelevant
    let mean = total as f32 / full.as_raw().len() as f32;
    mean
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Same picture and sharper: use it.
    Same,
    /// Probably the same picture, but a person should look.
    Unsure,
    /// Another picture, too small, or no sharper.
    No,
}

pub fn judge(candidate: &DynamicImage, likeness: Likeness, gain: f32) -> Verdict {
    if short_side(candidate) < TARGET_PX || !likeness.is_possible() || gain < MIN_DETAIL_GAIN {
        Verdict::No
    } else if likeness.is_same() {
        Verdict::Same
    } else {
        Verdict::Unsure
    }
}

/// JPEG whose short side is at most `short` px. Never enlarges.
pub fn to_jpeg(image: &DynamicImage, short: u32, quality: u8) -> Result<Vec<u8>, BadImage> {
    let side = short_side(image).max(1);
    let scaled;
    let source = if side > short {
        let fit = |v: u32| u32::try_from(u64::from(v) * u64::from(short) / u64::from(side)).unwrap_or(v);
        scaled = image.resize_exact(
            fit(image.width()).max(1),
            fit(image.height()).max(1),
            FilterType::Lanczos3,
        );
        &scaled
    } else {
        image
    };
    let mut out = Vec::new();
    source
        .write_with_encoder(JpegEncoder::new_with_quality(&mut out, quality))
        .map_err(|e| BadImage(e.to_string()))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    /// A drawing with coarse shapes and, optionally, fine stripes.
    fn picture(side: u32, tint: [u8; 3], fine: bool) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(side, side, |x, y| {
            let (u, v) = (x * 100 / side, y * 100 / side);
            let shape = (u.abs_diff(30).pow(2) + v.abs_diff(60).pow(2) < 500) || (u > 70 && v < 40);
            let stripe = fine && (x / 2 + y / 2) % 2 == 0;
            let level = if shape { 220 } else { 60 } - if stripe { 40 } else { 0 };
            Rgb(tint.map(|t| u8::try_from(u32::from(t) * level / 255).unwrap()))
        }))
    }

    fn like(a: &DynamicImage, b: &DynamicImage) -> Likeness {
        Fingerprint::of(a).compare(&Fingerprint::of(b))
    }

    #[test]
    fn a_sharper_copy_is_accepted() {
        let current = picture(300, [255, 200, 120], false);
        let better = picture(1200, [255, 200, 120], true);
        let gain = detail(&better) / detail(&current);
        assert_eq!(judge(&better, like(&current, &better), gain), Verdict::Same);
    }

    #[test]
    fn the_same_drawing_in_another_colour_is_not_accepted() {
        let blue = picture(300, [40, 80, 255], false);
        let red = picture(1200, [255, 200, 20], true);
        let l = like(&blue, &red);
        assert!(l.correlation > 0.95, "{l:?}");
        assert_eq!(judge(&red, l, 5.0), Verdict::Unsure);
    }

    #[test]
    fn an_enlarged_small_file_is_no_gain() {
        let current = picture(600, [255; 3], true);
        let blown_up = current.resize_exact(1300, 1300, FilterType::Triangle);
        let gain = detail(&blown_up) / detail(&current);
        assert_eq!(judge(&blown_up, like(&current, &blown_up), gain), Verdict::No);
    }

    #[test]
    fn another_picture_or_a_small_one_is_rejected() {
        let current = picture(300, [255; 3], false);
        let mut flipped = picture(1200, [255; 3], true);
        flipped = flipped.rotate180();
        assert_eq!(judge(&flipped, like(&current, &flipped), 5.0), Verdict::No);
        let small = picture(1000, [255; 3], true);
        assert_eq!(judge(&small, like(&current, &small), 5.0), Verdict::No);
    }

    #[test]
    fn jpeg_shrinks_to_the_short_side_and_never_enlarges() {
        let wide = DynamicImage::ImageRgb8(RgbImage::new(900, 600));
        let out = decode(&to_jpeg(&wide, 300, 85).unwrap()).unwrap();
        assert_eq!((out.width(), out.height()), (450, 300));
        let same = decode(&to_jpeg(&wide, 2000, 85).unwrap()).unwrap();
        assert_eq!((same.width(), same.height()), (900, 600));
    }

    #[test]
    fn junk_is_an_error_not_a_panic() {
        assert!(decode(b"<svg/>").is_err());
        assert!(decode(&[]).is_err());
    }
}
