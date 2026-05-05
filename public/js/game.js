// ==================== BUGHOUSE 2v2 - SINGLE BOARD ====================
// Team White (2 players) vs Team Black (2 players)
// Either teammate can move on their team's turn

const SUPABASE_URL = 'https://jcohldbypytilxhtxxjq.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Impjb2hsZGJ5cHl0aWx4aHR4eGpxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5OTk4NjksImV4cCI6MjA5MzU3NTg2OX0.sTqJAa9IQ1Wu7Fht_JiFJ3llaOCq22C3kFE3SFGM-dA';

const _sb = window.supabase || window.Supabase;
const _createClient = _sb.createClient || _sb.default?.createClient;
const sb = _createClient(SUPABASE_URL, SUPABASE_KEY, {
  realtime: { params: { eventsPerSecond: 20 } }
});

const P = {
  wp: '\u2659', wn: '\u2658', wb: '\u2657', wr: '\u2656', wq: '\u2655', wk: '\u2654',
  bp: '\u265F', bn: '\u265E', bb: '\u265D', br: '\u265C', bq: '\u265B', bk: '\u265A'
};

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ==================== STATE ====================
let myId = crypto.randomUUID();
let myName = '';
let myTeam = null; // 'w' or 'b'
let isHost = false;
let roomCode = '';
let channel = null;
let gameState = null;
let hostState = null;

let selectedSquare = null;
let validMoves = [];
let lastMove = null; // {from, to}
let moveLog = []; // [{san, who}]

// ==================== INIT ====================
const connDot = document.getElementById('conn-dot');
const connText = document.getElementById('conn-text');
connDot.classList.add('ok');
connText.textContent = 'Connected';
document.getElementById('btn-create').disabled = false;
document.getElementById('btn-join').disabled = false;

// ==================== HELPERS ====================
function genCode() {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let r = '';
  for (let i = 0; i < 5; i++) r += c[Math.floor(Math.random() * c.length)];
  return r;
}

function assignSeat(players) {
  const slots = [
    { team: 'w', slot: 0 },
    { team: 'b', slot: 0 },
    { team: 'w', slot: 1 },
    { team: 'b', slot: 1 }
  ];
  const taken = players.map(p => `${p.team}-${p.slot}`);
  return slots.find(s => !taken.includes(`${s.team}-${s.slot}`));
}

function cleanState(hs) {
  return {
    code: hs.code,
    players: hs.players.map(p => ({ id: p.id, name: p.name, team: p.team, slot: p.slot })),
    fen: hs.chess.fen(),
    started: hs.started,
    moveLog: hs.moveLog || []
  };
}

function parseFEN(fen) {
  const rows = fen.split(' ')[0].split('/');
  const board = [];
  for (let r = 0; r < 8; r++) {
    board[r] = [];
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') {
        for (let i = 0; i < parseInt(ch); i++) board[r].push(null);
      } else {
        board[r].push({ color: ch === ch.toUpperCase() ? 'w' : 'b', type: ch.toLowerCase() });
      }
    }
  }
  return board;
}

function turn(fen) { return fen.split(' ')[1]; }

// ==================== HOST LOGIC ====================
function initHost() {
  hostState = {
    code: roomCode,
    players: [{ id: myId, name: myName, team: 'w', slot: 0 }],
    chess: new Chess(),
    started: false,
    moveLog: []
  };
}

function hostBroadcast() {
  const st = cleanState(hostState);
  channel.send({ type: 'broadcast', event: 'state', payload: st });
  gameState = st;
  moveLog = st.moveLog;
  if (gameState.started) showGame(); else updateWaiting(gameState);
}

function onHostEvent(evt, pl) {
  if (!hostState) return;
  const hs = hostState;

  if (evt === 'join') {
    if (hs.started || hs.players.length >= 4 || hs.players.find(p => p.id === pl.id)) return;
    const seat = assignSeat(hs.players);
    if (!seat) return;
    hs.players.push({ id: pl.id, name: pl.name, ...seat });
    hostBroadcast();
  }

  else if (evt === 'swap') {
    if (hs.started) return;
    const player = hs.players.find(p => p.id === pl.id);
    if (!player) return;
    const occ = hs.players.find(p => p.team === pl.targetTeam && p.slot === pl.targetSlot);
    if (occ && occ.id !== player.id) {
      const old = { team: player.team, slot: player.slot };
      player.team = occ.team; player.slot = occ.slot;
      occ.team = old.team; occ.slot = old.slot;
    } else if (!occ) {
      player.team = pl.targetTeam; player.slot = pl.targetSlot;
    }
    hostBroadcast();
  }

  else if (evt === 'start') {
    if (pl.id !== myId || hs.players.length < 2) return;
    hs.started = true;
    hs.chess = new Chess();
    hs.moveLog = [];
    hostBroadcast();
  }

  else if (evt === 'move') {
    if (!hs.started) return;
    const player = hs.players.find(p => p.id === pl.id);
    if (!player) return;
    const t = hs.chess.turn();
    if (player.team !== t) return; // not your team's turn
    const move = hs.chess.move({ from: pl.from, to: pl.to, promotion: pl.promotion || 'q' });
    if (!move) return;
    hs.moveLog.push({ san: move.san, who: player.name });
    hostBroadcast();
    if (hs.chess.game_over()) {
      let result = 'Draw!';
      if (hs.chess.in_checkmate()) {
        const winner = hs.chess.turn() === 'w' ? 'Black' : 'White';
        result = `${winner} team wins!`;
      } else if (hs.chess.in_stalemate()) {
        result = 'Stalemate!';
      }
      channel.send({ type: 'broadcast', event: 'gameover', payload: { result } });
      showToast(result);
    }
  }

  else if (evt === 'leave') {
    hs.players = hs.players.filter(p => p.id !== pl.id);
    hostBroadcast();
  }
}

// ==================== CHANNEL ====================
function setupChannel(code, asHost) {
  channel = sb.channel('bughouse-' + code, { config: { broadcast: { self: false } } });

  channel.on('broadcast', { event: 'state' }, ({ payload }) => {
    gameState = payload;
    moveLog = payload.moveLog || [];
    const me = gameState.players.find(p => p.id === myId);
    if (me) myTeam = me.team;
    if (gameState.started) showGame(); else updateWaiting(gameState);
  });

  channel.on('broadcast', { event: 'gameover' }, ({ payload }) => {
    showToast(payload.result);
    const el = document.getElementById('game-status');
    el.textContent = payload.result;
    el.style.color = 'var(--gold)';
  });

  if (asHost) {
    ['join', 'swap', 'start', 'move', 'leave'].forEach(e => {
      channel.on('broadcast', { event: e }, ({ payload }) => onHostEvent(e, payload));
    });
  }

  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED' && !asHost) {
      channel.send({ type: 'broadcast', event: 'join', payload: { id: myId, name: myName } });
    }
  });
}

function send(event, payload) {
  payload.id = myId;
  if (isHost) onHostEvent(event, payload);
  else channel.send({ type: 'broadcast', event, payload });
}

// ==================== LOBBY ====================
document.getElementById('btn-create').addEventListener('click', () => {
  const n = document.getElementById('player-name').value.trim();
  if (!n) return showToast('Enter your name');
  myName = n; isHost = true; roomCode = genCode(); myTeam = 'w';
  initHost();
  gameState = cleanState(hostState);
  setupChannel(roomCode, true);
  showWaiting();
});

document.getElementById('btn-join').addEventListener('click', () => {
  const n = document.getElementById('player-name').value.trim();
  const c = document.getElementById('room-code').value.trim().toUpperCase();
  if (!n) return showToast('Enter your name');
  if (!c) return showToast('Enter room code');
  myName = n; roomCode = c; isHost = false;

  const btn = document.getElementById('btn-join');
  btn.disabled = true; btn.textContent = 'Joining...';
  setupChannel(roomCode, false);

  const check = setInterval(() => {
    if (gameState && gameState.players.find(p => p.id === myId)) {
      clearInterval(check);
      btn.disabled = false; btn.textContent = 'Join Room';
      showWaiting();
    }
  }, 300);

  setTimeout(() => {
    clearInterval(check);
    if (!gameState || !gameState.players.find(p => p.id === myId)) {
      btn.disabled = false; btn.textContent = 'Join Room';
      showToast('Could not join - check code or ask host to recreate');
    }
  }, 10000);
});

document.getElementById('btn-start').addEventListener('click', () => {
  if (!isHost) return;
  if (hostState.players.length < 2) return showToast('Need at least 2 players');
  onHostEvent('start', { id: myId });
});

document.getElementById('player-name').addEventListener('keypress', e => {
  if (e.key === 'Enter') document.getElementById('btn-create').click();
});
document.getElementById('room-code').addEventListener('keypress', e => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});

// ==================== WAITING ROOM ====================
function showWaiting() {
  document.getElementById('lobby').classList.add('hidden');
  document.getElementById('waiting-room').classList.remove('hidden');
  document.getElementById('display-code').textContent = roomCode;
  if (gameState) updateWaiting(gameState);
}

function updateWaiting(state) {
  const slots = [
    { team: 'w', slot: 0, label: 'Player 1' },
    { team: 'w', slot: 1, label: 'Player 2' },
    { team: 'b', slot: 0, label: 'Player 1' },
    { team: 'b', slot: 1, label: 'Player 2' }
  ];

  const wDiv = document.getElementById('team-white-seats');
  const bDiv = document.getElementById('team-black-seats');
  wDiv.innerHTML = ''; bDiv.innerHTML = '';

  slots.forEach(s => {
    const player = state.players.find(p => p.team === s.team && p.slot === s.slot);
    const div = document.createElement('div');
    const isMe = player && player.id === myId;
    div.className = `seat ${player ? 'filled' : 'empty'} ${isMe ? 'my-seat' : ''}`;

    const lbl = document.createElement('span');
    lbl.textContent = player ? player.name : s.label + ' (open)';
    div.appendChild(lbl);

    if (!isMe) {
      const btn = document.createElement('button');
      btn.className = 'btn-swap';
      btn.textContent = player ? 'Swap' : 'Join';
      btn.addEventListener('click', () => send('swap', { targetTeam: s.team, targetSlot: s.slot }));
      div.appendChild(btn);
    }

    (s.team === 'w' ? wDiv : bDiv).appendChild(div);
  });

  document.getElementById('btn-start').style.display = isHost ? '' : 'none';
}

// ==================== GAME ====================
function showGame() {
  document.getElementById('waiting-room').classList.add('hidden');
  document.getElementById('game').classList.remove('hidden');
  document.getElementById('game-room-code').textContent = roomCode;
  render();
}

function render() {
  renderBoard();
  renderBars();
  renderMoves();
  renderStatus();
}

function renderBoard() {
  const container = document.getElementById('board');
  container.innerHTML = '';
  const fen = gameState.fen;
  const board = parseFEN(fen);
  const flip = myTeam === 'b';

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const row = flip ? 7 - r : r;
      const col = flip ? 7 - c : c;
      const file = String.fromCharCode(97 + col);
      const rank = 8 - row;
      const sq = file + rank;
      const isLight = (row + col) % 2 === 0;

      const el = document.createElement('div');
      el.className = `square ${isLight ? 'light' : 'dark'}`;

      if (selectedSquare === sq) el.classList.add('selected');
      if (lastMove && lastMove.from === sq) el.classList.add('last-from');
      if (lastMove && lastMove.to === sq) el.classList.add('last-to');

      if (validMoves.includes(sq)) {
        el.classList.add(board[row][col] ? 'valid-capture' : 'valid-move');
      }

      const piece = board[row][col];
      if (piece) el.textContent = P[piece.color + piece.type];

      el.addEventListener('click', () => onSquareClick(sq, piece, fen));
      container.appendChild(el);
    }
  }
}

function onSquareClick(sq, piece, fen) {
  const t = turn(fen);

  // Try to move to selected target
  if (selectedSquare) {
    if (selectedSquare === sq) {
      selectedSquare = null; validMoves = []; render(); return;
    }
    if (validMoves.includes(sq)) {
      let promo;
      const chess = new Chess(fen);
      const fromFile = selectedSquare.charCodeAt(0) - 97;
      const fromRow = 8 - parseInt(selectedSquare[1]);
      const brd = parseFEN(fen);
      const p = brd[fromRow][fromFile];
      const toRank = sq[1];
      if (p && p.type === 'p' && (toRank === '8' || toRank === '1'))
        promo = prompt('Promote to (q/r/b/n):', 'q') || 'q';

      lastMove = { from: selectedSquare, to: sq };
      send('move', { from: selectedSquare, to: sq, promotion: promo });
      selectedSquare = null; validMoves = [];
      render();
      return;
    }
  }

  // Select own team's piece
  if (piece && piece.color === myTeam && t === myTeam) {
    selectedSquare = sq;
    const chess = new Chess(fen);
    validMoves = chess.moves({ square: sq, verbose: true }).map(m => m.to);
    render();
  } else {
    selectedSquare = null; validMoves = [];
    render();
  }
}

function renderBars() {
  const t = turn(gameState.fen);
  const flip = myTeam === 'b';

  // Top bar = opponent, Bottom bar = my team
  const topTeam = flip ? 'w' : 'b';
  const botTeam = flip ? 'b' : 'w';

  renderBar('bar-top', topTeam, t);
  renderBar('bar-bottom', botTeam, t);
}

function renderBar(id, team, currentTurn) {
  const bar = document.getElementById(id);
  const players = gameState.players.filter(p => p.team === team);
  const isActive = currentTurn === team;
  const teamLabel = team === 'w' ? 'White' : 'Black';

  const namesDiv = document.createElement('div');
  namesDiv.className = 'names';
  players.forEach(p => {
    const tag = document.createElement('span');
    tag.className = `player-name-tag ${isActive ? 'active' : ''}`;
    tag.textContent = p.name;
    namesDiv.appendChild(tag);
  });
  if (!players.length) {
    const tag = document.createElement('span');
    tag.className = 'player-name-tag';
    tag.textContent = `${teamLabel} (no players)`;
    namesDiv.appendChild(tag);
  }

  const indicator = document.createElement('span');
  indicator.className = `turn-indicator ${isActive ? '' : 'waiting'}`;
  indicator.textContent = isActive ? 'PLAYING' : 'WAITING';

  bar.innerHTML = '';
  bar.appendChild(namesDiv);
  bar.appendChild(indicator);
}

function renderMoves() {
  const container = document.getElementById('move-list');
  container.innerHTML = '';
  for (let i = 0; i < moveLog.length; i += 2) {
    const num = Math.floor(i / 2) + 1;
    const numEl = document.createElement('span');
    numEl.className = 'move-num';
    numEl.textContent = num + '.';
    container.appendChild(numEl);

    for (let j = 0; j < 2; j++) {
      const idx = i + j;
      const entry = document.createElement('span');
      entry.className = 'move-entry';
      if (idx < moveLog.length) {
        entry.textContent = moveLog[idx].san;
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = moveLog[idx].who;
        entry.appendChild(who);
      }
      container.appendChild(entry);
    }
  }
  container.scrollTop = container.scrollHeight;
}

function renderStatus() {
  const el = document.getElementById('game-status');
  const t = turn(gameState.fen);
  if (t === myTeam) {
    el.textContent = 'Your turn';
    el.style.color = 'var(--gold)';
  } else {
    el.textContent = 'Opponent\'s turn';
    el.style.color = 'var(--text-dim)';
  }
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.add('hidden'), 3500);
}

window.addEventListener('beforeunload', () => {
  if (channel) { send('leave', {}); channel.unsubscribe(); }
});
