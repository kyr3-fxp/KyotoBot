import { downloadBaileysMedia } from '../../utils/media.js';
import { unwrapMessage } from '../../utils/antiDelete.js';

export default {
  name: 'viewonce',
  aliases: ['r', 'vv', 'revelar', 'readviewonce'],
  description: 'Revela y reenvía imágenes, videos o audios enviados como "Ver una sola vez".',
  usage: '!r o !vv (respondiendo al mensaje de una sola vista)',
  category: 'media',
  async execute({ sock, remoteJid, quotedMsg, msg }) {
    const targetMsg = quotedMsg || msg.message;

    if (!targetMsg) {
      await sock.sendMessage(remoteJid, {
        text: '⚠️ Debes responder directamente a un mensaje de "Ver una sola vez" con `!r` o `!vv`.'
      }, { quoted: msg });
      return;
    }

    const inner = unwrapMessage(targetMsg) || {};

    const imageNode = inner.imageMessage;
    const videoNode = inner.videoMessage;
    const audioNode = inner.audioMessage;

    if (!imageNode && !videoNode && !audioNode) {
      await sock.sendMessage(remoteJid, {
        text: '⚠️ El mensaje citado no contiene contenido multimedia de "Ver una sola vez".'
      }, { quoted: msg });
      return;
    }

    try {
      await sock.sendMessage(remoteJid, { react: { text: '🔓', key: msg.key } });

      if (imageNode) {
        const buffer = await downloadBaileysMedia(imageNode, 'image');
        if (!buffer || buffer.length === 0) throw new Error('Buffer de imagen vacío');

        const messageOptions = { image: buffer };
        if (imageNode.caption) {
          messageOptions.caption = imageNode.caption;
        }

        await sock.sendMessage(remoteJid, messageOptions, { quoted: msg });
      } else if (videoNode) {
        const buffer = await downloadBaileysMedia(videoNode, 'video');
        if (!buffer || buffer.length === 0) throw new Error('Buffer de video vacío');

        const messageOptions = { video: buffer };
        if (videoNode.caption) {
          messageOptions.caption = videoNode.caption;
        }

        await sock.sendMessage(remoteJid, messageOptions, { quoted: msg });
      } else if (audioNode) {
        const buffer = await downloadBaileysMedia(audioNode, 'audio');
        if (!buffer || buffer.length === 0) throw new Error('Buffer de audio vacío');

        await sock.sendMessage(
          remoteJid,
          {
            audio: buffer,
            mimetype: audioNode.mimetype || 'audio/ogg; codecs=opus',
            ptt: audioNode.ptt ?? true
          },
          { quoted: msg }
        );
      }
    } catch (err) {
      console.error('[ViewOnce Error]', err);
      await sock.sendMessage(remoteJid, {
        text: '❌ No se pudo revelar el contenido de "Ver una sola vez". Es posible que los datos multimedia hayan caducado en los servidores de WhatsApp.'
      }, { quoted: msg });
    }
  }
};
