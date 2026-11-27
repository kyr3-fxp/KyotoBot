const PACK_NAME = 'Kyoto';
const PACK_PUBLISHER = 'Kyoto';
const PACK_ID = 'kyoto-bot';

function riffChunk(name, data) {
  const header = Buffer.alloc(8);
  header.write(name, 0, 4, 'ascii');
  header.writeUInt32LE(data.length, 4);
  return data.length % 2 ? Buffer.concat([header, data, Buffer.alloc(1)]) : Buffer.concat([header, data]);
}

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

/** Embed WhatsApp sticker pack name and publisher in a WebP EXIF chunk. */
export function addKyotoStickerMetadata(webp) {
  if (!Buffer.isBuffer(webp) || webp.length < 12 || webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('El sticker generado no es un WebP válido.');
  }

  const chunks = [];
  let hasExtendedHeader = false;
  for (let offset = 12; offset + 8 <= webp.length;) {
    const name = webp.toString('ascii', offset, offset + 4);
    const size = webp.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > webp.length) throw new Error('El WebP del sticker está incompleto.');
    const data = Buffer.from(webp.subarray(start, end));
    if (name === 'VP8X') {
      if (data.length < 10) throw new Error('El encabezado extendido del WebP está incompleto.');
      data[0] |= 0x08; // EXIF metadata flag
      hasExtendedHeader = true;
      chunks.push(riffChunk(name, data));
    } else if (name !== 'EXIF') {
      chunks.push(riffChunk(name, data));
    }
    offset = end + (size % 2);
  }

  if (!hasExtendedHeader) {
    // All stickers produced by this bot are 512×512. EXIF requires the WebP
    // extended container, so add its 10-byte canvas header before image data.
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08;
    vp8x.writeUIntLE(511, 4, 3);
    vp8x.writeUIntLE(511, 7, 3);
    chunks.unshift(riffChunk('VP8X', vp8x));
  }

  chunks.push(riffChunk('EXIF', makeExif()));
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}
