import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { imageToWebp, videoToWebp } from '../../utils/media.js';
import { sendSoundSticker } from '../../utils/soundSticker.js';

export default {
  name: 'sticker',
  aliases: ['s', 'stiker'],
  description: 'Convierte una imagen o video corto en sticker; conserva el audio del video cuando está disponible.',
  usage: '!s (respondiendo a una imagen o video de hasta 6 segundos)',
  category: 'media',
  async execute({ sock, msg, remoteJid, quotedMsg }) {
    try {
      const targetMessage = quotedMsg || msg.message;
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
        const stream = await downloadContentFromMessage(imageNode, 'image');
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
          buffer = Buffer.concat([buffer, chunk]);
        }

        const stickerWebp = await imageToWebp(buffer);
        await sock.sendMessage(remoteJid, { sticker: stickerWebp }, { quoted: msg });
        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } });
      } else if (videoNode) {
        if (videoNode.seconds > 6) {
          await sock.sendMessage(remoteJid, {
            text: '⚠️ El video debe durar un máximo de 6 segundos para convertirse en sticker.'
          });
          return;
        }

        const stream = await downloadContentFromMessage(videoNode, 'video');
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
          buffer = Buffer.concat([buffer, chunk]);
        }

        const stickerWebp = await videoToWebp(buffer);
        const seconds = Math.max(1, Math.min(6, Math.ceil(Number(videoNode.seconds) || 6)));
        try {
          await sendSoundSticker(sock, remoteJid, stickerWebp, buffer, seconds, msg);
        } catch (soundError) {
          if (!/does not contain any stream|matches no streams|no audio/i.test(soundError.message || '')) throw soundError;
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
