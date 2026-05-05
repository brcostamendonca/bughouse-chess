// ==================== BUGHOUSE CHESS - SUPABASE REALTIME ====================

const SUPABASE_URL = 'https://jcohldbypytilxhtxxjq.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Impjb2hsZGJ5cHl0aWx4aHR4eGpxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5OTk4NjksImV4cCI6MjA5MzU3NTg2OX0.sTqJAa9IQ1Wu7Fht_JiFJ3llaOCq22C3kFE3SFGM-dA';

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  realtime: { params: { eventsPerSecond: 20 } }
});

const PIECES_UNICODE = {
  wp: '\u2659', wn: '\u2658', wb: '\u2657', wr: '\u2656', wq: '\u2655', wk: '\u2654',
  bp: '\u265F', bn: '\u265E', bb: '\u265D', br: '\u265C', bq: '\u265B', bk: '\u265A'
};

const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ==================== STATE ====================
let myId = crypto.randomUUID();
let myName = '';
let myInfo = null;
let isHost = false;
let roomCode = '';
let channel = null;

// Host-only authoritative game state
let hostState = null;

// Client display state
let gameState = null;
let selectedSquare = null;
let selectedReserve = null;
let validMoves = [];

// ==================== CONNECTION ====================
const connStatus = document.getElementById('conn-status');
connStatus.textContent = 'Connected!';
connStatus.className = 'conn-status connected';
document.getElementById('btn-create').disabled = false;
document.getElementById('btn-join').disabled = false;

// ==================== ROOM MANAGEMENT ====================
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function getTeam(board, color) {
  if (board === 0 && color === 'w') return 0;
  if (board === 1 && color === 'b') return 0;
  return 1;
}

function assignSeat(players) {
  const seats = [
    { board: 0, color: 'w', team: 0 },
    { board: 1, color: 'b', team: 0 },
    { board: 0, color: 'b', team: 1 },
    { board: 1, color: 'w', team: 1 }
  ];
  const taken = players.map(p => `${p.board}-${p.color}`);
  return seats.find(s => !taken.includes(`${s.board}-${s.color}`));
}

function getCleanState(hs) {
  return {
    code: hs.code,
    players: hs.players.map(p => ({ id: p.id, name: p.name, team: p.team, board: p.board, color: p.color })),
    boards: hs.boards.map(c => c.fen()),
    reserves: JSON.parse(JSON.stringify(hs.reserves)),
    started: hs.started
  };
}

// ==================== HOST LOGIC ====================
function initHostState() {
  hostState = {
    code: roomCode,
    players: [{ id: myId, name: myName, team: 0, board: 0, color: 'w' }],
    boards: [new Chess(), new Chess()],
    reserves: { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } },
    started: false
  };
}

function hostBroadcastState() {
  const state = getCleanState(hostState);
  channel.send({ type: 'broadcast', event: 'state', payload: state });
  // Also update local
  gameState = state;
  if (gameState.started) showGame();
  else updateWaitingRoom(gameState);
}

function handleHostEvent(event, payload) {
  if (!hostState) return;

  if (event === 'join') {
    if (hostState.started) return;
    if (hostState.players.length >= 4) return;
    if (hostState.players.find(p => p.id === payload.id)) return;
    const seat = assignSeat(hostState.players);
    if (!seat) return;
    hostState.players.push({ id: payload.id, name: payload.name, ...seat });
    hostBroadcastState();
  }

  else if (event === 'swap') {
    const player = hostState.players.find(p => p.id === payload.id);
    if (!player || hostState.started) return;
    const occupant = hostState.players.find(p => p.board === payload.targetBoard && p.color === payload.targetColor);
    if (occupant && occupant.id !== player.id) {
      const old = { board: player.board, color: player.color, team: player.team };
      player.board = payload.targetBoard;
      player.color = payload.targetColor;
      player.team = getTeam(payload.targetBoard, payload.targetColor);
      occupant.board = old.board;
      occupant.color = old.color;
      occupant.team = old.team;
    } else if (!occupant) {
      player.board = payload.targetBoard;
      player.color = payload.targetColor;
      player.team = getTeam(payload.targetBoard, payload.targetColor);
    }
    hostBroadcastState();
  }

  else if (event === 'start') {
    if (payload.id !== myId) return; // only host can start
    if (hostState.players.length < 2) return;
    hostState.started = true;
    hostState.boards = [new Chess(), new Chess()];
    hostState.reserves = { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
    hostBroadcastState();
  }

  else if (event === 'move') {
    if (!hostState.started) return;
    const player = hostState.players.find(p => p.id === payload.id);
    if (!player) return;
    const { board, from, to, promotion } = payload;
    const chess = hostState.boards[board];
    if (chess.turn() !== player.color || player.board !== board) return;
    const move = chess.move({ from, to, promotion: promotion || 'q' });
    if (!move) return;
    if (move.captured) {
      const team = getTeam(board, player.color);
      hostState.reserves[team][move.captured]++;
    }
    hostBroadcastState();
    if (chess.game_over()) {
      let result = 'Draw!';
      if (chess.in_checkmate()) {
        const winColor = chess.turn() === 'w' ? 'b' : 'w';
        result = `Team ${getTeam(board, winColor) + 1} wins by checkmate!`;
      }
      channel.send({ type: 'broadcast', event: 'gameover', payload: { result } });
      showToast(result);
    }
  }

  else if (event === 'drop') {
    if (!hostState.started) return;
    const player = hostState.players.find(p => p.id === payload.id);
    if (!player) return;
    const { board, piece, square } = payload;
    const chess = hostState.boards[board];
    if (chess.turn() !== player.color || player.board !== board) return;
    const team = getTeam(board, player.color);
    if (!hostState.reserves[team][piece] || hostState.reserves[team][piece] <= 0) return;
    if (chess.get(square)) return;
    const rank = square[1];
    if (piece === 'p' && (rank === '1' || rank === '8')) return;
    chess.put({ type: piece, color: player.color }, square);
    const fen = chess.fen();
    const parts = fen.split(' ');
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-';
    chess.load(parts.join(' '));
    hostState.reserves[team][piece]--;
    hostBroadcastState();
  }

  else if (event === 'leave') {
    hostState.players = hostState.players.filter(p => p.id !== payload.id);
    hostBroadcastState();
  }
}

// ==================== CHANNEL SETUP ====================
function setupChannel(code, asHost) {
  channel = supabase.channel('bughouse-' + code, {
    config: { broadcast: { self: false } }
  });

  channel.on('broadcast', { event: 'state' }, ({ payload }) => {
    gameState = payload;
    // Update myInfo from state
    if (myInfo) {
      const me = gameState.players.find(p => p.id === myId);
      if (me) {
        myInfo.board = me.board;
        myInfo.color = me.color;
        myInfo.team = me.team;
      }
    }
    if (gameState.started) showGame();
    else updateWaitingRoom(gameState);
  });

  channel.on('broadcast', { event: 'gameover' }, ({ payload }) => {
    showToast(payload.result);
    document.getElementById('game-status').textContent = payload.result;
    document.getElementById('game-status').style.color = 'var(--accent)';
  });

  // Host listens for all action events
  if (asHost) {
    ['join', 'swap', 'start', 'move', 'drop', 'leave'].forEach(evt => {
      channel.on('broadcast', { event: evt }, ({ payload }) => {
        handleHostEvent(evt, payload);
      });
    });
  }

  channel.subscribe((status) => {
    console.log('Channel status:', status);
    if (status === 'SUBSCRIBED') {
      if (!asHost) {
        // Client: send join request
        channel.send({ type: 'broadcast', event: 'join', payload: { id: myId, name: myName } });
        // Wait for state update to confirm join
        setTimeout(() => {
          if (!myInfo) showToast('Waiting for host...');
        }, 3000);
        setTimeout(() => {
          if (!myInfo) showToast('Room may not exist or host left. Try again.');
        }, 8000);
      }
    } else if (status === 'CHANNEL_ERROR') {
      showToast('Connection error - try again');
    }
  });
}

// ==================== CREATE / JOIN ====================
function createRoom() {
  const name = document.getElementById('player-name').value.trim();
  if (!name) return showToast('Enter your name');
  myName = name;
  isHost = true;
  roomCode = generateCode();

  initHostState();
  myInfo = { id: myId, name, team: 0, board: 0, color: 'w' };
  gameState = getCleanState(hostState);

  setupChannel(roomCode, true);
  showWaitingRoom();
}

function joinRoom() {
  const name = document.getElementById('player-name').value.trim();
  const code = document.getElementById('room-code').value.trim().toUpperCase();
  if (!name) return showToast('Enter your name');
  if (!code) return showToast('Enter room code');
  myName = name;
  roomCode = code;
  isHost = false;

  // We'll set myInfo when we receive state from host
  myInfo = { id: myId, name };

  const joinBtn = document.getElementById('btn-join');
  joinBtn.disabled = true;
  joinBtn.textContent = 'Joining...';

  setupChannel(roomCode, false);

  // Listen for first state that includes us
  const checkJoined = setInterval(() => {
    if (gameState && gameState.players.find(p => p.id === myId)) {
      clearInterval(checkJoined);
      const me = gameState.players.find(p => p.id === myId);
      myInfo = { ...myInfo, board: me.board, color: me.color, team: me.team };
      joinBtn.disabled = false;
      joinBtn.textContent = 'Join Room';
      showWaitingRoom();
    }
  }, 300);

  setTimeout(() => {
    clearInterval(checkJoined);
    if (!gameState || !gameState.players.find(p => p.id === myId)) {
      joinBtn.disabled = false;
      joinBtn.textContent = 'Join Room';
    }
  }, 10000);
}

function startGame() {
  if (!isHost) return;
  if (hostState.players.length < 2) return showToast('Need at least 2 players');
  handleHostEvent('start', { id: myId });
}

// ==================== SEND ACTIONS ====================
function sendAction(event, payload) {
  payload.id = myId;
  if (isHost) {
    handleHostEvent(event, payload);
  } else {
    channel.send({ type: 'broadcast', event, payload });
  }
}

// ==================== UI ====================
function showWaitingRoom() {
  document.getElementById('lobby').classList.add('hidden');
  document.getElementById('waiting-room').classList.remove('hidden');
  document.getElementById('display-code').textContent = roomCode;
  if (gameState) updateWaitingRoom(gameState);
}

function updateWaitingRoom(state) {
  const seats = [
    { board: 0, color: 'w', team: 0, label: 'Board 1 - White' },
    { board: 1, color: 'b', team: 0, label: 'Board 2 - Black' },
    { board: 0, color: 'b', team: 1, label: 'Board 1 - Black' },
    { board: 1, color: 'w', team: 1, label: 'Board 2 - White' }
  ];

  const team0 = document.getElementById('team-0-seats');
  const team1 = document.getElementById('team-1-seats');
  team0.innerHTML = '';
  team1.innerHTML = '';

  seats.forEach(seat => {
    const player = state.players.find(p => p.board === seat.board && p.color === seat.color);
    const div = document.createElement('div');
    div.className = `seat ${player ? 'filled' : 'empty'}`;

    const label = document.createElement('span');
    label.textContent = player ? `${player.name} (${seat.label})` : `${seat.label} - waiting...`;
    div.appendChild(label);

    const isMe = myInfo && myInfo.board === seat.board && myInfo.color === seat.color;
    if (isMe) {
      div.classList.add('my-seat');
    } else {
      const btn = document.createElement('button');
      btn.className = 'btn-swap';
      btn.textContent = player ? 'Swap' : 'Take seat';
      btn.addEventListener('click', () => {
        sendAction('swap', { targetBoard: seat.board, targetColor: seat.color });
      });
      div.appendChild(btn);
    }

    if (seat.team === 0) team0.appendChild(div);
    else team1.appendChild(div);
  });

  document.getElementById('btn-start').style.display = isHost ? '' : 'none';
}

function showGame() {
  document.getElementById('waiting-room').classList.add('hidden');
  document.getElementById('game').classList.remove('hidden');
  document.getElementById('game-room-code').textContent = roomCode;
  renderGame();
}

function renderGame() {
  renderBoard(0);
  renderBoard(1);
  renderReserves();
  updatePlayerTags();
  updateStatus();
}

function parseFEN(fen) {
  const rows = fen.split(' ')[0].split('/');
  const board = [];
  for (let r = 0; r < 8; r++) {
    board[r] = [];
    for (let c = 0; c < rows[r].length; c++) {
      const ch = rows[r][c];
      if (ch >= '1' && ch <= '8') {
        for (let i = 0; i < parseInt(ch); i++) board[r].push(null);
      } else {
        const color = ch === ch.toUpperCase() ? 'w' : 'b';
        const type = ch.toLowerCase();
        board[r].push({ color, type });
      }
    }
  }
  return board;
}

function getTurn(fen) { return fen.split(' ')[1]; }

function renderBoard(boardIdx) {
  const container = document.getElementById(`board-${boardIdx}`);
  container.innerHTML = '';
  const fen = gameState.boards[boardIdx];
  const board = parseFEN(fen);
  const flip = myInfo && myInfo.board === boardIdx && myInfo.color === 'b';

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const row = flip ? 7 - r : r;
      const col = flip ? 7 - c : c;
      const sq = document.createElement('div');
      const file = String.fromCharCode(97 + col);
      const rank = 8 - row;
      const squareName = file + rank;
      const isLight = (row + col) % 2 === 0;

      sq.className = `square ${isLight ? 'light' : 'dark'}`;

      if (selectedSquare && selectedSquare.board === boardIdx && selectedSquare.square === squareName)
        sq.classList.add('selected');

      if (validMoves.includes(squareName)) {
        sq.classList.add(board[row][col] ? 'valid-capture' : 'valid-move');
      }

      if (selectedReserve && myInfo && myInfo.board === boardIdx && !board[row][col]) {
        const rk = squareName[1];
        if (!(selectedReserve.piece === 'p' && (rk === '1' || rk === '8')))
          sq.classList.add('valid-move');
      }

      const piece = board[row][col];
      if (piece) sq.textContent = PIECES_UNICODE[piece.color + piece.type];

      sq.addEventListener('click', () => onSquareClick(boardIdx, squareName, piece));
      container.appendChild(sq);
    }
  }
}

function onSquareClick(boardIdx, square, piece) {
  if (selectedReserve) {
    if (piece) return showToast('Square is occupied');
    if (myInfo.board !== boardIdx) return showToast('Not your board');
    sendAction('drop', { board: boardIdx, piece: selectedReserve.piece, square });
    selectedReserve = null; selectedSquare = null; validMoves = [];
    renderGame();
    return;
  }

  if (selectedSquare && selectedSquare.board === boardIdx) {
    if (selectedSquare.square === square) {
      selectedSquare = null; validMoves = [];
      renderGame();
      return;
    }
    if (validMoves.includes(square)) {
      let promotion;
      const fen = gameState.boards[boardIdx];
      const brd = parseFEN(fen);
      const fromFile = selectedSquare.square.charCodeAt(0) - 97;
      const fromRow = 8 - parseInt(selectedSquare.square[1]);
      const p = brd[fromRow][fromFile];
      const toRank = square[1];
      if (p && p.type === 'p' && (toRank === '8' || toRank === '1'))
        promotion = prompt('Promote to (q/r/b/n):', 'q') || 'q';
      sendAction('move', { board: boardIdx, from: selectedSquare.square, to: square, promotion });
      selectedSquare = null; validMoves = [];
      renderGame();
      return;
    }
  }

  if (piece && myInfo && myInfo.board === boardIdx && piece.color === myInfo.color) {
    if (getTurn(gameState.boards[boardIdx]) !== myInfo.color) return showToast('Not your turn');
    selectedSquare = { board: boardIdx, square };
    selectedReserve = null;
    validMoves = getValidMoves(boardIdx, square);
    renderGame();
  } else {
    selectedSquare = null; validMoves = [];
    renderGame();
  }
}

function getValidMoves(boardIdx, fromSquare) {
  const chess = new Chess(gameState.boards[boardIdx]);
  return chess.moves({ square: fromSquare, verbose: true }).map(m => m.to);
}

function renderReserves() {
  renderReserveRow('reserves-team0-board0', 0, 'w');
  renderReserveRow('reserves-team1-board0', 1, 'b');
  renderReserveRow('reserves-team0-board1', 0, 'b');
  renderReserveRow('reserves-team1-board1', 1, 'w');
}

function renderReserveRow(elementId, team, displayColor) {
  const container = document.getElementById(elementId);
  container.innerHTML = '';
  const reserves = gameState.reserves[team];
  const isMyReserve = myInfo && myInfo.team === team;

  ['q', 'r', 'b', 'n', 'p'].forEach(piece => {
    if (reserves[piece] <= 0) return;
    for (let i = 0; i < reserves[piece]; i++) {
      const div = document.createElement('div');
      div.className = 'reserve-piece';
      if (selectedReserve && selectedReserve.team === team && selectedReserve.piece === piece)
        div.classList.add('selected');
      div.textContent = PIECES_UNICODE[displayColor + piece];
      if (isMyReserve) {
        div.addEventListener('click', () => {
          if (getTurn(gameState.boards[myInfo.board]) !== myInfo.color) return showToast('Not your turn');
          selectedReserve = selectedReserve?.piece === piece ? null : { team, piece };
          selectedSquare = null; validMoves = [];
          renderGame();
        });
      }
      container.appendChild(div);
    }
  });

  if (!container.children.length)
    container.innerHTML = '<span style="color:var(--text-dim);font-size:0.8rem;padding:4px;">No reserves</span>';
}

function updatePlayerTags() {
  for (let b = 0; b < 2; b++) {
    for (const c of ['white', 'black']) {
      const el = document.getElementById(`board${b}-${c}`);
      const color = c === 'white' ? 'w' : 'b';
      const player = gameState.players.find(p => p.board === b && p.color === color);
      const turn = getTurn(gameState.boards[b]);
      el.textContent = player ? player.name : '(waiting)';
      el.className = 'player-tag';
      if (player && turn === color) el.classList.add('active');
    }
  }
}

function updateStatus() {
  const el = document.getElementById('game-status');
  if (!myInfo || !myInfo.board === undefined) return;
  const turn = getTurn(gameState.boards[myInfo.board]);
  if (turn === myInfo.color) {
    el.textContent = 'Your turn!';
    el.style.color = 'var(--accent)';
  } else {
    el.textContent = 'Waiting for opponent...';
    el.style.color = 'var(--text-dim)';
  }
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.add('hidden'), 3000);
}

// ==================== EVENT LISTENERS ====================
document.getElementById('btn-create').addEventListener('click', createRoom);
document.getElementById('btn-join').addEventListener('click', joinRoom);
document.getElementById('btn-start').addEventListener('click', startGame);
document.getElementById('player-name').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-create').click();
});
document.getElementById('room-code').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});

// Cleanup on close
window.addEventListener('beforeunload', () => {
  if (channel) {
    sendAction('leave', {});
    channel.unsubscribe();
  }
});
