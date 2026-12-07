const { Client, GatewayIntentBits, EmbedBuilder } = require("discord.js");
const axios = require("axios");
const cheerio = require("cheerio");

// ─────────────────────────────────────────────
// 🌐 SERVIDOR HTTP FAKE PARA O UPTIMEROBOT
// ─────────────────────────────────────────────
const http = require("http");
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  if (req.method !== "HEAD") res.write("Bot L2 Amerika Online!");
  res.end();
}).listen(process.env.PORT || 3000);

// ─────────────────────────────────────────────
// ⚙️ CONFIGURAÇÕES (use variáveis de ambiente)
// ─────────────────────────────────────────────
const DISCORD_TOKEN      = process.env.DISCORD_TOKEN;
const CHANNEL_IDS        = [
  process.env.DISCORD_CHANNEL_ID || "1342435746195181618", // servidor 1
  "1516779491391963216",                                    // servidor 2
  "1512375638781202432",                                    // servidor 3
  "1530016618975858748",                                    // servidor 4
  "1579516925829185688",                                    // servidor 5 (novo)
];
const BOSS_URL           = "https://www.l2amerika.com/?page=boss-status";
const CHECK_INTERVAL_MS  = 60 * 1000;          // varredura a cada 60s
const ALERT_COOLDOWN_MS  = 15 * 60 * 1000;     // cooldown de 15 min entre alertas do mesmo boss
const HTTP_TIMEOUT_MS    = 15 * 1000;           // timeout de 15s por requisição
const MAX_RETRIES        = 3;                   // tentativas antes de desistir
const RETRY_DELAY_MS     = 5 * 1000;            // espera 5s entre tentativas

const client = new Client({
  // Só Guilds: necessário para o bot enxergar os canais. O bot apenas envia
  // mensagens, então não precisa de GuildMessages nem MessageContent (privilegiada).
  intents: [GatewayIntentBits.Guilds],
});

// ─────────────────────────────────────────────
// 🗃️ ESTADO GLOBAL
// ─────────────────────────────────────────────
let lastBossStatus  = {};   // { bossName: "ALIVE" | "DEAD" }
let activeTimers    = {};   // { bossName: { oneHour, spawn }, `bossName_respawnTime`: true }
let recentAlerts    = {};   // { bossName: timestamp } — cooldown anti-duplicata
let isFirstRun      = true;

// ─────────────────────────────────────────────
// 🛡️ HELPERS
// ─────────────────────────────────────────────

/**
 * Verifica se um alerta para este boss pode ser enviado agora.
 * Evita @everyone duplicado quando o timer e o scraping disparam juntos.
 */
function canAlert(bossName) {
  const last = recentAlerts[bossName];
  if (last && Date.now() - last < ALERT_COOLDOWN_MS) return false;
  recentAlerts[bossName] = Date.now();
  return true;
}

/**
 * Cancela e remove todos os timers ativos de um boss.
 * Chamado quando o respawn time muda ou o boss fica ALIVE.
 */
function clearBossTimers(bossName) {
  if (activeTimers[bossName]) {
    clearTimeout(activeTimers[bossName].oneHour);
    clearTimeout(activeTimers[bossName].spawn);
    delete activeTimers[bossName];
  }
  // Remove também todas as timerKeys desse boss
  Object.keys(activeTimers).forEach((key) => {
    if (key.startsWith(`${bossName}_`)) delete activeTimers[key];
  });
}

/**
 * Requisição HTTP com retry automático em caso de falha.
 */
async function fetchWithRetry(url, retries = MAX_RETRIES) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const { data } = await axios.get(url, {
        timeout: HTTP_TIMEOUT_MS,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
      return data;
    } catch (err) {
      const isLast = attempt === retries;
      console.warn(`[⚠️] Attempt ${attempt}/${retries} failed: ${err.message}`);
      if (isLast) throw err;
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
}

// ─────────────────────────────────────────────
// 📣 ENVIO DE ALERTA
// ─────────────────────────────────────────────
function sendAlert(bossName, status, description, color) {
  if (!canAlert(bossName)) {
    console.log(`[🔇] Alert ignored (cooldown active): ${bossName}`);
    return;
  }

  const nameLower = bossName.toLowerCase();
  const isEpic =
    nameLower.includes("core") ||
    nameLower.includes("baium") ||
    nameLower.includes("queen ant") ||
    nameLower.includes("orfen") ||
    nameLower.includes("antharas") ||
    nameLower.includes("valakas") ||
    nameLower.includes("beleth") ||
    nameLower.includes("fafurion") ||
    nameLower.includes("andreas");
  const isMini = nameLower.includes("mardil") || nameLower === "darion";

  let tituloTipo = "RAID BOSS";
  if (isEpic) tituloTipo = "EPIC BOSS";
  else if (isMini) tituloTipo = "MINI BOSS";

  const embed = new EmbedBuilder()
    .setTitle(`📢 ${tituloTipo} ALERT — ${bossName.toUpperCase()}`)
    .setDescription(description)
    .setColor(color)
    .addFields(
      { name: "👑 Boss",           value: bossName, inline: true },
      { name: "📊 Current Status", value: status,   inline: true }
    )
    .setTimestamp()
    .setFooter({ text: "L2 Amerika Monitor" });

  CHANNEL_IDS.forEach((id) => {
    const channel = client.channels.cache.get(id);
    console.log(`[📡] Tentando enviar para canal ${id} — encontrado: ${!!channel}`);
    if (!channel) {
      console.error(`[❌] Canal ${id} não encontrado no cache.`);
      return;
    }
    console.log(`[✅] Enviando alerta de ${bossName} para canal ${id}...`);
    channel
      .send({ content: "⚠️ @everyone", embeds: [embed] })
      .then(() => console.log(`[📨] Alerta enviado com sucesso para canal ${id}`))
      .catch((err) => console.error(`[❌] Erro ao enviar alerta para ${bossName} no canal ${id}:`, err.message));
  });
}

// ─────────────────────────────────────────────
// ⏱️ AGENDADOR DE TIMERS DE RESPAWN
// ─────────────────────────────────────────────
function scheduleBossTimers(bossName, respawnTime) {
  if (respawnTime === "N/A" || respawnTime === "-" || !respawnTime) return;

  const timerKey = `${bossName}_${respawnTime}`;

  // Se este exato horário já foi agendado, não agenda de novo
  if (activeTimers[timerKey]) return;

  try {
    // O site agora entrega data e hora coladas, sem espaço (ex: "28/10/202600:50").
    // O regex aceita com ou sem espaço entre elas.
    const match = respawnTime.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(\d{1,2}):(\d{2})/);
    if (!match) {
      console.warn(`[⚠️] Could not parse respawn date for ${bossName}: "${respawnTime}"`);
      return;
    }
    const [, dia, mes, ano, hora, minuto] = match;

    // Data montada com fuso de Brasília (-03:00) — já converte para UTC internamente
    const respawnDate = new Date(
      `${ano}-${mes.padStart(2, "0")}-${dia.padStart(2, "0")}T${hora.padStart(2, "0")}:${minuto.padStart(2, "0")}:00-03:00`
    );

    // Data inválida (ex: site retornou lixo)
    if (isNaN(respawnDate.getTime())) {
      console.warn(`[⚠️] Invalid date for ${bossName}: "${respawnTime}"`);
      return;
    }

    const agora            = new Date();
    const tempoRestanteMs  = respawnDate.getTime() - agora.getTime();

    // Horário já passou — sem timer, mas log para diagnóstico
    if (tempoRestanteMs <= 0) {
      console.log(`[⏩] Respawn for ${bossName} (${respawnTime}) already passed — no timer scheduled.`);
      return;
    }

    // Cancela timers antigos desse boss (horário mudou no site)
    clearBossTimers(bossName);

    // Marca este timerKey como ativo
    activeTimers[timerKey]  = true;
    activeTimers[bossName]  = { oneHour: null, spawn: null };

    // ── Alarme de 1 Hora Antes ──────────────────
    const umHoraMs = tempoRestanteMs - 60 * 60 * 1000;
    if (umHoraMs > 0) {
      activeTimers[bossName].oneHour = setTimeout(() => {
        sendAlert(
          bossName,
          "RESPAWN SOON",
          `⚠️ **1 HOUR WARNING:** The boss is expected to spawn soon!\n📅 **Date/Time:** \`${respawnTime}\`\nGet your parties ready!`,
          0xffff00
        );
      }, umHoraMs);
      console.log(`[⏱️] 1h alarm scheduled for: ${bossName} (${respawnTime})`);
    }

    // ── Alarme do Nascimento Exato ───────────────
    activeTimers[bossName].spawn = setTimeout(() => {
      // Limpa as chaves após disparar para permitir re-agendamento futuro
      delete activeTimers[timerKey];
      delete activeTimers[bossName];

      sendAlert(
        bossName,
        "ALIVE",
        `🟩 **TARGET TIME REACHED!** The boss has arrived at the expected spawn time!\n📅 **Target Date:** \`${respawnTime}\`\nCheck the spot!`,
        0x00ff00
      );
    }, tempoRestanteMs);
    console.log(`[⚔️] Spawn alarm scheduled for: ${bossName} (${respawnTime})`);

  } catch (e) {
    console.error(`[❌] Error scheduling timer for ${bossName}:`, e.message);
  }
}

// ─────────────────────────────────────────────
// 🔍 VERIFICAÇÃO PRINCIPAL (scraping)
// ─────────────────────────────────────────────
async function checkBosses() {
  let html;
  try {
    html = await fetchWithRetry(BOSS_URL);
  } catch (err) {
    console.error(`[❌] Failed to access the site after ${MAX_RETRIES} attempts:`, err.message);
    return;
  }

  const $ = cheerio.load(html);
  let monitoredCount = 0; // quantos bosses monitorados foram lidos nesta varredura

  // O site tem duas tabelas separadas: Epic Bosses e Raid Bosses.
  // Ambas têm 4 colunas: Name (0) | Level (1) | Status (2) | Respawn (3).
  // Iteramos todas as tabelas para não perder nenhuma categoria.
  $("table").each((_tableIdx, tableEl) => {
    $(tableEl).find("tr").each((index, element) => {
      if (index === 0) return; // pula cabeçalho

      const cols = $(element).find("td");
      if (cols.length < 3) return; // linha inválida / não é linha de boss

      // O site agora coloca imagem + nome + "Level 85" dentro da mesma célula,
      // então o texto bruto vem como "BelethLevel 85". Removemos o sufixo do level.
      const bossName    = $(cols[0]).text().replace(/\s*Level\s*\d+.*$/i, "").trim();
      const bossStatus  = $(cols[2]).text().trim().toUpperCase(); // coluna 2 = Status
      const respawnTime = cols[3] ? $(cols[3]).text().trim() : ""; // coluna 3 = Respawn

      if (!bossName) return;

      // ── FILTRO: apenas Epic Bosses, Mardil e Darion ────
      // Nomes exatos para não pegar servos como "Beleth's Seer Sephia" ou "Orfen's Handmaiden"
      const EPIC_NAMES = [
        "core", "baium", "queen ant", "orfen", "antharas", "valakas", "beleth",
        "andreas van halter", "fafurion"
      ];
      const nameLower = bossName.toLowerCase();
      const isEpic = EPIC_NAMES.some((epic) => nameLower === epic);
      const isMardil = nameLower.includes("mardil");
      const isDarion = nameLower === "darion";
      if (!isEpic && !isMardil && !isDarion) return;

      monitoredCount++;

      // ── CAMINHO 1: Boss ficou ALIVE agora ──────
      if (bossStatus.includes("ALIVE")) {
        if (!isFirstRun && lastBossStatus[bossName] !== bossStatus) {
          // Cancela timers pendentes — boss já nasceu
          clearBossTimers(bossName);
          sendAlert(
            bossName,
            "ALIVE",
            "🟩 **ALIVE IN GAME!** The boss has spawned, rush to the spot! ⚔️",
            0x00ff00
          );
        }
      }

      // ── CAMINHO 2: Boss está DEAD — agenda timers ──
      if (bossStatus.includes("DEAD")) {
        scheduleBossTimers(bossName, respawnTime);
      }

      // Salva estado para comparar na próxima rodada
      lastBossStatus[bossName] = bossStatus;
    });
  }); // fim $("table").each

  // Se zerar, o layout do site provavelmente mudou de novo
  if (monitoredCount === 0) {
    console.warn("[⚠️] No monitored bosses found on the page — the site layout may have changed again!");
  }

  if (isFirstRun) {
    console.log(`✅ First scan complete (${monitoredCount} bosses monitored). Hybrid monitoring system online!`);
    isFirstRun = false;
  }
}

// ─────────────────────────────────────────────
// 🤖 INICIALIZAÇÃO DO BOT
// ─────────────────────────────────────────────
client.once("ready", () => {
  console.log(`🤖 Bot online: ${client.user.tag}`);
  console.log(`📡 Alert channels: ${CHANNEL_IDS.join(", ")}`);
  checkBosses();
  setInterval(checkBosses, CHECK_INTERVAL_MS);
});

client.login(DISCORD_TOKEN);
