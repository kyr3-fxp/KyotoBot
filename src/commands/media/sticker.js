import { downloadBaileysMedia, imageToWebp, videoToWebp, getMediaDuration } from '../../utils/media.js';
import { sendSoundSticker } from '../../utils/soundSticker.js';
import { unwrapMessage } from '../../utils/antiDelete.js';

export default {
  name: 'sticker',
  aliases: ['s', 'stiker'],
  description: 'Convierte una imagen o video corto en sticker; conserva el audio del video cuando está disponible.',
  usage: '!s (respondiendo a una imagen o video de hasta 10 segundos)',
  category: 'media',
  async execute({ sock, msg, remoteJid, quotedMsg }) {
    try {
      const targetMessage = unwrapMessage(quotedMsg) || unwrapMessage(msg.message) || {};
      const imageNode = targetMessage.imageMessage;
      const videoNode = targetMessage.videoMessage;

      if (!imageNode && !videoNode) {
        await sock.sendMessage(remoteJid, {
          text: '⚠️ Debes enviar o responder a una *imagen* o *video corto* con `!s`.'
        });
        return;
      }

      await sock.sendMessage(remoteJid, {
        react: { text: '⏳', key: msg.key }
      });

      if (imageNode) {
        const buffer = await downloadBaileysMedia(imageNode, 'image');

        const stickerWebp = await imageToWebp(buffer);
        await sock.sendMessage(remoteJid, { sticker: stickerWebp }, { quoted: msg });
        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } });
      } else if (videoNode) {
        if (Number(videoNode.seconds) > 10) {
          await sock.sendMessage(remoteJid, {
            text: '⚠️ El video debe durar un máximo de 10 segundos para convertirse en sticker con sonido.'
          });
          return;
        }

        const buffer = await downloadBaileysMedia(videoNode, 'video');
        const duration = await getMediaDuration(buffer);
        if (duration > 10) {
          await sock.sendMessage(remoteJid, {
            text: '⚠️ El video debe durar un máximo de 10 segundos para convertirse en sticker con sonido.'
          });
          return;
        }

        const stickerWebp = await videoToWebp(buffer);
        const seconds = Math.max(1, Math.min(10, Math.ceil(duration || Number(videoNode.seconds) || 10)));
        try {
          await sendSoundSticker(sock, remoteJid, stickerWebp, buffer, seconds, msg);
        } catch (soundError) {
          console.warn('[Sticker sonido] No se pudo adjuntar audio; se enviará sin sonido:', soundError.message);
          await sock.sendMessage(remoteJid, { sticker: stickerWebp }, { quoted: msg });
        }
        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } });
      }
    } catch (err) {
      console.error('[Sticker Error]', err);
      await sock.sendMessage(remoteJid, {
        text: '❌ No se pudo crear el sticker. Asegúrate de que el archivo multimedia sea compatible.'
      });
    }
  }
};
