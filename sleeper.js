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
const getMatchups = (leagueId, week) => getJSON(`${BASE}/league/${leagueId}/matchups/${week}`);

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

// ===== New helpers for commands =====

async function getStandings(leagueId) {
  const { users, rosters } = await getLeagueData(leagueId);
  const teams = buildTeamNames(users, rosters);

  const standings = rosters.map(r => ({
    rosterId: r.roster_id,
    teamName: teams[r.roster_id] || `Roster ${r.roster_id}`,
    wins: r.settings?.wins || 0,
    losses: r.settings?.losses || 0,
    ties: r.settings?.ties || 0,
    pointsFor: r.settings?.fpts || 0,
    pointsAgainst: r.settings?.fpts_against || 0,
    streak: r.metadata?.streak || ''
  }));

  // Sort by wins desc, then points for desc
  standings.sort((a, b) => b.wins - a.wins || b.pointsFor - a.pointsFor);

  return standings;
}

async function getCurrentMatchups(leagueId) {
  const state = await getNflState();
  const week = state.week || 1;
  const [{ users, rosters }, matchups] = await Promise.all([
    getLeagueData(leagueId),
    getMatchups(leagueId, week)
  ]);
  const teams = buildTeamNames(users, rosters);

  // Group by matchup_id
  const groups = {};
  for (const m of matchups) {
    if (m.matchup_id == null) continue;
    if (!groups[m.matchup_id]) groups[m.matchup_id] = [];
    groups[m.matchup_id].push({
      rosterId: m.roster_id,
      teamName: teams[m.roster_id] || `Roster ${m.roster_id}`,
      points: m.points || 0
    });
  }

  const pairings = Object.values(groups).map(pair => {
    if (pair.length === 2) {
      return { team1: pair[0], team2: pair[1] };
    }
    return { team1: pair[0], team2: null };
  });

  return { week, pairings };
}

async function getRosterDetails(leagueId, query) {
  const { users, rosters } = await getLeagueData(leagueId);
  const teams = buildTeamNames(users, rosters);
  const players = await getPlayers();

  let roster = null;
  const q = String(query).toLowerCase();

  // Try by roster_id first
  if (/^\d+$/.test(q)) {
    roster = rosters.find(r => r.roster_id === parseInt(q, 10));
  }
  // Then by team name (partial match)
  if (!roster) {
    roster = rosters.find(r => {
      const name = (teams[r.roster_id] || '').toLowerCase();
      return name.includes(q);
    });
  }

  if (!roster) return null;

  const teamName = teams[roster.roster_id] || `Roster ${roster.roster_id}`;
  const starters = (roster.starters || []).map(pid => playerName(players, pid));
  const bench = (roster.players || [])
    .filter(pid => !(roster.starters || []).includes(pid))
    .map(pid => playerName(players, pid));

  return {
    rosterId: roster.roster_id,
    teamName,
    wins: roster.settings?.wins || 0,
    losses: roster.settings?.losses || 0,
    starters,
    bench
  };
}

module.exports = {
  fetchNewTransactions,
  formatTransaction,
  validateLeague,
  getStandings,
  getCurrentMatchups,
  getRosterDetails
};
