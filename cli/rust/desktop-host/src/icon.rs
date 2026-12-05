//! PNG icons to the RGBA pixels the toolkit takes. The decoding is plain Rust; only
//! handing the pixels to a window or tray icon needs the native toolkit. Also the
//! Telo icon every application falls back to, and the tint a monochrome icon takes.
//!
//! No Node twin: this crate has none (see `lib.rs`).

use std::io::Cursor;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rgba {
    pub width: u32,
    pub height: u32,
    /// `width * height * 4` bytes, 8 bits per channel, straight alpha.
    pub pixels: Vec<u8>,
}

/// The Telo logo, carried in the binary: the icon of an application that declares none.
const TELO_ICON: &[u8] = include_bytes!("../assets/telo-icon.png");

pub fn telo_icon_png() -> &'static [u8] {
    TELO_ICON
}

pub fn telo_icon() -> Rgba {
    decode_png(TELO_ICON).expect("the embedded Telo icon is a valid PNG")
}

/// Light (white-ish) or dark tint a monochrome icon takes where the platform has no template images.
pub const LIGHT_TINT: [u8; 3] = [240, 240, 240];
pub const DARK_TINT: [u8; 3] = [32, 32, 32];

/// Paints every pixel with `tint`, keeping its alpha: the shape of a monochrome icon is its alpha.
pub fn tint(image: &mut Rgba, tint: [u8; 3]) {
    for pixel in image.pixels.chunks_exact_mut(4) {
        pixel[..3].copy_from_slice(&tint);
    }
}

/// Largest window icon edge handed to the toolkit: X11 refuses a `_NET_WM_ICON` past its request
/// size, so a larger icon would leave the taskbar blank.
pub const WINDOW_ICON_MAX: u32 = 256;
/// Largest tray icon edge: the tray draws a few dozen pixels, and a large image is only cost.
pub const TRAY_ICON_MAX: u32 = 64;

/// The image shrunk, by averaging the source pixels each new one covers, so neither edge exceeds
/// `max`; one already within `max` is returned as it is. Colour is weighted by alpha, so a
/// transparent pixel's colour never bleeds into its neighbours.
pub fn fit(image: Rgba, max: u32) -> Rgba {
    if image.width <= max && image.height <= max {
        return image;
    }
    let scale = f64::from(max) / f64::from(image.width.max(image.height));
    let width = ((f64::from(image.width) * scale).round() as u32).max(1);
    let height = ((f64::from(image.height) * scale).round() as u32).max(1);
    let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height {
        let (y0, y1) = span(y, height, image.height);
        for x in 0..width {
            let (x0, x1) = span(x, width, image.width);
            let (mut r, mut g, mut b, mut a) = (0u64, 0u64, 0u64, 0u64);
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let at = (sy as usize * image.width as usize + sx as usize) * 4;
                    let alpha = u64::from(image.pixels[at + 3]);
                    r += u64::from(image.pixels[at]) * alpha;
                    g += u64::from(image.pixels[at + 1]) * alpha;
                    b += u64::from(image.pixels[at + 2]) * alpha;
                    a += alpha;
                }
            }
            let count = u64::from((y1 - y0) * (x1 - x0));
            if a == 0 {
                pixels.extend_from_slice(&[0, 0, 0, 0]);
            } else {
                pixels.extend_from_slice(&[(r / a) as u8, (g / a) as u8, (b / a) as u8, (a / count) as u8]);
            }
        }
    }
    Rgba { width, height, pixels }
}

/// The source range `[start, end)` one of `to` output cells covers out of `from` cells; never empty.
fn span(index: u32, to: u32, from: u32) -> (u32, u32) {
    let start = (u64::from(index) * u64::from(from) / u64::from(to)) as u32;
    let end = ((u64::from(index) + 1) * u64::from(from) / u64::from(to)) as u32;
    (start, end.max(start + 1).min(from))
}

pub fn read_png(path: &Path) -> Result<Rgba, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    decode_png(&bytes).map_err(|e| format!("{} is not a usable PNG: {e}", path.display()))
}

pub fn decode_png(bytes: &[u8]) -> Result<Rgba, String> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    // Palette and low bit depths expanded, 16-bit samples reduced to 8.
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let size = reader.output_buffer_size().ok_or("the image is too large to decode")?;
    let mut buffer = vec![0u8; size];
    let frame = reader.next_frame(&mut buffer).map_err(|e| e.to_string())?;
    let data = &buffer[..frame.buffer_size()];
    let (width, height) = (frame.width, frame.height);
    let pixels = match frame.color_type {
        png::ColorType::Rgba => data.to_vec(),
        png::ColorType::Rgb => data.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::Grayscale => data.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => data.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Indexed => return Err("an indexed image was not expanded".into()),
    };
    Ok(Rgba { width, height, pixels })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode(color: png::ColorType, depth: png::BitDepth, width: u32, height: u32, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(color);
        encoder.set_depth(depth);
        encoder.write_header().unwrap().write_image_data(data).unwrap();
        out
    }

    #[test]
    fn reads_rgba_unchanged() {
        let data = [1, 2, 3, 4, 5, 6, 7, 8];
        let png = encode(png::ColorType::Rgba, png::BitDepth::Eight, 2, 1, &data);
        assert_eq!(decode_png(&png).unwrap(), Rgba { width: 2, height: 1, pixels: data.to_vec() });
    }

    #[test]
    fn widens_rgb_gray_and_gray_alpha_to_rgba() {
        let rgb = encode(png::ColorType::Rgb, png::BitDepth::Eight, 1, 1, &[9, 8, 7]);
        assert_eq!(decode_png(&rgb).unwrap().pixels, [9, 8, 7, 255]);
        let gray = encode(png::ColorType::Grayscale, png::BitDepth::Eight, 1, 1, &[40]);
        assert_eq!(decode_png(&gray).unwrap().pixels, [40, 40, 40, 255]);
        let gray_alpha = encode(png::ColorType::GrayscaleAlpha, png::BitDepth::Eight, 1, 1, &[40, 128]);
        assert_eq!(decode_png(&gray_alpha).unwrap().pixels, [40, 40, 40, 128]);
    }

    #[test]
    fn reduces_sixteen_bit_samples_to_eight() {
        let png = encode(png::ColorType::Rgb, png::BitDepth::Sixteen, 1, 1, &[0xAB, 0xCD, 0x12, 0x34, 0xFF, 0x00]);
        assert_eq!(decode_png(&png).unwrap().pixels, [0xAB, 0x12, 0xFF, 255]);
    }

    #[test]
    fn the_embedded_telo_icon_decodes() {
        let icon = telo_icon();
        assert_eq!(icon.pixels.len() as u32, icon.width * icon.height * 4);
        assert!(icon.width > 0);
    }

    #[test]
    fn tint_replaces_colour_and_keeps_alpha() {
        let mut image = Rgba { width: 2, height: 1, pixels: vec![0, 0, 0, 255, 10, 20, 30, 64] };
        tint(&mut image, LIGHT_TINT);
        assert_eq!(image.pixels, [240, 240, 240, 255, 240, 240, 240, 64]);
    }

    #[test]
    fn fit_shrinks_by_averaging_and_keeps_the_aspect() {
        let mut pixels = Vec::new();
        for _ in 0..2 {
            pixels.extend_from_slice(&[0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
        }
        let image = Rgba { width: 8, height: 1, pixels: pixels[..32].to_vec() };
        let fitted = fit(image, 4);
        assert_eq!((fitted.width, fitted.height), (4, 1));
        assert_eq!(fitted.pixels, [50, 50, 50, 255, 0, 0, 0, 0, 50, 50, 50, 255, 0, 0, 0, 0]);
    }

    #[test]
    fn fit_leaves_an_image_within_the_limit_alone() {
        let image = Rgba { width: 2, height: 1, pixels: vec![1, 2, 3, 4, 5, 6, 7, 8] };
        assert_eq!(fit(image.clone(), 2), image);
    }

    #[test]
    fn a_file_that_is_not_a_png_is_refused_with_its_path() {
        assert!(decode_png(b"GIF89a").is_err());
        let error = read_png(Path::new("/definitely/not/here.png")).unwrap_err();
        assert!(error.contains("/definitely/not/here.png"));
    }
}
