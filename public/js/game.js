const socket = io();

// Piece unicode map
const PIECES = {
  wp: '\u2659', wn: '\u2658', wb: '\u2657', wr: '\u2656', wq: '\u2655', wk: '\u2654',
  bp: '\u265F', bn: '\u265E', bb: '\u265D', br: '\u265C', bq: '\u265B', bk: '\u265A'
};

const PIECE_NAMES = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };

let myInfo = null;
let gameState = null;
let selectedSquare = null;
let selectedReserve = null;
let validMoves = [];
// Simple client-side chess state for move validation hints
let clientBoards = [null, null];

// DOM
const lobby = document.getElementById('lobby');
const waitingRoom = document.getElementById('waiting-room');
const gameDiv = document.getElementById('game');

// Lobby events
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

// Socket events
socket.on('room-created', ({ code, state }) => {
  myInfo = { name: document.getElementById('player-name').value.trim(), team: 0, board: 0, color: 'w' };
  gameState = state;
  showWaitingRoom(state);
});

socket.on('room-joined', ({ code, state, you }) => {
  myInfo = you;
  gameState = state;
  showWaitingRoom(state);
});

socket.on('player-joined', (state) => {
  gameState = state;
  updateWaitingRoom(state);
});

socket.on('player-left', (state) => {
  gameState = state;
  if (gameState.started) {
    renderGame();
  } else {
    updateWaitingRoom(state);
  }
});

socket.on('game-started', (state) => {
  gameState = state;
  initClientBoards(state);
  showGame();
});

socket.on('move-made', ({ board, move, fen, reserves, state }) => {
  gameState = state;
  initClientBoards(state);
  renderGame();
});

socket.on('game-over', ({ board, result }) => {
  document.getElementById('game-status').textContent = result;
  showToast(result);
});

socket.on('error-msg', (msg) => {
  showToast(msg);
});

function showWaitingRoom(state) {
  lobby.classList.add('hidden');
  waitingRoom.classList.remove('hidden');
  document.getElementById('display-code').textContent = state.code;
  updateWaitingRoom(state);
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
}

function initClientBoards(state) {
  // We'll just store FENs for display
  clientBoards = state.boards;
}

function showGame() {
  waitingRoom.classList.add('hidden');
  gameDiv.classList.remove('hidden');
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
  const turn = getTurn(fen);

  // Determine if we should flip the board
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

      const piece = board[row][col];
      if (piece) {
        sq.textContent = PIECES[piece.color + piece.type];
      }

      sq.addEventListener('click', () => onSquareClick(boardIdx, squareName, piece));
      container.appendChild(sq);
    }
  }
}

function onSquareClick(boardIdx, square, piece) {
  // If we have a reserve piece selected, try to drop it
  if (selectedReserve) {
    if (piece) {
      showToast('Square is occupied');
      return;
    }
    socket.emit('drop-piece', { board: boardIdx, piece: selectedReserve.piece, square });
    selectedReserve = null;
    selectedSquare = null;
    validMoves = [];
    renderGame();
    return;
  }

  // If we have a square selected, try to move
  if (selectedSquare && selectedSquare.board === boardIdx) {
    if (selectedSquare.square === square) {
      // Deselect
      selectedSquare = null;
      validMoves = [];
      renderGame();
      return;
    }

    if (validMoves.includes(square)) {
      // Check for promotion
      const fromRank = selectedSquare.square[1];
      const toRank = square[1];
      const fen = gameState.boards[boardIdx];
      const board = parseFEN(fen);
      const fromFile = selectedSquare.square.charCodeAt(0) - 97;
      const fromRow = 8 - parseInt(fromRank);
      const p = board[fromRow][fromFile];

      let promotion = undefined;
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
  // Simple approach: compute valid target squares client-side
  const fen = gameState.boards[boardIdx];
  const board = parseFEN(fen);
  const file = fromSquare.charCodeAt(0) - 97;
  const rank = 8 - parseInt(fromSquare[1]);
  const piece = board[rank][file];
  if (!piece) return [];

  // We'll use a basic approach - just highlight all squares and let server validate
  // For better UX we compute pseudo-legal moves
  const moves = [];
  const { type, color } = piece;

  const addIfValid = (r, c) => {
    if (r < 0 || r > 7 || c < 0 || c > 7) return false;
    const target = board[r][c];
    if (target && target.color === color) return false;
    moves.push(String.fromCharCode(97 + c) + (8 - r));
    return !target; // can continue if empty
  };

  if (type === 'p') {
    const dir = color === 'w' ? -1 : 1;
    const startRank = color === 'w' ? 6 : 1;
    // Forward
    if (!board[rank + dir]?.[file]) {
      moves.push(String.fromCharCode(97 + file) + (8 - (rank + dir)));
      if (rank === startRank && !board[rank + 2 * dir]?.[file]) {
        moves.push(String.fromCharCode(97 + file) + (8 - (rank + 2 * dir)));
      }
    }
    // Captures
    for (const dc of [-1, 1]) {
      const nr = rank + dir, nc = file + dc;
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const t = board[nr][nc];
        if (t && t.color !== color) {
          moves.push(String.fromCharCode(97 + nc) + (8 - nr));
        }
        // En passant detection via FEN
        const epSquare = fen.split(' ')[3];
        const sq = String.fromCharCode(97 + nc) + (8 - nr);
        if (epSquare === sq) moves.push(sq);
      }
    }
  } else if (type === 'n') {
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
      addIfValid(rank + dr, file + dc);
    }
  } else if (type === 'b') {
    for (const [dr, dc] of [[-1,-1],[-1,1],[1,-1],[1,1]]) {
      for (let i = 1; i < 8; i++) { if (!addIfValid(rank + dr*i, file + dc*i)) break; }
    }
  } else if (type === 'r') {
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      for (let i = 1; i < 8; i++) { if (!addIfValid(rank + dr*i, file + dc*i)) break; }
    }
  } else if (type === 'q') {
    for (const [dr, dc] of [[-1,-1],[-1,1],[1,-1],[1,1],[-1,0],[1,0],[0,-1],[0,1]]) {
      for (let i = 1; i < 8; i++) { if (!addIfValid(rank + dr*i, file + dc*i)) break; }
    }
  } else if (type === 'k') {
    for (const [dr, dc] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]) {
      addIfValid(rank + dr, file + dc);
    }
    // Castling hints
    if (color === 'w' && rank === 7 && file === 4) {
      if (fen.includes('K') && !board[7][5] && !board[7][6]) moves.push('g1');
      if (fen.includes('Q') && !board[7][3] && !board[7][2] && !board[7][1]) moves.push('c1');
    }
    if (color === 'b' && rank === 0 && file === 4) {
      if (fen.includes('k') && !board[0][5] && !board[0][6]) moves.push('g8');
      if (fen.includes('q') && !board[0][3] && !board[0][2] && !board[0][1]) moves.push('c8');
    }
  }

  return moves;
}

function renderReserves() {
  // Team 0 reserves shown on board 0 (bottom/white side) and board 1 (top/black side)
  // Team 1 reserves shown on board 0 (top/black side) and board 1 (bottom/white side)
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

  // Only show clickable if this is my team and my board
  const isMyReserve = myInfo && myInfo.team === team;

  pieces.forEach(piece => {
    if (reserves[piece] <= 0) return;
    const div = document.createElement('div');
    div.className = 'reserve-piece';
    if (selectedReserve && selectedReserve.team === team && selectedReserve.piece === piece) {
      div.classList.add('selected');
    }
    div.textContent = PIECES[displayColor + piece];

    if (reserves[piece] > 1) {
      const count = document.createElement('span');
      count.className = 'reserve-count';
      count.textContent = reserves[piece];
      div.appendChild(count);
    }

    if (isMyReserve) {
      div.addEventListener('click', () => {
        const turn = getTurn(gameState.boards[myInfo.board]);
        if (turn !== myInfo.color) {
          showToast('Not your turn');
          return;
        }
        selectedReserve = { team, piece };
        selectedSquare = null;
        validMoves = [];
        renderGame();
      });
    }

    container.appendChild(div);
  });

  if (container.children.length === 0) {
    container.innerHTML = '<span style="color:var(--text-dim);font-size:0.8rem;padding:4px;">No pieces</span>';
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
      el.textContent = player ? player.name : '(empty)';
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
    el.textContent = 'Waiting...';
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

// Enter key handling
document.getElementById('player-name').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-create').click();
});
document.getElementById('room-code').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});
