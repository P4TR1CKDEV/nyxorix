use crate::db::Track;
use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::tag::Tag;
use std::path::Path;

pub fn sniff_mime(data: &[u8]) -> Option<MimeType> {
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) { Some(MimeType::Jpeg) }
    else if data.starts_with(&[0x89, 0x50, 0x4E, 0x47]) { Some(MimeType::Png) }
    else { None }
}

pub fn ext_for_mime(m: &MimeType) -> &'static str {
    match m { MimeType::Png => "png", _ => "jpg" }
}

/// Best-effort: write title/artist/album and cover art into the audio file.
pub fn write_tags(path: &Path, t: &Track, cover: Option<&[u8]>) -> anyhow::Result<()> {
    let mut tf = lofty::read_from_path(path)?;
    let tag_type = tf.primary_tag_type();
    if tf.primary_tag().is_none() {
        tf.insert_tag(Tag::new(tag_type));
    }
    let tag = tf.primary_tag_mut().ok_or_else(|| anyhow::anyhow!("no tag"))?;
    tag.set_title(t.title.clone());
    tag.set_artist(t.artist.clone());
    if !t.album.is_empty() { tag.set_album(t.album.clone()); }
    if let Some(data) = cover {
        if let Some(mime) = sniff_mime(data) {
            tag.remove_picture_type(PictureType::CoverFront);
            tag.push_picture(Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, data.to_vec()));
        }
    }
    tag.save_to_path(path, WriteOptions::default())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sniffs() {
        assert!(matches!(sniff_mime(&[0xFF, 0xD8, 0xFF, 0]), Some(MimeType::Jpeg)));
        assert!(matches!(sniff_mime(&[0x89, 0x50, 0x4E, 0x47]), Some(MimeType::Png)));
        assert!(sniff_mime(b"RIFFxxxxWEBP").is_none());
    }
}
