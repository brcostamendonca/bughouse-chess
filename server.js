const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function createRoom(code) {
  return {
    code,
    players: [], // [{id, name, team, board, color}]
    boards: [new Chess(), new Chess()],
    reserves: {
      // team 0 = board0-white + board1-black, team 1 = board0-black + board1-white
      0: { p: 0, n: 0, b: 0, r: 0, q: 0 },
      1: { p: 0, n: 0, b: 0, r: 0, q: 0 }
    },
    started: false,
    moves: [[], []]
  };
}

function getTeam(board, color) {
  // Team 0: board0-white, board1-black
  // Team 1: board0-black, board1-white
  if (board === 0 && color === 'w') return 0;
  if (board === 1 && color === 'b') return 0;
  return 1;
}

function getRoomState(room) {
  return {
    code: room.code,
    players: room.players.map(p => ({ name: p.name, team: p.team, board: p.board, color: p.color })),
    boards: [room.boards[0].fen(), room.boards[1].fen()],
    reserves: room.reserves,
    started: room.started,
    moves: room.moves
  };
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let playerInfo = null;

  socket.on('create-room', (name) => {
    const code = generateRoomCode();
    const room = createRoom(code);
    rooms.set(code, room);
    currentRoom = code;
    playerInfo = { id: socket.id, name, team: 0, board: 0, color: 'w' };
    room.players.push(playerInfo);
    socket.join(code);
    socket.emit('room-created', { code, state: getRoomState(room) });
  });

  socket.on('join-room', ({ code, name }) => {
    code = code.toUpperCase();
    const room = rooms.get(code);
    if (!room) return socket.emit('error-msg', 'Room not found');
    if (room.players.length >= 4) return socket.emit('error-msg', 'Room is full');
    if (room.started) return socket.emit('error-msg', 'Game already in progress');

    // Auto-assign seat
    const taken = room.players.map(p => `${p.board}-${p.color}`);
    const seats = [
      { board: 0, color: 'w', team: 0 },
      { board: 1, color: 'b', team: 0 },
      { board: 0, color: 'b', team: 1 },
      { board: 1, color: 'w', team: 1 }
    ];
    const available = seats.find(s => !taken.includes(`${s.board}-${s.color}`));
    if (!available) return socket.emit('error-msg', 'No seats available');

    currentRoom = code;
    playerInfo = { id: socket.id, name, ...available };
    room.players.push(playerInfo);
    socket.join(code);
    socket.emit('room-joined', { code, state: getRoomState(room), you: playerInfo });
    io.to(code).emit('player-joined', getRoomState(room));
  });

  socket.on('start-game', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room || room.players.length < 2) return socket.emit('error-msg', 'Need at least 2 players');
    room.started = true;
    room.boards = [new Chess(), new Chess()];
    room.reserves = { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
    room.moves = [[], []];
    io.to(currentRoom).emit('game-started', getRoomState(room));
  });

  socket.on('move', ({ board, from, to, promotion }) => {
    if (!currentRoom || !playerInfo) return;
    const room = rooms.get(currentRoom);
    if (!room || !room.started) return;

    const chess = room.boards[board];
    if (chess.turn() !== playerInfo.color) return socket.emit('error-msg', 'Not your turn');
    if (playerInfo.board !== board) return socket.emit('error-msg', 'Not your board');

    // Check if this is a capture
    const targetSquare = chess.get(to);
    const move = chess.move({ from, to, promotion: promotion || 'q' });
    if (!move) return socket.emit('error-msg', 'Invalid move');

    // If capture, add piece to partner's reserves
    if (move.captured) {
      const team = getTeam(board, playerInfo.color);
      // Captured piece goes to the capturing team's reserve
      const piece = move.captured === 'p' ? 'p' : move.captured;
      room.reserves[team][piece]++;
    }

    room.moves[board].push(move.san);
    io.to(currentRoom).emit('move-made', {
      board,
      move: move.san,
      fen: chess.fen(),
      reserves: room.reserves,
      state: getRoomState(room)
    });

    // Check for game over
    if (chess.isGameOver()) {
      let result = 'draw';
      if (chess.isCheckmate()) {
        const winningColor = chess.turn() === 'w' ? 'b' : 'w';
        const winningTeam = getTeam(board, winningColor);
        result = `Team ${winningTeam + 1} wins!`;
      }
      io.to(currentRoom).emit('game-over', { board, result });
    }
  });

  socket.on('drop-piece', ({ board, piece, square }) => {
    if (!currentRoom || !playerInfo) return;
    const room = rooms.get(currentRoom);
    if (!room || !room.started) return;

    const chess = room.boards[board];
    if (chess.turn() !== playerInfo.color) return socket.emit('error-msg', 'Not your turn');
    if (playerInfo.board !== board) return socket.emit('error-msg', 'Not your board');

    const team = getTeam(board, playerInfo.color);
    if (!room.reserves[team][piece] || room.reserves[team][piece] <= 0) {
      return socket.emit('error-msg', 'No such piece in reserve');
    }

    // Validate drop: can't drop on occupied square
    if (chess.get(square)) return socket.emit('error-msg', 'Square is occupied');
    // Can't drop pawns on 1st or 8th rank
    const rank = square[1];
    if (piece === 'p' && (rank === '1' || rank === '8')) {
      return socket.emit('error-msg', 'Cannot drop pawn on first or last rank');
    }

    // Perform the drop by modifying FEN
    const color = playerInfo.color;
    chess.put({ type: piece, color }, square);

    // Swap turn manually since put() doesn't change turn
    const fen = chess.fen();
    const parts = fen.split(' ');
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    // Reset en passant and increment move
    parts[3] = '-';
    chess.load(parts.join(' '));

    room.reserves[team][piece]--;
    const san = piece.toUpperCase() + '@' + square;
    room.moves[board].push(san);

    io.to(currentRoom).emit('move-made', {
      board,
      move: san,
      fen: chess.fen(),
      reserves: room.reserves,
      state: getRoomState(room)
    });
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(currentRoom);
    } else {
      io.to(currentRoom).emit('player-left', getRoomState(room));
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Bughouse Chess running on port ${PORT}`);
});
