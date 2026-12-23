// sleeper.js - hardened Sleeper fantasy football helpers (public read-only API)
const https = require('https');
const { EmbedBuilder } = require('discord.js');

const BASE = 'https://api.sleeper.app/v1';
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;

function getJSON(url, retries = MAX_RETRIES) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: REQUEST_TIMEOUT_MS }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(new Error(`JSON parse failed for ${url}: ${err.message}`));
          }
        } else if (retries > 0 && (res.statusCode >= 500 || res.statusCode === 429)) {
          setTimeout(() => getJSON(url, retries - 1).then(resolve).catch(reject), 1000);
        } else {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout for ${url}`));
    });
    req.on('error', (err) => {
      if (retries > 0) {
        setTimeout(() => getJSON(url, retries - 1).then(resolve).catch(reject), 1000);
      } else {
        reject(err);
      }
    });
  });
}

const getNflState = () => getJSON(`${BASE}/state/nfl`);
const getUsers = (leagueId) => getJSON(`${BASE}/league/${leagueId}/users`);
const getRosters = (leagueId) => getJSON(`${BASE}/league/${leagueId}/rosters`);
const getTransactions = async (leagueId, week) =>
  (await getJSON(`${BASE}/league/${leagueId}/transactions/${week}`)) || [];
const getLeague = (leagueId) => getJSON(`${BASE}/league/${leagueId}`);

// Caches
let playersCache = null;
let playersCacheTime = 0;
let leagueCache = { users: null, rosters: null, time: 0 };
const LEAGUE_CACHE_MS = 10 * 60 * 1000; // 10 minutes

async function getPlayers() {
  const ONE_DAY = 24 * 60 * 60 * 1000;
  if (!playersCache || Date.now() - playersCacheTime > ONE_DAY) {
    playersCache = await getJSON(`${BASE}/players/nfl`);
    playersCacheTime = Date.now();
  }
  return playersCache;
}

async function getLeagueData(leagueId) {
  if (leagueCache.users && leagueCache.rosters && Date.now() - leagueCache.time < LEAGUE_CACHE_MS) {
    return { users: leagueCache.users, rosters: leagueCache.rosters };
  }
  const [users, rosters] = await Promise.all([getUsers(leagueId), getRosters(leagueId)]);
  leagueCache = { users, rosters, time: Date.now() };
  return { users, rosters };
}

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

async function fetchNewTransactions(leagueId, seenIds) {
  if (!leagueId) throw new Error('Missing leagueId');

  const state = await getNflState();
  const week = Math.max(1, state.week || 1);
  const weeks = week > 1 ? [week - 1, week] : [week];

  const [{ users, rosters }, players] = await Promise.all([
    getLeagueData(leagueId),
    getPlayers()
  ]);

  const newTxs = [];
  for (const w of weeks) {
    const txs = await getTransactions(leagueId, w);
    for (const tx of txs) {
      if (tx.status === 'complete' && tx.transaction_id && !seenIds.has(tx.transaction_id)) {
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
  const p = players?.[playerId];
  if (!p) return `Unknown player (${playerId})`;
  return p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim() || `Player ${playerId}`;
}

function formatTransaction(tx, { teams, players }) {
  const titles = {
    trade: '🔄 Trade Accepted',
    waiver: '📋 Waiver Claim',
    free_agent: '✅ Free Agent Pickup',
    commissioner: '🛠️ Commissioner Action'
  };

  const embed = new EmbedBuilder()
    .setTitle(titles[tx.type] || '🏈 League Transaction')
    .setColor(tx.type === 'trade' ? 0x00A3E0 : 0x3B82F6)
    .setTimestamp(new Date(tx.status_updated || tx.created))
    .setFooter({ text: 'Sleeper Fantasy Football' });

  const adds = Object.entries(tx.adds || {});
  const drops = Object.entries(tx.drops || {});
  const picks = tx.draft_picks || [];

  const rosterIds = new Set([
    ...adds.map(([, rid]) => rid),
    ...drops.map(([, rid]) => rid),
    ...picks.map(p => p.owner_id)
  ]);

  for (const rid of rosterIds) {
    const lines = [
      ...adds.filter(([, r]) => r === rid).map(([pid]) => `➕ ${playerName(players, pid)}`),
      ...drops.filter(([, r]) => r === rid).map(([pid]) => `➖ ${playerName(players, pid)}`),
      ...picks.filter(p => p.owner_id === rid).map(p => `🎫 ${p.season} Round ${p.round}`)
    ];
    if (lines.length > 0) {
      embed.addFields({
        name: teams[rid] || `Roster ${rid}`,
        value: lines.join('\n').slice(0, 1024),
        inline: true
      });
    }
  }

  if (!embed.data.fields || embed.data.fields.length === 0) {
    embed.setDescription('Transaction processed (no player or pick changes).');
  }

  return embed;
}

async function validateLeague(leagueId) {
  try {
    const league = await getLeague(leagueId);
    return !!league?.league_id;
  } catch {
    return false;
  }
}

module.exports = {
  fetchNewTransactions,
  formatTransaction,
  validateLeague
};
