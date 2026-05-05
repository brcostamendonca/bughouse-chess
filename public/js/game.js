// ==================== BUGHOUSE CHESS - SOCKET.IO CLIENT ====================

const PIECES_UNICODE = {
  wp: '\u2659', wn: '\u2658', wb: '\u2657', wr: '\u2656', wq: '\u2655', wk: '\u2654',
  bp: '\u265F', bn: '\u265E', bb: '\u265D', br: '\u265C', bq: '\u265B', bk: '\u265A'
};

// ==================== STATE ====================
let myInfo = null;
let gameState = null;
let selectedSquare = null;
let selectedReserve = null;
let validMoves = [];
let isHost = false;

// ==================== SOCKET CONNECTION ====================
const socket = io(SERVER_URL, {
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: 10,
  reconnectionDelay: 1000
});

socket.on('connect', () => {
  console.log('Connected to server');
  document.getElementById('conn-status').textContent = 'Connected!';
  document.getElementById('conn-status').className = 'conn-status connected';
  document.getElementById('btn-create').disabled = false;
  document.getElementById('btn-join').disabled = false;
});

socket.on('disconnect', () => {
  document.getElementById('conn-status').textContent = 'Disconnected - reconnecting...';
  document.getElementById('conn-status').className = 'conn-status';
  showToast('Disconnected from server');
});

socket.on('connect_error', (err) => {
  console.error('Connection error:', err);
  document.getElementById('conn-status').textContent = 'Cannot reach server - retrying...';
  document.getElementById('conn-status').className = 'conn-status error';
});

// ==================== SERVER EVENTS ====================
socket.on('room-created', ({ code, state, you }) => {
  myInfo = you;
  gameState = state;
  isHost = true;
  showWaitingRoom();
});

socket.on('room-joined', ({ code, state, you }) => {
  myInfo = you;
  gameState = state;
  showWaitingRoom();
});

socket.on('state-update', (state) => {
  gameState = state;
  if (gameState.started) {
    showGame();
  } else {
    updateWaitingRoom(state);
  }
});

socket.on('seat-updated', ({ board, color, team }) => {
  myInfo.board = board;
  myInfo.color = color;
  myInfo.team = team;
});

socket.on('game-started', (state) => {
  gameState = state;
  showGame();
});

socket.on('game-over', ({ result }) => {
  document.getElementById('game-status').textContent = result;
  document.getElementById('game-status').style.color = 'var(--accent)';
  showToast(result);
});

socket.on('player-left', (name) => {
  showToast(name + ' left the game');
});

socket.on('error-msg', (msg) => {
  showToast(msg);
});

// ==================== LOBBY ====================
document.getElementById('btn-create').addEventListener('click', () => {
  const name = document.getElementById('player-name').value.trim();
  if (!name) return showToast('Enter your name');
  socket.emit('create-room', name);
});

document.getElementById('btn-join').addEventListener('click', () => {
  const name = document.getElementById('player-name').value.trim();
  const code = document.getElementById('room-code').value.trim();
  if (!name) return showToast('Enter your name');
  if (!code) return showToast('Enter room code');
  socket.emit('join-room', { code, name });
});

document.getElementById('btn-start').addEventListener('click', () => {
  socket.emit('start-game');
});

document.getElementById('player-name').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-create').click();
});
document.getElementById('room-code').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});

// ==================== WAITING ROOM ====================
function showWaitingRoom() {
  document.getElementById('lobby').classList.add('hidden');
  document.getElementById('waiting-room').classList.remove('hidden');
  document.getElementById('display-code').textContent = gameState.code;
  updateWaitingRoom(gameState);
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
        socket.emit('swap-seat', { targetBoard: seat.board, targetColor: seat.color });
      });
      div.appendChild(btn);
    }

    if (seat.team === 0) team0.appendChild(div);
    else team1.appendChild(div);
  });

  document.getElementById('btn-start').style.display = isHost ? '' : 'none';
}

// ==================== GAME ====================
function showGame() {
  document.getElementById('waiting-room').classList.add('hidden');
  document.getElementById('game').classList.remove('hidden');
  document.getElementById('game-room-code').textContent = gameState.code;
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

      if (selectedSquare && selectedSquare.board === boardIdx && selectedSquare.square === squareName) {
        sq.classList.add('selected');
      }

      if (validMoves.includes(squareName)) {
        const piece = board[row][col];
        sq.classList.add(piece ? 'valid-capture' : 'valid-move');
      }

      if (selectedReserve && myInfo && myInfo.board === boardIdx && !board[row][col]) {
        const r = squareName[1];
        if (!(selectedReserve.piece === 'p' && (r === '1' || r === '8'))) {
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
  if (selectedReserve) {
    if (piece) {
      showToast('Square is occupied');
      return;
    }
    if (myInfo.board !== boardIdx) {
      showToast('Not your board');
      return;
    }
    socket.emit('drop-piece', { board: boardIdx, piece: selectedReserve.piece, square });
    selectedReserve = null;
    selectedSquare = null;
    validMoves = [];
    renderGame();
    return;
  }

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

      socket.emit('move', { board: boardIdx, from: selectedSquare.square, to: square, promotion });
      selectedSquare = null;
      validMoves = [];
      renderGame();
      return;
    }
  }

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

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.add('hidden'), 3000);
}
