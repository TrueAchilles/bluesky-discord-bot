// sleeper.js - Sleeper fantasy football helpers (public read-only API, no auth needed)
const https = require('https');
const { EmbedBuilder } = require('discord.js');

const BASE = 'https://api.sleeper.app/v1';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

const getNflState = () => getJSON(`${BASE}/state/nfl`);
const getUsers = (leagueId) => getJSON(`${BASE}/league/${leagueId}/users`);
const getRosters = (leagueId) => getJSON(`${BASE}/league/${leagueId}/rosters`);
const getTransactions = async (leagueId, week) =>
  (await getJSON(`${BASE}/league/${leagueId}/transactions/${week}`)) || [];

// The player list is large, so cache it for a day
let playersCache = null;
let playersCacheTime = 0;
async function getPlayers() {
  const ONE_DAY = 24 * 60 * 60 * 1000;
  if (!playersCache || Date.now() - playersCacheTime > ONE_DAY) {
    playersCache = await getJSON(`${BASE}/players/nfl`);
    playersCacheTime = Date.now();
  }
  return playersCache;
}

// Map roster_id -> team name (falls back to the owner's display name)
function buildTeamNames(users, rosters) {
  const userMap = Object.fromEntries(users.map(u => [u.user_id, u]));
  const names = {};
  for (const roster of rosters) {
    const user = userMap[roster.owner_id];
    names[roster.roster_id] =
      user?.metadata?.team_name || user?.display_name || `Roster ${roster.roster_id}`;
  }
  return names;
}

// Fetch transactions for the previous and current week that we haven't seen yet
async function fetchNewTransactions(leagueId, seenIds) {
  const state = await getNflState();
  const week = Math.max(1, state.week || 1);
  const weeks = week > 1 ? [week - 1, week] : [week];

  const [users, rosters, players] = await Promise.all([
    getUsers(leagueId),
    getRosters(leagueId),
    getPlayers()
  ]);

  const newTxs = [];
  for (const w of weeks) {
    const txs = await getTransactions(leagueId, w);
    for (const tx of txs) {
      // Skip pending or failed transactions and anything already handled
      if (tx.status === 'complete' && !seenIds.has(tx.transaction_id)) {
        newTxs.push(tx);
      }
    }
  }

  return {
    txs: newTxs,
    teams: buildTeamNames(users, rosters),
    players
  };
}

function playerName(players, playerId) {
  const p = players[playerId];
  if (!p) return `Unknown player (${playerId})`;
  return p.full_name || `${p.first_name} ${p.last_name}`;
}

// Build a Discord embed for one transaction
function formatTransaction(tx, { teams, players }) {
  const titles = {
    trade: '🔄 Trade Accepted',
    waiver: '📋 Waiver Claim',
    free_agent: '✅ Free Agent Pickup',
    commissioner: '🛠️ Commissioner Action'
  };

  const embed = new EmbedBuilder()
    .setTitle(titles[tx.type] || '🏈 League Transaction')
    .setColor(0x00A3E0)
    .setTimestamp(new Date(tx.status_updated || tx.created))
    .setFooter({ text: 'Sleeper Fantasy Football' });

  const adds = Object.entries(tx.adds || {});   // [playerId, rosterId]
  const drops = Object.entries(tx.drops || {}); // [playerId, rosterId]
  const picks = tx.draft_picks || [];

  // Every roster involved in this transaction
  const rosterIds = new Set([
    ...adds.map(([, rid]) => rid),
    ...drops.map(([, rid]) => rid),
    ...picks.map(p => p.owner_id)
  ]);

  for (const rid of rosterIds) {
    const lines = [
      ...adds.filter(([, r]) => r === rid).map(([pid]) => `➕ ${playerName(players, pid)}`),
      ...drops.filter(([, r]) => r === rid).map(([pid]) => `➖ ${playerName(players, pid)}`),
      ...picks.filter(p => p.owner_id === rid).map(p => `🎟️ ${p.season} Round ${p.round}`)
    ];
    if (lines.length > 0) {
      embed.addFields({
        name: teams[rid] || `Roster ${rid}`,
        value: lines.join('\n').slice(0, 1024),
        inline: true
      });
    }
  }

  return embed;
}

module.exports = { fetchNewTransactions, formatTransaction };
