import WebP from 'node-webpmux';

const PACK_NAME = 'Kyoto';
const PACK_PUBLISHER = 'Kyoto';
const PACK_ID = 'kyoto-bot';

function makeExif() {
  const json = Buffer.from(JSON.stringify({
    'sticker-pack-id': PACK_ID,
    'sticker-pack-name': PACK_NAME,
    'sticker-pack-publisher': PACK_PUBLISHER,
    emojis: []
  }), 'utf8');
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  header.writeUInt32LE(json.length, 14);
  return Buffer.concat([header, json]);
}

/** Embed Kyoto's pack and publisher metadata using a WebP-aware muxer. */
export async function addKyotoStickerMetadata(webp) {
  const image = new WebP.Image();
  await image.load(webp);
  image.exif = makeExif();
  return image.save(null);
}
