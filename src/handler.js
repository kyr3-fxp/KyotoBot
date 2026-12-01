import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { areJidsSameUser } from '@whiskeysockets/baileys';
import { db } from './database.js';
import { checkGroupAdmin, normalizeJid } from './utils/permissions.js';
import { antiDeleteTracker, unwrapMessage } from './utils/antiDelete.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class MessageHandler {
  constructor(options = {}) {
    this.prefix = options.prefix || '!';
    this.commands = new Map();
  }

  /**
   * Carga recursiva de comandos en src/commands y sus subdirectorios
   */
  async loadCommands() {
    const commandsDir = path.join(__dirname, 'commands');

    const getFilesRecursively = (dir) => {
      let results = [];
      const list = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of list) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results = results.concat(getFilesRecursively(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
          results.push(fullPath);
        }
      }
      return results;
    };

    const files = getFilesRecursively(commandsDir);

    for (const filePath of files) {
      try {
        const fileUrl = new URL(`file://${filePath}`).href;
        const module = await import(fileUrl);
        const command = module.default;

        if (command && command.name && typeof command.execute === 'function') {
          this.commands.set(command.name.toLowerCase(), command);

          // Registrar alias
          if (Array.isArray(command.aliases)) {
            for (const alias of command.aliases) {
              this.commands.set(alias.toLowerCase(), command);
            }
          }
          console.log(`[Comandos] Cargado: ${command.name}`);
        }
      } catch (err) {
        console.error(`[Comandos] Error al cargar ${filePath}:`, err);
      }
    }

    console.log(`[Comandos] Total registrados: ${this.commands.size}`);
  }

  /**
   * Desenvuelve capas comunes de Baileys (ephemeral, viewOnce, deviceSent, etc.)
   */
  unwrapMessage(msgContent) {
    return unwrapMessage(msgContent);
  }

  /**
   * Extrae el texto legible de diversos formatos de mensajes de WhatsApp
   */
  extractMessageText(message) {
    if (!message) return '';
    const unwrapped = this.unwrapMessage(message);
    if (!unwrapped) return '';

    return (
      unwrapped.conversation ||
      unwrapped.extendedTextMessage?.text ||
      unwrapped.imageMessage?.caption ||
      unwrapped.videoMessage?.caption ||
      unwrapped.documentMessage?.caption ||
      unwrapped.buttonsResponseMessage?.selectedButtonId ||
      unwrapped.listResponseMessage?.singleSelectReply?.selectedRowId ||
      unwrapped.templateButtonReplyMessage?.selectedId ||
      unwrapped.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson ||
      ''
    ).trim();
  }

  /**
   * Extrae las menciones (@usuario) del mensaje
   */
  extractMentions(msg) {
    const unwrapped = this.unwrapMessage(msg?.message) || {};
    const contextInfo =
      unwrapped.extendedTextMessage?.contextInfo ||
      unwrapped.imageMessage?.contextInfo ||
      unwrapped.videoMessage?.contextInfo ||
      unwrapped.documentMessage?.contextInfo;
    return contextInfo?.mentionedJid || [];
  }

  /**
   * Procesa el evento messages.upsert de Baileys
   */
  async handleMessages(sock, m) {
    try {
      if (!m.messages || m.messages.length === 0) return;

      for (const msg of m.messages) {
        // Ignorar mensajes vacíos o actualizaciones de estado de WhatsApp
        if (!msg.message || msg.key.remoteJid === 'status@broadcast') continue;
        const startTimestamp = Date.now();

        const remoteJid = msg.key.remoteJid;
        const isGroup = remoteJid.endsWith('@g.us');
        const isFromMe = Boolean(msg.key.fromMe);

        // Normalizar identificadores de remitente y bot (removiendo sufijos de dispositivo)
        const botId = sock?.user?.id || sock?.user?.jid || '';
        const rawSender = isFromMe
          ? (botId || msg.key.participant || remoteJid)
          : (msg.key.participant || remoteJid);

        const sender = normalizeJid(rawSender);
        const cleanSender = rawSender.split(':')[0].split('@')[0];

        // Asignar m.sender y msg.sender normalizados
        msg.sender = sender;
        m.sender = sender;

        const text = this.extractMessageText(msg.message);

        // --- 1. Filtro de Silenciado (Mute) ---
        if (isGroup && !isFromMe) {
          const groupConfig = db.getGroup(remoteJid);
          const senderCandidates = new Set(
            [
              cleanSender,
              msg.key.participant,
              msg.key.participantPn,
              msg.key.participantLid,
              msg.key.senderPn,
              msg.key.senderLid
            ]
              .filter(Boolean)
              .map(id => id.split(':')[0].split('@')[0])
          );
          if (groupConfig.muted && groupConfig.muted.some(id => senderCandidates.has(id))) {
            // Eliminar mensaje del usuario silenciado
            await sock.sendMessage(remoteJid, { delete: msg.key });
            continue;
          }
        }

        // --- 2. Filtro Antilink ---
        if (isGroup && !isFromMe && text) {
          const groupConfig = db.getGroup(remoteJid);
          if (groupConfig.antilink && (text.includes('chat.whatsapp.com/') || text.includes('whatsapp.com/channel/'))) {
            const perm = await checkGroupAdmin({ sock, remoteJid, sender, msg, m, isFromMe });
            // Si quien envió el enlace NO es administrador, sancionar
            if (!perm.isAdmin) {
              await sock.sendMessage(remoteJid, { delete: msg.key });
              await sock.sendMessage(remoteJid, {
                text: `🚫 Enlace prohibido detectado. @${cleanSender} los enlaces de grupos no están permitidos.`,
                mentions: [sender]
              });
              continue;
            }
          }
        }

        // Si no empieza con el prefijo configurado, ignorar
        if (!text || !text.startsWith(this.prefix)) continue;

        const rawWithoutPrefix = text.slice(this.prefix.length).trim();
        const [commandName, ...args] = rawWithoutPrefix.split(/\s+/);
        const lowerCmdName = commandName.toLowerCase();

        const command = this.commands.get(lowerCmdName);
        if (!command) {
          console.log(`[Comando desconocido] "${commandName}" de @${cleanSender}`);
          continue;
        }

        // --- 3. Validación de contenido NSFW / Rol +18 ---
        if (command.category === 'nsfw' || command.category === 'roleplay') {
          if (isGroup) {
            const groupConfig = db.getGroup(remoteJid);
            if (!groupConfig.nsfw) {
              await sock.sendMessage(remoteJid, {
                text: '🔞 *Comando Bloqueado*: La categoría NSFW está desactivada en este grupo.\nUn administrador debe activarla usando: `!nsfw on`'
              });
              continue;
            }
          }
        }

        console.log(`[Comando ejecutando] "${command.name}" de @${cleanSender} (${remoteJid})`);

        const mentions = this.extractMentions(msg);
        const unwrapped = this.unwrapMessage(msg.message) || {};
        const contextInfo =
          unwrapped.extendedTextMessage?.contextInfo ||
          unwrapped.imageMessage?.contextInfo ||
          unwrapped.videoMessage?.contextInfo ||
          unwrapped.documentMessage?.contextInfo ||
          unwrapped.stickerMessage?.contextInfo ||
          unwrapped.buttonsResponseMessage?.contextInfo ||
          unwrapped.templateButtonReplyMessage?.contextInfo ||
          unwrapped.listResponseMessage?.contextInfo;

        const quotedMsg = this.unwrapMessage(contextInfo?.quotedMessage) || null;
        const quotedParticipant = contextInfo?.participant || null;

        let quotedKey = null;
        if (contextInfo?.stanzaId) {
          const botLid = sock?.user?.lid || sock?.authState?.creds?.me?.lid || '';
          const cachedQuoted = antiDeleteTracker.getMessageEntry(contextInfo.stanzaId);
          const isSameAsBot = (jid) => {
            if (!jid) return false;
            try {
              if (botId && areJidsSameUser(jid, botId)) return true;
              if (botLid && areJidsSameUser(jid, botLid)) return true;
            } catch {}
            const clean = jid.split(':')[0].split('@')[0];
            return Boolean(
              (botId && clean === botId.split(':')[0].split('@')[0]) ||
              (botLid && clean === botLid.split(':')[0].split('@')[0])
            );
          };

          const isQuotedFromMe = cachedQuoted?.key
            ? Boolean(cachedQuoted.key.fromMe)
            : isSameAsBot(contextInfo.participant);

          quotedKey = {
            remoteJid: cachedQuoted?.key?.remoteJid || remoteJid,
            id: contextInfo.stanzaId,
            fromMe: isQuotedFromMe,
            participant: cachedQuoted?.key?.participant || contextInfo.participant || undefined
          };

          m.quoted = {
            key: quotedKey,
            message: quotedMsg,
            participant: quotedParticipant
          };
          msg.quoted = m.quoted;
        }

        // Ejecución protegida del comando
        try {
          await command.execute({
            sock,
            msg,
            m,
            remoteJid,
            sender,
            cleanSender,
            isFromMe,
            isGroup,
            args,
            mentions,
            quotedMsg,
            quotedParticipant,
            quotedKey,
            contextInfo,
            commands: this.commands,
            prefix: this.prefix,
            startTimestamp
          });
          console.log(`[Comando completado] "${command.name}" para @${cleanSender} (${Date.now() - startTimestamp} ms)`);
        } catch (cmdError) {
          console.error(`[Error al ejecutar ${command.name}]`, cmdError);
          // Si el comando es delete, mantener silencio absoluto
          if (command.name !== 'delete') {
            try {
              await sock.sendMessage(remoteJid, {
                text: `❌ Ocurrió un error al procesar el comando *${command.name}*.`
              });
            } catch (e) {
              // Ignorar fallo de envío secundario
            }
          }
        }
      }
    } catch (error) {
      console.error('[Error de Manejo]', error);
    }
  }
}
