import { areJidsSameUser } from '@whiskeysockets/baileys';
import { checkGroupAdmin } from '../../utils/permissions.js';
import { antiDeleteTracker } from '../../utils/antiDelete.js';

function isBotJid(sock, jid) {
  if (!jid) return false;
  const botId = sock?.user?.id || sock?.user?.jid || '';
  const botLid = sock?.user?.lid || sock?.authState?.creds?.me?.lid || '';
  try {
    if (botId && areJidsSameUser(jid, botId)) return true;
    if (botLid && areJidsSameUser(jid, botLid)) return true;
  } catch {}
  const clean = jid.split(':')[0].split('@')[0];
  return Boolean(
    (botId && clean === botId.split(':')[0].split('@')[0]) ||
    (botLid && clean === botLid.split(':')[0].split('@')[0])
  );
}

export default {
  name: 'delete',
  aliases: ['del', 'd', 'borrar', 'eliminar'],
  description: 'Elimina en silencio un mensaje citado en el grupo.',
  usage: '!delete (respondiendo al mensaje a borrar)',
  category: 'admin',
  async execute({ sock, remoteJid, sender, isFromMe, isGroup, quotedKey, msg, m }) {
    // 1. Obtener la clave del mensaje citado a eliminar
    const rawKey = m?.quoted?.key || msg?.quoted?.key || quotedKey;
    if (!rawKey || !rawKey.id) {
      // Si no hay mensaje citado, finalizar en silencio sin enviar nada
      return;
    }

    const cachedKey = antiDeleteTracker.getMessageEntry(rawKey.id)?.key;
    const isTargetFromMe = Boolean(
      cachedKey?.fromMe ??
      (rawKey.fromMe || isBotJid(sock, rawKey.participant))
    );

    const deleteKey = {
      remoteJid: cachedKey?.remoteJid || rawKey.remoteJid || remoteJid,
      id: rawKey.id,
      fromMe: isTargetFromMe
    };
    const participant = cachedKey?.participant || rawKey.participant;
    if (isGroup && !isTargetFromMe && participant) {
      deleteKey.participant = participant;
    }

    // 2. Verificación de permisos:
    // - En chat privado solo el dueño puede borrar mensajes propios del bot
    // - En grupos, borrar mensajes propios del bot no requiere que el bot sea admin
    if (!isGroup) {
      if (!isFromMe || !isTargetFromMe) return;
    } else {
      const perm = await checkGroupAdmin({
        sock,
        remoteJid,
        sender,
        msg,
        m,
        isFromMe,
        requireBotAdmin: !isTargetFromMe
      });
      if (perm.error || !perm.isAdmin) {
        return;
      }
    }

    // 3. Eliminar el mensaje citado sin avisos de confirmación
    try {
      await sock.sendMessage(remoteJid, { delete: deleteKey });
    } catch (err) {
      console.warn('[Delete Silent Warning]', err?.message || err);
    }
  }
};
