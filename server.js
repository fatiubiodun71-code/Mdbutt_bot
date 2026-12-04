const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const cors = require('cors');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require("@whiskeysockets/baileys");
const pino = require('pino');

const app = express();
app.use(cors());
app.use(express.json());

const sessions = {};

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Bot online. Send your pairing code with /pair <code>');
});

bot.onText(/\/pair (.+)/, async (msg, match) => {
  const number = match[1].replace(/[^0-9]/g, "");
  bot.sendMessage(msg.chat.id, 'Generating code for ' + number + '... please wait 10 seconds');
  try {
    const port = process.env.PORT || 3000;
    const res = await fetch(`http://localhost:${port}/pair?number=${number}`);
    const data = await res.json();
    if (data.code) {
      bot.sendMessage(msg.chat.id, 'Your WhatsApp code is: ' + data.code + '\n\nGo to WhatsApp > Linked Devices > Link a Device > Link with phone number > enter this code');
    } else {
      bot.sendMessage(msg.chat.id, 'Error: ' + (data.message || data.error || 'Try again'));
    }
  } catch (e) {
    bot.sendMessage(msg.chat.id, 'Failed to get code. Try again in 30 seconds.');
  }
})

async function handleCommands(sock, m) {
  try {
    const msg = m.messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const from = msg.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    if (!isGroup) return;

    const body = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
    if (!body.startsWith('/')) return;

    const command = body.split(' ')[0].toLowerCase();
    const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid;

    const groupMetadata = await sock.groupMetadata(from);
    const participants = groupMetadata.participants;
    const sender = participants.find(p => p.id === msg.key.participant);
    const isSenderAdmin = sender?.admin === 'admin' || sender?.admin === 'superadmin';
    const botId = sock.user.id.split(':')[0] + '@s.whatsapp.net';
    const bot = participants.find(p => p.id === botId);
    const isBotAdmin = bot?.admin === 'admin' || bot?.admin === 'superadmin';

    if (!isSenderAdmin) {
      await sock.sendMessage(from, { text: "Only admins can use this command." }, { quoted: msg });
      return;
    }

    if (!isBotAdmin) {
      await sock.sendMessage(from, { text: "Make me admin first so I can ban members." }, { quoted: msg });
      return;
    }

    let target = null;
    if (mentioned && mentioned.length > 0) {
      target = mentioned[0];
    } else if (msg.message.extendedTextMessage?.contextInfo?.participant) {
      target = msg.message.extendedTextMessage.contextInfo.participant;
    }

    if (command === '/ban') {
      if (!target) return sock.sendMessage(from, { text: "Reply to the person or tag them. Example: /ban @user" }, { quoted: msg });
      await sock.groupParticipantsUpdate(from, [target], "remove");
      await sock.sendMessage(from, { text: `User banned successfully.` }, { quoted: msg });
    }

    if (command === '/add') {
      if (!target) return sock.sendMessage(from, { text: "Tag the person to add. Example: /add @user" }, { quoted: msg });
      await sock.groupParticipantsUpdate(from, [target], "add");
      await sock.sendMessage(from, { text: `User added back.` }, { quoted: msg });
    }

    if (command === '/mute') {
      await sock.groupSettingUpdate(from, 'announcement');
      await sock.sendMessage(from, { text: "Group muted. Only admins can send messages." }, { quoted: msg });
    }

    if (command === '/unmute') {
      await sock.groupSettingUpdate(from, 'not_announcement');
      await sock.sendMessage(from, { text: "Group unmuted." }, { quoted: msg });
    }

    if (command === '/tagall') {
      const text = "Attention everyone:\n\n" + participants.map(p => `@${p.id.split('@')[0]}`).join('\n');
      await sock.sendMessage(from, { text: text, mentions: participants.map(p => p.id) });
    }

  } catch (err) {
    console.log("Command error:", err);
  }
}

app.get('/pair', async (req, res) => {
  let number = req.query.number;
  if (!number) return res.json({ error: "Number is required" });
  number = number.replace(/[^0-9]/g, "");

  try {
    if (sessions[number]) {
      return res.json({ message: "Already requested. Check your WhatsApp." });
    }

    const { state, saveCreds } = await useMultiFileAuthState(`session_${number}`);
    const sock = makeWASocket({
      auth: state,
      logger: pino({ level: "silent" }),
      printQRInTerminal: false,
      browser: ["Mdbutt Bot", "Chrome", "1.0"]
    });

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('messages.upsert', async (m) => await handleCommands(sock, m));
    sock.ev.on('connection.update', (update) => {
      if (update.connection === 'open') sessions[number] = sock;
    });

    if (!sock.authState.creds.registered) {
      const code = await sock.requestPairingCode(number);
      return res.json({ code: code });
    } else {
      sessions[number] = sock;
      return res.json({ message: "Already connected" });
    }
  } catch (err) {
    console.log(err);
    return res.json({ error: "Failed to get code. Try again." });
  }
});

app.get('/', (req, res) => res.send("Mdbutt Bot is running"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("Server running on " + PORT));
