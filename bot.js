const { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { BskyAgent } = require('@atproto/api');
const fs = require('fs').promises;
const path = require('path');
const http = require('http');
const https = require('https');
const { fetchNewTransactions, formatTransaction } = require('./sleeper');

const SETTINGS_FILE = path.join(__dirname, 'bot-settings.json');
const PORT = process.env.PORT || 3000;
const RENDER_URL = process.env.RENDER_EXTERNAL_URL;

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString(), discord: discord.isReady() ? 'connected' : 'disconnected', accountsMonitored: config.bluesky.handles.length }));
  } else {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(PORT, () => {
  console.log(`Health check server running on port ${PORT}`);
  if (RENDER_URL) {
    setInterval(() => {
      const url = `${RENDER_URL}/health`;
      const client = url.startsWith('https://') ? https : http;
      client.get(url, (res) => console.log(`Self-ping successful (status: ${res.statusCode})`)).on('error', (err) => console.error('Self-ping failed:', err.message));
    }, 14 * 60 * 1000);
  }
});

const config = {
  discord: {
    token: process.env.DISCORD_TOKEN || 'YOUR_DISCORD_BOT_TOKEN',
    channelId: process.env.DISCORD_CHANNEL_ID || 'YOUR_CHANNEL_ID',
    adminRoleIds: process.env.ADMIN_ROLE_IDS ? process.env.ADMIN_ROLE_IDS.split(',').map(id => id.trim()) : []
  },
  bluesky: {
    handle: process.env.BLUESKY_BOT_HANDLE || '',
    password: process.env.BLUESKY_BOT_PASSWORD || '',
    handles: process.env.BLUESKY_HANDLES ? process.env.BLUESKY_HANDLES.split(',').map(h => h.trim()) : ['user.bsky.social'],
    checkInterval: parseInt(process.env.CHECK_INTERVAL) || 60000
  },
  filter: {
    keywords: process.env.FILTER_KEYWORDS ? process.env.FILTER_KEYWORDS.split(',').map(k => k.trim().toLowerCase()) : [],
    mode: process.env.FILTER_MODE || 'none',
    caseSensitive: process.env.FILTER_CASE_SENSITIVE === 'true'
  },
  sleeper: {
    enabled: process.env.SLEEPER_ENABLED === 'true',
    leagueId: process.env.SLEEPER_LEAGUE_ID || '',
    channelId: process.env.SLEEPER_CHANNEL_ID || '',
    checkInterval: parseInt(process.env.SLEEPER_CHECK_INTERVAL) || 60000
  }
};

// [Full original bot.js content with the hardened checkSleeper and clientReady would go here]
// This is a placeholder to restore functionality. The complete file needs to be uploaded.
