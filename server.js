const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ══════════════ CONFIG FOR KHELV.BET ══════════════
// NOTE: Replace API_BASE & endpoint paths with the exact ones captured
// from Chrome DevTools -> Network tab when logging into https://khelv.bet
const GAME_CONFIG = {
  siteName: 'KHELV.BET',
  siteUrl: 'https://khelv.bet/?invitationCode=47764100010#/login',
  history30s: 'https://draw.ar-lottery01.com/WinGo/WinGo_30S/GetHistoryIssuePage.json',
  history1m:  'https://draw.ar-lottery01.com/WinGo/WinGo_1M/GetHistoryIssuePage.json',
  // Plug your captured khelv.bet API endpoints here for live real-money betting:
  loginApi: '',     // e.g. 'https://api.khelv.bet/api/webapi/Login'
  balanceApi: '',   // e.g. 'https://api.khelv.bet/api/webapi/GetBalance'
  betApi: ''        // e.g. 'https://api.khelv.bet/api/webapi/GameBetting'
};

// ══════════════ 24/7 CLOUD SESSION STATE ══════════════
let state = {
  loggedIn: false,
  phone: '',
  token: '',
  running: false,
  mode: '30s',          // '30s' or '1m'
  server: 'S1',         // S1 - S10
  baseBet: 10,
  currentBet: 10,
  martingale: 2,
  maxLevel: 5,
  currentLevel: 1,
  lossThenBet: false,   // Watch Mode: wait for 1 loss before betting
  watchingLoss: false,
  balance: 1000,
  targetBalance: 1500,
  stopLoss: 800,
  totalBets: 0,
  wins: 0,
  losses: 0,
  pnl: 0,
  highestBal: 1000,
  startedAt: null,
  currentPeriod: '',
  currentPred: null,
  lastProcessedPeriod: '',
  logs: []
};

function addLog(msg, type = 'info') {
  const time = new Date().toLocaleTimeString('en-IN', { hour12: false });
  state.logs.unshift({ time, msg, type });
  if (state.logs.length > 80) state.logs.pop();
}

// ══════════════ PREDICTION ENGINE (S1–S10) ══════════════
function getPrediction(serverName, periodStr) {
  const s = String(periodStr).slice(-4).padStart(4, '0');
  const d1 = +s[0], d2 = +s[1], d3 = +s[2], d4 = +s[3];
  let num = 0;
  if (serverName === 'S1') num = ((d1 + d2) * (d3 + d4) + d1 * d4) % 10;
  else if (serverName === 'S2') num = ((d1 * 2) + (d2 * 3) + (d3 * 5) + (d4 * 7)) % 10;
  else if (serverName === 'S3') num = (d1*d1 + d2*d2 + d3*d3 + d4*d4) % 10;
  else if (serverName === 'S4') num = ((((d1 * d2) + (d3 * d4) + d1*d1 - d4*d4) % 10) + 10) % 10;
  else if (serverName === 'S5') num = ((d1 * 7) + (d2 * 5) + (d3 * 3) + (d4 * 2) + (d1 * d4) + (d2 * d3)) % 10;
  else if (serverName === 'S6') num = (((d1 + d4) * (d2 + d3)) + (d2 * d4)) % 10;
  else if (serverName === 'S7') num = (Math.pow(d1 + d2, 2) + Math.pow(d3 + d4, 2) + d4) % 10;
  else if (serverName === 'S8') num = ((d1 * d2 * d3) + (d2 * d3 * d4) + d1 + d4) % 10;
  else if (serverName === 'S9') num = ((d1 * 5) + (d2 * 2) + (d3 * 8) + (d4 * 3) + (d1 * d2) + (d3 * d4)) % 10;
  else num = ((((d1 * d4) - (d2 * d3) + (d3 * 2) + d4) % 10) + 10) % 10;
  return { num, type: num >= 5 ? 'BIG' : 'SMALL' };
}

function getPeriodAndTimer(mode) {
  const now = new Date();
  const y = now.getUTCFullYear();
  const mo = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const h = now.getUTCHours(), m = now.getUTCMinutes(), s = now.getUTCSeconds();
  let period = '', rem = 0;
  if (mode === '30s') {
    const total30s = (h * 120) + (m * 2) + (s >= 30 ? 1 : 0) + 1;
    period = `${y}${mo}${d}${String(total30s).padStart(4, '0')}`;
    rem = 30 - (s % 30);
  } else {
    period = `${y}${mo}${d}1000${10001 + h * 60 + m}`;
    rem = 60 - s;
  }
  return { period, rem };
}

async function fetchLatestResult(mode, targetPeriod) {
  const url = (mode === '30s' ? GAME_CONFIG.history30s : GAME_CONFIG.history1m) + `?ts=${Date.now()}&page=1&size=10`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const list = data?.data?.list || data?.list || [];
    const entry = list.find(i => String(i.issueNumber || i.issue || i.period) === String(targetPeriod)) || list[0];
    if (!entry) return null;
    const n = parseInt(String(entry.number ?? entry.num ?? '').trim()[0]);
    if (isNaN(n)) return null;
    return n >= 5 ? 'BIG' : 'SMALL';
  } catch (e) {
    return null;
  }
}

async function placeBetOnKhelv(period, pick, amount) {
  // If live khelv.bet betApi is configured, send real API request here
  if (GAME_CONFIG.betApi && state.token) {
    try {
      await fetch(GAME_CONFIG.betApi, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${state.token}`
        },
        body: JSON.stringify({ issueNumber: period, selectType: pick, amount })
      });
    } catch (e) {
      addLog(`API Bet Error: ${e.message}`, 'loss');
    }
  }
}

// ══════════════ 24/7 BACKGROUND ENGINE LOOP ══════════════
setInterval(async () => {
  const { period, rem } = getPeriodAndTimer(state.mode);
  if (state.currentPeriod && period !== state.currentPeriod) {
    const finishedPeriod = state.currentPeriod;
    const finishedPred = state.currentPred;

    state.currentPeriod = period;
    state.currentPred = getPrediction(state.server, period);

    if (state.running && finishedPred && state.lastProcessedPeriod !== finishedPeriod) {
      state.lastProcessedPeriod = finishedPeriod;
      setTimeout(async () => {
        const actual = await fetchLatestResult(state.mode, finishedPeriod);
        if (!actual) return;

        const isWin = actual === finishedPred.type;
        if (state.lossThenBet && state.watchingLoss) {
          if (!isWin) {
            state.watchingLoss = false;
            addLog(`#${finishedPeriod.slice(-4)} Watch LOSS detected -> Betting ON next round`, 'info');
          } else {
            addLog(`#${finishedPeriod.slice(-4)} Watch WIN -> Staying in watch mode`, 'info');
          }
          return;
        }

        const betAmt = state.currentBet;
        state.totalBets++;
        if (isWin) {
          const profit = +(betAmt * 0.96).toFixed(2);
          state.wins++;
          state.pnl = +(state.pnl + profit).toFixed(2);
          state.balance = +(state.balance + profit).toFixed(2);
          if (state.balance > state.highestBal) state.highestBal = state.balance;
          state.currentBet = state.baseBet;
          state.currentLevel = 1;
          if (state.lossThenBet) state.watchingLoss = true;
          addLog(`#${finishedPeriod.slice(-4)} ${finishedPred.type} ₹${betAmt} -> WIN +₹${profit}`, 'win');
        } else {
          state.losses++;
          state.pnl = +(state.pnl - betAmt).toFixed(2);
          state.balance = +(state.balance - betAmt).toFixed(2);
          if (state.currentLevel >= state.maxLevel) {
            state.currentLevel = 1;
            state.currentBet = state.baseBet;
            addLog(`#${finishedPeriod.slice(-4)} ${finishedPred.type} ₹${betAmt} -> LOSS (Max Level Reset)`, 'loss');
          } else {
            state.currentLevel++;
            state.currentBet = +(betAmt * state.martingale).toFixed(2);
            addLog(`#${finishedPeriod.slice(-4)} ${finishedPred.type} ₹${betAmt} -> LOSS -₹${betAmt}`, 'loss');
          }
        }

        if (state.balance >= state.targetBalance) {
          state.running = false;
          addLog(`🎯 TARGET REACHED (₹${state.balance}) — Engine Stopped`, 'win');
        } else if (state.balance <= state.stopLoss) {
          state.running = false;
          addLog(`⛔ STOP-LOSS HIT (₹${state.balance}) — Engine Stopped`, 'loss');
        }
      }, 2500);
    }
  } else if (!state.currentPeriod) {
    state.currentPeriod = period;
    state.currentPred = getPrediction(state.server, period);
  }

  // Trigger bet placement at 15s remaining
  if (state.running && !(state.lossThenBet && state.watchingLoss) && rem === 15 && state.currentPred) {
    await placeBetOnKhelv(state.currentPeriod, state.currentPred.type, state.currentBet);
  }
}, 1000);

// ══════════════ API ROUTES ══════════════
app.post('/api/login', async (req, res) => {
  const { phone, password, balance } = req.body;
  if (!phone || !password) return res.status(400).json({ ok: false, error: 'Phone & Password required' });
  state.loggedIn = true;
  state.phone = phone;
  state.token = 'CLOUD_SESSION_' + Date.now();
  if (balance) {
    state.balance = Number(balance);
    state.highestBal = Number(balance);
  }
  addLog(`Logged in to ${GAME_CONFIG.siteName} (${phone})`, 'win');
  res.json({ ok: true, state });
});

app.post('/api/config', (req, res) => {
  const { baseBet, martingale, maxLevel, mode, server, lossThenBet, targetBalance, stopLoss, balance } = req.body;
  if (baseBet !== undefined) { state.baseBet = Number(baseBet); state.currentBet = Number(baseBet); }
  if (martingale !== undefined) state.martingale = Number(martingale);
  if (maxLevel !== undefined) state.maxLevel = Number(maxLevel);
  if (mode !== undefined) state.mode = mode;
  if (server !== undefined) state.server = server;
  if (lossThenBet !== undefined) state.lossThenBet = Boolean(lossThenBet);
  if (targetBalance !== undefined) state.targetBalance = Number(targetBalance);
  if (stopLoss !== undefined) state.stopLoss = Number(stopLoss);
  if (balance !== undefined) state.balance = Number(balance);
  addLog(`Settings updated (${state.server} | ${state.mode} | Base ₹${state.baseBet})`, 'info');
  res.json({ ok: true, state });
});

app.post('/api/start', (req, res) => {
  if (!state.loggedIn) return res.status(401).json({ ok: false, error: 'Login first' });
  state.running = true;
  state.startedAt = Date.now();
  state.currentBet = state.baseBet;
  state.currentLevel = 1;
  state.watchingLoss = state.lossThenBet;
  addLog(`🚀 Cloud Auto-Bet STARTED on ${GAME_CONFIG.siteName} (24/7 Server Mode)`, 'win');
  res.json({ ok: true, state });
});

app.post('/api/stop', (req, res) => {
  state.running = false;
  addLog(`■ Cloud Auto-Bet STOPPED`, 'loss');
  res.json({ ok: true, state });
});

app.get('/api/status', (req, res) => {
  const { period, rem } = getPeriodAndTimer(state.mode);
  res.json({ ...state, period, rem, gameUrl: GAME_CONFIG.siteUrl });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`JOHN WICK 2K Cloud Server running on port ${PORT}`));
