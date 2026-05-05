// ==================== BUGHOUSE CHESS - P2P ====================
// Uses PeerJS for peer-to-peer multiplayer (no server needed)
// One player is the "host" who manages game state

const PIECES_UNICODE = {
  wp: '\u2659', wn: '\u2658', wb: '\u2657', wr: '\u2656', wq: '\u2655', wk: '\u2654',
  bp: '\u265F', bn: '\u265E', bb: '\u265D', br: '\u265C', bq: '\u265B', bk: '\u265A'
};

const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ==================== STATE ====================
let peer = null;
let connections = []; // host keeps all connections
let hostConn = null;  // client keeps connection to host
let isHost = false;
let roomCode = '';
let myName = '';
let myInfo = null; // {name, team, board, color}

let gameState = {
  players: [],
  boards: [STARTING_FEN, STARTING_FEN],
  reserves: { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } },
  started: false
};

let selectedSquare = null;
let selectedReserve = null;
let validMoves = [];

// ==================== PEER SETUP ====================
function createPeer(id) {
  return new Promise((resolve, reject) => {
    const p = new Peer(id, { debug: 0 });
    p.on('open', () => resolve(p));
    p.on('error', (err) => {
      if (err.type === 'unavailable-id') reject(new Error('Room code already in use'));
      else reject(err);
    });
  });
}

// ==================== HOST LOGIC ====================
async function createRoom() {
  const name = document.getElementById('player-name').value.trim();
  if (!name) return showToast('Enter your name');
  myName = name;

  roomCode = generateCode();
  try {
    peer = await createPeer('bughouse-' + roomCode);
  } catch (e) {
    return showToast(e.message);
  }

  isHost = true;
  myInfo = { name, team: 0, board: 0, color: 'w' };
  gameState.players = [myInfo];

  peer.on('connection', (conn) => {
    conn.on('open', () => {
      connections.push(conn);
      conn.on('data', (data) => handleHostMessage(conn, data));
      conn.on('close', () => {
        connections = connections.filter(c => c !== conn);
        gameState.players = gameState.players.filter(p => p._connId !== conn.peer);
        broadcastState();
      });
    });
  });

  showWaitingRoom();
}

function handleHostMessage(conn, msg) {
  if (msg.type === 'join') {
    if (gameState.players.length >= 4) {
      conn.send({ type: 'error', msg: 'Room is full' });
      return;
    }
    if (gameState.started) {
      conn.send({ type: 'error', msg: 'Game already started' });
      return;
    }
    const seat = assignSeat();
    if (!seat) {
      conn.send({ type: 'error', msg: 'No seats available' });
      return;
    }
    const playerInfo = { name: msg.name, ...seat, _connId: conn.peer };
    gameState.players.push(playerInfo);
    conn.send({ type: 'joined', info: { name: msg.name, ...seat }, state: getCleanState() });
    broadcastState();
  } else if (msg.type === 'move') {
    handleMove(msg, conn);
  } else if (msg.type === 'drop') {
    handleDrop(msg, conn);
  }
}

function assignSeat() {
  const seats = [
    { board: 0, color: 'w', team: 0 },
    { board: 1, color: 'b', team: 0 },
    { board: 0, color: 'b', team: 1 },
    { board: 1, color: 'w', team: 1 }
  ];
  const taken = gameState.players.map(p => `${p.board}-${p.color}`);
  return seats.find(s => !taken.includes(`${s.board}-${s.color}`));
}

function getTeam(board, color) {
  if (board === 0 && color === 'w') return 0;
  if (board === 1 && color === 'b') return 0;
  return 1;
}

function handleMove(msg, conn) {
  const { board, from, to, promotion } = msg;
  const chess = new Chess(gameState.boards[board]);

  // Verify it's the correct player's turn
  const player = findPlayerByConn(conn);
  if (!player || player.board !== board || chess.turn() !== player.color) return;

  const move = chess.move({ from, to, promotion: promotion || 'q' });
  if (!move) {
    conn.send({ type: 'error', msg: 'Invalid move' });
    return;
  }

  if (move.captured) {
    const team = getTeam(board, player.color);
    const piece = move.captured;
    gameState.reserves[team][piece]++;
  }

  gameState.boards[board] = chess.fen();
  broadcastState();

  if (chess.game_over()) {
    let result = 'Draw!';
    if (chess.in_checkmate()) {
      const winningColor = chess.turn() === 'w' ? 'b' : 'w';
      const winningTeam = getTeam(board, winningColor);
      result = `Team ${winningTeam + 1} wins by checkmate!`;
    }
    broadcast({ type: 'game-over', result });
  }
}

function handleDrop(msg, conn) {
  const { board, piece, square } = msg;
  const chess = new Chess(gameState.boards[board]);

  const player = findPlayerByConn(conn);
  if (!player || player.board !== board || chess.turn() !== player.color) return;

  const team = getTeam(board, player.color);
  if (!gameState.reserves[team][piece] || gameState.reserves[team][piece] <= 0) {
    conn.send({ type: 'error', msg: 'No such piece in reserve' });
    return;
  }

  if (chess.get(square)) {
    conn.send({ type: 'error', msg: 'Square occupied' });
    return;
  }

  const rank = square[1];
  if (piece === 'p' && (rank === '1' || rank === '8')) {
    conn.send({ type: 'error', msg: 'Cannot drop pawn on first/last rank' });
    return;
  }

  chess.put({ type: piece, color: player.color }, square);
  const fen = chess.fen();
  const parts = fen.split(' ');
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  gameState.boards[board] = parts.join(' ');
  gameState.reserves[team][piece]--;
  broadcastState();
}

function findPlayerByConn(conn) {
  if (conn === 'host') return myInfo;
  return gameState.players.find(p => p._connId === conn.peer);
}

function broadcastState() {
  const state = getCleanState();
  connections.forEach(c => c.send({ type: 'state', state }));
  // Update local display
  updateLocalState(state);
}

function broadcast(msg) {
  connections.forEach(c => c.send(msg));
  if (msg.type === 'game-over') showToast(msg.result);
}

function getCleanState() {
  return {
    players: gameState.players.map(p => ({ name: p.name, team: p.team, board: p.board, color: p.color })),
    boards: [...gameState.boards],
    reserves: JSON.parse(JSON.stringify(gameState.reserves)),
    started: gameState.started
  };
}

// ==================== CLIENT LOGIC ====================
async function joinRoom() {
  const name = document.getElementById('player-name').value.trim();
  const code = document.getElementById('room-code').value.trim().toUpperCase();
  if (!name) return showToast('Enter your name');
  if (!code) return showToast('Enter room code');
  myName = name;
  roomCode = code;

  try {
    peer = await createPeer('bughouse-' + code + '-' + Math.random().toString(36).substr(2, 4));
  } catch (e) {
    return showToast('Connection error');
  }

  hostConn = peer.connect('bughouse-' + code, { reliable: true });

  hostConn.on('open', () => {
    hostConn.send({ type: 'join', name });
  });

  hostConn.on('data', (data) => {
    if (data.type === 'joined') {
      myInfo = data.info;
      updateLocalState(data.state);
      showWaitingRoom();
    } else if (data.type === 'state') {
      updateLocalState(data.state);
    } else if (data.type === 'game-over') {
      showToast(data.result);
    } else if (data.type === 'error') {
      showToast(data.msg);
    }
  });

  hostConn.on('close', () => showToast('Disconnected from host'));
  hostConn.on('error', () => showToast('Connection failed'));

  setTimeout(() => {
    if (!myInfo) showToast('Could not connect - check room code');
  }, 5000);
}

// ==================== SHARED LOGIC ====================
function updateLocalState(state) {
  gameState = { ...gameState, ...state };
  if (gameState.started) {
    showGame();
  } else {
    updateWaitingRoom(state);
  }
}

function sendMove(board, from, to, promotion) {
  if (isHost) {
    handleMove({ board, from, to, promotion }, 'host');
  } else {
    hostConn.send({ type: 'move', board, from, to, promotion });
  }
}

function sendDrop(board, piece, square) {
  if (isHost) {
    handleDrop({ board, piece, square }, 'host');
  } else {
    hostConn.send({ type: 'drop', board, piece, square });
  }
}

function startGame() {
  if (!isHost) return;
  if (gameState.players.length < 2) return showToast('Need at least 2 players');
  gameState.started = true;
  gameState.boards = [STARTING_FEN, STARTING_FEN];
  gameState.reserves = { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  broadcastState();
  showGame();
}

// ==================== UI ====================
function showWaitingRoom() {
  document.getElementById('lobby').classList.add('hidden');
  document.getElementById('waiting-room').classList.remove('hidden');
  document.getElementById('display-code').textContent = roomCode;
  updateWaitingRoom(getCleanState());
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
    div.textContent = player ? `${player.name} (${seat.label})` : `${seat.label} - waiting...`;
    if (seat.team === 0) team0.appendChild(div);
    else team1.appendChild(div);
  });

  // Only host can start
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

function getTurn(fen) {
  return fen.split(' ')[1];
}

function renderBoard(boardIdx) {
  const container = document.getElementById(`board-${boardIdx}`);
  container.innerHTML = '';
  const fen = gameState.boards[boardIdx];
  const board = parseFEN(fen);
  const turn = getTurn(fen);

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
      sq.dataset.square = squareName;
      sq.dataset.board = boardIdx;

      if (selectedSquare && selectedSquare.board === boardIdx && selectedSquare.square === squareName) {
        sq.classList.add('selected');
      }

      if (validMoves.includes(squareName)) {
        const piece = board[row][col];
        sq.classList.add(piece ? 'valid-capture' : 'valid-move');
      }

      // Highlight for drop mode
      if (selectedReserve && myInfo && myInfo.board === boardIdx && !board[row][col]) {
        const rank = squareName[1];
        if (!(selectedReserve.piece === 'p' && (rank === '1' || rank === '8'))) {
          sq.classList.add('valid-move');
        }
      }

      const piece = board[row][col];
      if (piece) {
        sq.textContent = PIECES_UNICODE[piece.color + piece.type];
      }

      sq.addEventListener('click', () => onSquareClick(boardIdx, squareName, piece));
      container.appendChild(sq);
    }
  }
}

function onSquareClick(boardIdx, square, piece) {
  // Drop reserve piece
  if (selectedReserve) {
    if (piece) {
      showToast('Square is occupied');
      return;
    }
    if (myInfo.board !== boardIdx) {
      showToast('Not your board');
      return;
    }
    sendDrop(boardIdx, selectedReserve.piece, square);
    selectedReserve = null;
    selectedSquare = null;
    validMoves = [];
    renderGame();
    return;
  }

  // Move to selected target
  if (selectedSquare && selectedSquare.board === boardIdx) {
    if (selectedSquare.square === square) {
      selectedSquare = null;
      validMoves = [];
      renderGame();
      return;
    }

    if (validMoves.includes(square)) {
      let promotion = undefined;
      const fromRank = selectedSquare.square[1];
      const fen = gameState.boards[boardIdx];
      const brd = parseFEN(fen);
      const fromFile = selectedSquare.square.charCodeAt(0) - 97;
      const fromRow = 8 - parseInt(fromRank);
      const p = brd[fromRow][fromFile];

      const toRank = square[1];
      if (p && p.type === 'p' && (toRank === '8' || toRank === '1')) {
        promotion = prompt('Promote to (q/r/b/n):', 'q') || 'q';
      }

      sendMove(boardIdx, selectedSquare.square, square, promotion);
      selectedSquare = null;
      validMoves = [];
      renderGame();
      return;
    }
  }

  // Select a piece
  if (piece && myInfo && myInfo.board === boardIdx && piece.color === myInfo.color) {
    const turn = getTurn(gameState.boards[boardIdx]);
    if (turn !== myInfo.color) {
      showToast('Not your turn');
      return;
    }
    selectedSquare = { board: boardIdx, square };
    selectedReserve = null;
    validMoves = getValidMoves(boardIdx, square);
    renderGame();
  } else {
    selectedSquare = null;
    validMoves = [];
    renderGame();
  }
}

function getValidMoves(boardIdx, fromSquare) {
  const fen = gameState.boards[boardIdx];
  const chess = new Chess(fen);
  const moves = chess.moves({ square: fromSquare, verbose: true });
  return moves.map(m => m.to);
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
  const pieces = ['q', 'r', 'b', 'n', 'p'];

  const isMyReserve = myInfo && myInfo.team === team;

  pieces.forEach(piece => {
    if (reserves[piece] <= 0) return;
    for (let i = 0; i < reserves[piece]; i++) {
      const div = document.createElement('div');
      div.className = 'reserve-piece';
      if (selectedReserve && selectedReserve.team === team && selectedReserve.piece === piece) {
        div.classList.add('selected');
      }
      div.textContent = PIECES_UNICODE[displayColor + piece];

      if (isMyReserve) {
        div.addEventListener('click', () => {
          const turn = getTurn(gameState.boards[myInfo.board]);
          if (turn !== myInfo.color) {
            showToast('Not your turn');
            return;
          }
          if (selectedReserve && selectedReserve.piece === piece) {
            selectedReserve = null;
          } else {
            selectedReserve = { team, piece };
          }
          selectedSquare = null;
          validMoves = [];
          renderGame();
        });
      }

      container.appendChild(div);
    }
  });

  if (container.children.length === 0) {
    container.innerHTML = '<span style="color:var(--text-dim);font-size:0.8rem;padding:4px;">No reserves</span>';
  }
}

function updatePlayerTags() {
  const players = gameState.players;
  for (let b = 0; b < 2; b++) {
    for (const c of ['white', 'black']) {
      const el = document.getElementById(`board${b}-${c}`);
      const color = c === 'white' ? 'w' : 'b';
      const player = players.find(p => p.board === b && p.color === color);
      const turn = getTurn(gameState.boards[b]);
      el.textContent = player ? player.name : '(waiting)';
      el.className = 'player-tag';
      if (player && turn === color) el.classList.add('active');
    }
  }
}

function updateStatus() {
  const el = document.getElementById('game-status');
  if (!myInfo) return;
  const turn = getTurn(gameState.boards[myInfo.board]);
  if (turn === myInfo.color) {
    el.textContent = 'Your turn!';
    el.style.color = 'var(--accent)';
  } else {
    el.textContent = 'Waiting for opponent...';
    el.style.color = 'var(--text-dim)';
  }
}

// ==================== UTILS ====================
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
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
