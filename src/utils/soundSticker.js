import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import { generateWAMessageFromContent, prepareWAMessageMedia, proto } from '@whiskeysockets/baileys';
import { runMediaTask } from './mediaQueue.js';

const AUDIO_FIELD_TAG = (26 << 3) | 2;
const SOUND_STICKER_FIELD_TAG = (134 << 3) | 2;
const FUTURE_PROOF_MESSAGE_FIELD_TAG = (1 << 3) | 2;
const registeredAudio = new Map();
const hashKey = (hash) => Buffer.from(hash).toString('base64');
const patched = Symbol.for('kyoto.soundSticker.encodePatched');

function encodeVarint(value) {
  const bytes = [];
  let remaining = value;
  while (remaining > 127) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function encodeDelimited(tag, payload) {
  return Buffer.concat([encodeVarint(tag), encodeVarint(payload.length), payload]);
}

// Baileys 6.7.x does not yet define StickerMessage.audioMessage (protobuf field 26).
export function installSoundStickerSupport() {
  const stickerSchema = proto.Message.StickerMessage;
  if (!stickerSchema.encode[patched]) {
    const originalStickerEncode = stickerSchema.encode;
    const stickerEncode = function (message, writer) {
      const result = originalStickerEncode.call(this, message, writer);
      const audio = message?.fileSha256 && registeredAudio.get(hashKey(message.fileSha256));
      if (audio) {
        // Current WhatsApp sound stickers include field 24 = 0 before audioMessage (field 26).
        result.uint32(24 << 3).uint32(0);
        result.uint32(AUDIO_FIELD_TAG).bytes(audio);
      }
      return result;
    };
    stickerEncode[patched] = true;
    stickerSchema.encode = stickerEncode;
  }

  const messageSchema = proto.Message;
  if (!messageSchema.encode[patched]) {
    const originalMessageEncode = messageSchema.encode;
    const messageEncode = function (message, writer) {
      const sticker = message?.stickerMessage;
      const audio = sticker?.fileSha256 && registeredAudio.get(hashKey(sticker.fileSha256));
      if (!audio) return originalMessageEncode.call(this, message, writer);

      // Sound stickers use Message.audioStickerMessage (field 134), which wraps
      // a FutureProofMessage containing the regular StickerMessage.
      const innerMessage = originalMessageEncode.call(this, message).finish();
      const futureProof = encodeDelimited(FUTURE_PROOF_MESSAGE_FIELD_TAG, innerMessage);
      const output = writer || originalMessageEncode.call(this, {});
      return output.uint32(SOUND_STICKER_FIELD_TAG).bytes(futureProof);
    };
    messageEncode[patched] = true;
    messageSchema.encode = messageEncode;
  }
}

function encodeOggAudio(buffer, seconds) {
  const id = randomBytes(6).toString('hex');
  const input = path.join(os.tmpdir(), `kyoto_sound_${id}.mp4`);
  const output = path.join(os.tmpdir(), `kyoto_sound_${id}.ogg`);
  fs.writeFileSync(input, buffer);
  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .noVideo()
      .outputOptions(['-map 0:a:0', '-t', String(seconds), '-ac 1', '-ar 48000', '-c:a libopus', '-b:a 32k', '-vn', '-map_metadata -1'])
      .format('ogg')
      .save(output)
      .on('end', () => {
        try { resolve(fs.readFileSync(output)); }
        catch (error) { reject(error); }
        finally { try { fs.unlinkSync(input); fs.unlinkSync(output); } catch {} }
      })
      .on('error', (error) => {
        try { fs.unlinkSync(input); fs.unlinkSync(output); } catch {}
        reject(error);
      });
  });
}

export async function sendSoundSticker(sock, remoteJid, stickerBuffer, videoBuffer, seconds, quoted) {
  const audioBuffer = await runMediaTask(() => encodeOggAudio(videoBuffer, seconds));
  const upload = { upload: sock.waUploadToServer };
  const [uploadedAudio, uploadedSticker] = await Promise.all([
    prepareWAMessageMedia({ audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', seconds }, upload),
    prepareWAMessageMedia({ sticker: stickerBuffer, isAnimated: true }, upload)
  ]);
  const audio = uploadedAudio.audioMessage;
  const audioBytes = proto.Message.AudioMessage.encode(proto.Message.AudioMessage.create({
    url: audio.url,
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: audio.fileSha256,
    fileLength: audio.fileLength,
    seconds,
    mediaKey: audio.mediaKey,
    fileEncSha256: audio.fileEncSha256,
    directPath: audio.directPath,
    mediaKeyTimestamp: audio.mediaKeyTimestamp || Math.floor(Date.now() / 1000)
  })).finish();
  const sticker = uploadedSticker.stickerMessage;
  sticker.isAnimated = true;
  sticker.width = 512;
  sticker.height = 512;
  const key = hashKey(sticker.fileSha256);
  registeredAudio.set(key, audioBytes);
  try {
    const outgoing = generateWAMessageFromContent(remoteJid, { stickerMessage: sticker }, { quoted });
    await sock.relayMessage(remoteJid, outgoing.message, { messageId: outgoing.key.id });
  } finally { registeredAudio.delete(key); }
}
