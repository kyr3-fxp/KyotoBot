import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import { generateWAMessageFromContent, prepareWAMessageMedia, proto } from '@whiskeysockets/baileys';
import { runMediaTask } from './mediaQueue.js';

const AUDIO_FIELD_TAG = (26 << 3) | 2;
const registeredAudio = new Map();
const hashKey = (hash) => Buffer.from(hash).toString('base64');
const patched = Symbol.for('kyoto.soundSticker.encodePatched');

// Baileys 6.7.x does not yet define StickerMessage.audioMessage (protobuf field 26).
export function installSoundStickerSupport() {
  const schema = proto.Message.StickerMessage;
  if (schema.encode[patched]) return;
  const original = schema.encode;
  const encode = function (message, writer) {
    const result = original.call(this, message, writer);
    const audio = message?.fileSha256 && registeredAudio.get(hashKey(message.fileSha256));
    if (audio) result.uint32(AUDIO_FIELD_TAG).bytes(audio);
    return result;
  };
  encode[patched] = true;
  schema.encode = encode;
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

async function makeWaveform(audio) {
  const id = randomBytes(6).toString('hex');
  const input = path.join(os.tmpdir(), `kyoto_wave_${id}.ogg`);
  fs.writeFileSync(input, audio);
  try {
    const pcm = await new Promise((resolve, reject) => {
      const chunks = [];
      const proc = ffmpeg(input).noVideo().audioChannels(1).audioFrequency(8000)
        .format('s16le').on('error', reject);
      const stream = proc.pipe();
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
    const bars = new Uint8Array(64);
    let peak = 0;
    for (let i = 0; i < 64; i++) {
      const start = Math.floor((pcm.length / 2) * i / 64);
      const end = Math.floor((pcm.length / 2) * (i + 1) / 64);
      let sum = 0;
      for (let j = start; j < end; j++) sum += Math.abs(pcm.readInt16LE(j * 2));
      bars[i] = end > start ? sum / (end - start) : 0;
      peak = Math.max(peak, bars[i]);
    }
    if (peak) for (let i = 0; i < bars.length; i++) bars[i] = Math.round(bars[i] / peak * 100);
    return bars;
  } finally { try { fs.unlinkSync(input); } catch {} }
}

export async function sendSoundSticker(sock, remoteJid, stickerBuffer, videoBuffer, seconds, quoted) {
  const audioBuffer = await runMediaTask(() => encodeOggAudio(videoBuffer, seconds));
  const upload = { upload: sock.waUploadToServer };
  const [uploadedAudio, uploadedSticker, waveform] = await Promise.all([
    prepareWAMessageMedia({ audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', seconds }, upload),
    prepareWAMessageMedia({ sticker: stickerBuffer, isAnimated: true }, upload),
    runMediaTask(() => makeWaveform(audioBuffer))
  ]);
  const audio = uploadedAudio.audioMessage;
  const audioBytes = proto.Message.AudioMessage.encode(proto.Message.AudioMessage.create({
    url: audio.url,
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: audio.fileSha256,
    fileLength: audio.fileLength,
    seconds,
    ptt: true,
    mediaKey: audio.mediaKey,
    fileEncSha256: audio.fileEncSha256,
    directPath: audio.directPath,
    mediaKeyTimestamp: audio.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
    waveform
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
