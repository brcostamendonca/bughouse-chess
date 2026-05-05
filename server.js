const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size });
});

const rooms = new Map();

function generateRoomCode() {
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

function getRoomState(room) {
  return {
    code: room.code,
    players: room.players.map(p => ({ id: p.id, name: p.name, team: p.team, board: p.board, color: p.color })),
    boards: [room.boards[0].fen(), room.boards[1].fen()],
    reserves: room.reserves,
    started: room.started
  };
}

function assignSeat(room) {
  const seats = [
    { board: 0, color: 'w', team: 0 },
    { board: 1, color: 'b', team: 0 },
    { board: 0, color: 'b', team: 1 },
    { board: 1, color: 'w', team: 1 }
  ];
  const taken = room.players.map(p => `${p.board}-${p.color}`);
  return seats.find(s => !taken.includes(`${s.board}-${s.color}`));
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let playerInfo = null;

  socket.on('create-room', (name) => {
    const code = generateRoomCode();
    const room = {
      code,
      players: [],
      boards: [new Chess(), new Chess()],
      reserves: { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } },
      started: false,
      host: socket.id
    };
    rooms.set(code, room);
    currentRoom = code;
    playerInfo = { id: socket.id, name, team: 0, board: 0, color: 'w' };
    room.players.push(playerInfo);
    socket.join(code);
    socket.emit('room-created', { code, state: getRoomState(room), you: playerInfo });
  });

  socket.on('join-room', ({ code, name }) => {
    code = (code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return socket.emit('error-msg', 'Room not found');
    if (room.players.length >= 4) return socket.emit('error-msg', 'Room is full');
    if (room.started) return socket.emit('error-msg', 'Game already in progress');

    const seat = assignSeat(room);
    if (!seat) return socket.emit('error-msg', 'No seats available');

    currentRoom = code;
    playerInfo = { id: socket.id, name, ...seat };
    room.players.push(playerInfo);
    socket.join(code);
    socket.emit('room-joined', { code, state: getRoomState(room), you: playerInfo });
    io.to(code).emit('state-update', getRoomState(room));
  });

  socket.on('swap-seat', ({ targetBoard, targetColor }) => {
    if (!currentRoom || !playerInfo) return;
    const room = rooms.get(currentRoom);
    if (!room || room.started) return;

    const targetTeam = getTeam(targetBoard, targetColor);
    const occupant = room.players.find(p => p.board === targetBoard && p.color === targetColor);

    if (occupant) {
      // Swap with occupant
      const oldBoard = playerInfo.board, oldColor = playerInfo.color, oldTeam = playerInfo.team;
      playerInfo.board = targetBoard;
      playerInfo.color = targetColor;
      playerInfo.team = targetTeam;
      occupant.board = oldBoard;
      occupant.color = oldColor;
      occupant.team = oldTeam;
      // Notify the occupant of their new seat
      io.to(occupant.id).emit('seat-updated', { board: occupant.board, color: occupant.color, team: occupant.team });
    } else {
      // Move to empty seat
      playerInfo.board = targetBoard;
      playerInfo.color = targetColor;
      playerInfo.team = targetTeam;
    }

    socket.emit('seat-updated', { board: playerInfo.board, color: playerInfo.color, team: playerInfo.team });
    io.to(currentRoom).emit('state-update', getRoomState(room));
  });

  socket.on('start-game', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    if (socket.id !== room.host) return socket.emit('error-msg', 'Only the host can start');
    if (room.players.length < 2) return socket.emit('error-msg', 'Need at least 2 players');
    room.started = true;
    room.boards = [new Chess(), new Chess()];
    room.reserves = { 0: { p: 0, n: 0, b: 0, r: 0, q: 0 }, 1: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
    io.to(currentRoom).emit('game-started', getRoomState(room));
  });

  socket.on('move', ({ board, from, to, promotion }) => {
    if (!currentRoom || !playerInfo) return;
    const room = rooms.get(currentRoom);
    if (!room || !room.started) return;

    const chess = room.boards[board];
    if (chess.turn() !== playerInfo.color) return socket.emit('error-msg', 'Not your turn');
    if (playerInfo.board !== board) return socket.emit('error-msg', 'Not your board');

    const move = chess.move({ from, to, promotion: promotion || 'q' });
    if (!move) return socket.emit('error-msg', 'Invalid move');

    if (move.captured) {
      const team = getTeam(board, playerInfo.color);
      room.reserves[team][move.captured]++;
    }

    io.to(currentRoom).emit('state-update', getRoomState(room));

    if (chess.game_over()) {
      let result = 'Draw!';
      if (chess.in_checkmate()) {
        const winningColor = chess.turn() === 'w' ? 'b' : 'w';
        const winningTeam = getTeam(board, winningColor);
        result = `Team ${winningTeam + 1} wins by checkmate!`;
      } else if (chess.in_stalemate()) {
        result = 'Stalemate - Draw!';
      }
      io.to(currentRoom).emit('game-over', { result });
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

    if (chess.get(square)) return socket.emit('error-msg', 'Square is occupied');
    const rank = square[1];
    if (piece === 'p' && (rank === '1' || rank === '8')) {
      return socket.emit('error-msg', 'Cannot drop pawn on first or last rank');
    }

    chess.put({ type: piece, color: playerInfo.color }, square);
    const fen = chess.fen();
    const parts = fen.split(' ');
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-';
    chess.load(parts.join(' '));

    room.reserves[team][piece]--;
    io.to(currentRoom).emit('state-update', getRoomState(room));
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(currentRoom);
    } else {
      io.to(currentRoom).emit('state-update', getRoomState(room));
      io.to(currentRoom).emit('player-left', playerInfo?.name || 'A player');
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Bughouse Chess server running on port ${PORT}`);
});
