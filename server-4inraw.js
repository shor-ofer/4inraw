const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

console.log('🚀 Starting 4-in-a-Row server...');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Store games and their participants
const games = new Map();
const userSockets = new Map(); // Map socket.id to user info

// Serve static files
app.use(express.static(path.join(__dirname, 'public')));

// Enhanced Game class for 4-in-a-row
class FourInARowGame {
  constructor(id, creatorName, creatorSocketId, isPublic = true) {
    this.id = id;
    this.users = new Map(); // userId -> { name, socketId, peerId }
    this.board = Array(6).fill().map(() => Array(7).fill(0)); // 6 rows, 7 columns
    this.currentPlayer = 1; // 1 = Fire Orb, 2 = Ice Crystal
    this.gameActive = false;
    this.winner = null;
    this.winningCells = null;
    this.createdAt = new Date();
    this.status = 'waiting'; // 'waiting', 'playing', 'finished'
    this.creatorSocketId = creatorSocketId;
    this.isPublic = isPublic;
    
    // Add creator
    this.addUser(creatorSocketId, creatorName, null);
  }

  addUser(socketId, name, peerId = null) {
    const userId = uuidv4();
    this.users.set(userId, {
      id: userId,
      name,
      socketId,
      peerId,
      joinedAt: new Date(),
      playerNumber: this.users.size + 1 // 1 or 2
    });
    
    // Start game when 2 players join
    if (this.users.size === 2 && this.status === 'waiting') {
      this.startGame();
    }
    
    return userId;
  }

  removeUser(socketId) {
    for (const [userId, user] of this.users.entries()) {
      if (user.socketId === socketId) {
        this.users.delete(userId);
        return user;
      }
    }
    return null;
  }

  updateUserPeerId(socketId, peerId) {
    for (const [userId, user] of this.users.entries()) {
      if (user.socketId === socketId) {
        user.peerId = peerId;
        return true;
      }
    }
    return false;
  }

  getUserBySocketId(socketId) {
    for (const user of this.users.values()) {
      if (user.socketId === socketId) {
        return user;
      }
    }
    return null;
  }

  startGame() {
    this.status = 'playing';
    this.gameActive = true;
    this.currentPlayer = 1; // Fire Orb starts
    this.board = Array(6).fill().map(() => Array(7).fill(0));
    return this.status;
  }

  makeMove(socketId, col) {
    if (!this.gameActive) return { success: false, error: 'Game is not active' };
    
    const user = this.getUserBySocketId(socketId);
    if (!user) return { success: false, error: 'User not found' };
    
    if (user.playerNumber !== this.currentPlayer) {
      return { success: false, error: 'Not your turn' };
    }

    // Find lowest empty row in column
    let targetRow = -1;
    for (let row = 5; row >= 0; row--) {
      if (this.board[row][col] === 0) {
        targetRow = row;
        break;
      }
    }

    if (targetRow === -1) {
      return { success: false, error: 'Column is full' };
    }

    // Place piece
    this.board[targetRow][col] = this.currentPlayer;

    // Check for win
    const winResult = this.checkWin(targetRow, col);
    if (winResult) {
      this.gameActive = false;
      this.status = 'finished';
      this.winner = this.currentPlayer;
      this.winningCells = winResult.positions;
    } else if (this.checkDraw()) {
      this.gameActive = false;
      this.status = 'finished';
      this.winner = null; // Draw
    } else {
      // Switch players
      this.currentPlayer = this.currentPlayer === 1 ? 2 : 1;
    }

    return {
      success: true,
      move: { row: targetRow, col: col },
      gameState: this.getGameState()
    };
  }

  checkWin(row, col) {
    const directions = [
      [0, 1], [1, 0], [1, 1], [1, -1] // horizontal, vertical, diagonal
    ];
    
    const player = this.board[row][col];
    
    for (let [dx, dy] of directions) {
      let count = 1;
      let positions = [[row, col]];
      
      // Check positive direction
      for (let i = 1; i < 4; i++) {
        const newRow = row + dx * i;
        const newCol = col + dy * i;
        if (newRow >= 0 && newRow < 6 && newCol >= 0 && newCol < 7 && 
            this.board[newRow][newCol] === player) {
          count++;
          positions.push([newRow, newCol]);
        } else break;
      }
      
      // Check negative direction
      for (let i = 1; i < 4; i++) {
        const newRow = row - dx * i;
        const newCol = col - dy * i;
        if (newRow >= 0 && newRow < 6 && newCol >= 0 && newCol < 7 && 
            this.board[newRow][newCol] === player) {
          count++;
          positions.push([newRow, newCol]);
        } else break;
      }
      
      if (count >= 4) {
        return { positions: positions };
      }
    }
    return null;
  }

  checkDraw() {
    return this.board[0].every(cell => cell !== 0);
  }

  restartGame() {
    this.board = Array(6).fill().map(() => Array(7).fill(0));
    this.currentPlayer = 1;
    this.gameActive = true;
    this.winner = null;
    this.winningCells = null;
    this.status = 'playing';
  }

  isCreator(socketId) {
    return this.creatorSocketId === socketId;
  }

  getGameState() {
    return {
      id: this.id,
      board: this.board,
      currentPlayer: this.currentPlayer,
      gameActive: this.gameActive,
      winner: this.winner,
      winningCells: this.winningCells,
      status: this.status,
      isPublic: this.isPublic,
      users: Array.from(this.users.values()).map(user => ({
        id: user.id,
        name: user.name,
        peerId: user.peerId,
        playerNumber: user.playerNumber
      }))
    };
  }
}

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id}`);
  
  // Join lobby room to receive public game updates
  socket.join('lobby');

  // Create new game
  socket.on('createGame', (data) => {
    const { userName, isPublic = true } = data;
    if (!userName) {
      socket.emit('error', { message: 'User name is required' });
      return;
    }

    const gameId = uuidv4().substring(0, 8).toUpperCase(); // Short game ID
    const game = new FourInARowGame(gameId, userName, socket.id, isPublic);
    games.set(gameId, game);

    // Store user info
    userSockets.set(socket.id, { gameId, userName });

    // Join the socket room
    socket.join(gameId);

    socket.emit('gameCreated', {
      gameId,
      gameState: game.getGameState()
    });

    // If game is public, broadcast to all users in lobby
    if (isPublic) {
      socket.to('lobby').emit('publicGameCreated', {
        id: game.id,
        userCount: game.users.size,
        createdAt: game.createdAt,
        creatorName: userName
      });
    }

    console.log(`4-in-a-row game ${gameId} created by ${userName} (${isPublic ? 'public' : 'private'})`);
  });

  // Join existing game
  socket.on('joinGame', (data) => {
    const { gameId, userName } = data;
    if (!gameId || !userName) {
      socket.emit('error', { message: 'Game ID and user name are required' });
      return;
    }

    const game = games.get(gameId.toUpperCase());
    if (!game) {
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    // Check if game is full
    if (game.users.size >= 2) {
      socket.emit('error', { message: 'Game is full' });
      return;
    }

    // Add user to game
    const userId = game.addUser(socket.id, userName);
    
    // Store user info
    userSockets.set(socket.id, { gameId: gameId.toUpperCase(), userName });

    // Join the socket room
    socket.join(gameId.toUpperCase());

    // Notify the creator about the new user joining
    socket.to(gameId.toUpperCase()).emit('userJoined', {
      user: { id: userId, name: userName, peerId: null }
    });

    // Send current game state to the new user
    socket.emit('gameJoined', {
      gameId: gameId.toUpperCase(),
      gameState: game.getGameState()
    });

    // If game now has 2 players, notify both that the game has started
    if (game.users.size === 2 && game.status === 'playing') {
      io.to(gameId.toUpperCase()).emit('gameStarted', {
        gameState: game.getGameState()
      });
      
      // Remove from public games list if it was public
      if (game.isPublic) {
        socket.to('lobby').emit('publicGameRemoved', { gameId: game.id });
      }
    }

    console.log(`${userName} joined 4-in-a-row game ${gameId}`);
  });

  // Request new game (requires approval)
  socket.on('requestNewGame', (data) => {
    const { gameId } = data;
    console.log(`🔄 New game request received from ${socket.id} for game ${gameId}`);
    
    if (!gameId) {
      console.log(`❌ No game ID provided by ${socket.id}`);
      socket.emit('error', { message: 'Game ID is required' });
      return;
    }

    const game = games.get(gameId.toUpperCase());
    if (!game) {
      console.log(`❌ Game ${gameId} not found`);
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    const requester = game.getUserBySocketId(socket.id);
    if (!requester) {
      console.log(`❌ User ${socket.id} not found in game ${gameId}`);
      socket.emit('error', { message: 'You are not in this game' });
      return;
    }

    console.log(`✅ Requester found: ${requester.name}`);
    console.log(`📋 Game users: ${Array.from(game.users.values()).map(u => u.name + ' (' + u.socketId + ')').join(', ')}`);

    // Get the other player
    const otherUser = Array.from(game.users.values()).find(user => user.socketId !== socket.id);
    if (!otherUser) {
      console.log(`❌ No other player found in game ${gameId}`);
      socket.emit('error', { message: 'No other player found' });
      return;
    }

    console.log(`📤 Sending new game request to ${otherUser.name} (${otherUser.socketId})`);

    // Send request to other player
    io.to(otherUser.socketId).emit('newGameRequested', {
      requesterName: requester.name,
      gameId: gameId
    });

    console.log(`✅ New game requested by ${requester.name} in game ${gameId} - sent to ${otherUser.name}`);
  });

  // Respond to new game request
  socket.on('respondToNewGame', (data) => {
    const { gameId, approved } = data;
    if (!gameId) {
      socket.emit('error', { message: 'Game ID is required' });
      return;
    }

    const game = games.get(gameId.toUpperCase());
    if (!game) {
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    const responder = game.getUserBySocketId(socket.id);
    if (!responder) {
      socket.emit('error', { message: 'You are not in this game' });
      return;
    }

    // Get the requester (other player)
    const requester = Array.from(game.users.values()).find(user => user.socketId !== socket.id);
    if (!requester) {
      socket.emit('error', { message: 'Requester not found' });
      return;
    }

    // Send response back to requester
    io.to(requester.socketId).emit('newGameResponse', {
      approved: approved,
      responderName: responder.name
    });

    if (approved) {
      // Restart the game
      game.restartGame();
      
      // Notify all players
      io.to(gameId.toUpperCase()).emit('gameRestarted', {
        gameState: game.getGameState()
      });

      console.log(`New game approved and restarted in game ${gameId}`);
    } else {
      console.log(`New game request declined in game ${gameId}`);
    }
  });

  // Legacy restart game (for backwards compatibility)
  socket.on('restartGame', (data) => {
    const { gameId } = data;
    if (!gameId) {
      socket.emit('error', { message: 'Game ID is required' });
      return;
    }

    const game = games.get(gameId.toUpperCase());
    if (!game) {
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    // Only allow restart if user is in the game
    const user = game.getUserBySocketId(socket.id);
    if (!user) {
      socket.emit('error', { message: 'You are not in this game' });
      return;
    }

    game.restartGame();

    // Notify all players
    io.to(gameId.toUpperCase()).emit('gameRestarted', {
      gameState: game.getGameState()
    });

    console.log(`4-in-a-row game ${gameId} restarted`);
  });

  // Get list of public games
  socket.on('getPublicGames', () => {
    const publicGames = [];
    for (const [gameId, game] of games.entries()) {
      if (game.isPublic && game.status === 'waiting' && game.users.size < 2) {
        const users = Array.from(game.users.values());
        publicGames.push({
          id: game.id,
          userCount: game.users.size,
          createdAt: game.createdAt,
          creatorName: users[0] ? users[0].name : 'Unknown'
        });
      }
    }
    socket.emit('publicGames', publicGames);
    
    // Also send each game individually for compatibility
    publicGames.forEach(gameInfo => {
      socket.emit('publicGameCreated', gameInfo);
    });
  });

  // Leave game
  socket.on('leaveGame', (data) => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) return;

    const gameId = data?.gameId || userInfo.gameId;
    if (!gameId) return;

    const game = games.get(gameId.toUpperCase());
    if (!game) return;

    const removedUser = game.removeUser(socket.id);
    if (removedUser) {
      // Leave the socket room
      socket.leave(gameId.toUpperCase());
      
      // Remove from user tracking
      userSockets.delete(socket.id);

      // Notify other users in the game
      socket.to(gameId.toUpperCase()).emit('userLeft', {
        user: removedUser
      });

      console.log(`${removedUser.name} left 4-in-a-row game ${gameId}`);

      // If game becomes empty, delete it
      if (game.users.size === 0) {
        games.delete(gameId.toUpperCase());
        console.log(`🗑️ 4-in-a-row game ${gameId} deleted (empty)`);
        
        // Remove from public games list if it was public
        if (game.isPublic) {
          console.log(`📢 Broadcasting removal of public game ${gameId}`);
          io.to('lobby').emit('publicGameRemoved', { gameId: gameId.toUpperCase() });
        }
      } else if (game.users.size === 1) {
        // If only one player remains
        const remainingUser = Array.from(game.users.values())[0];
        
        if (game.isPublic && game.status === 'playing') {
          // Reset game to waiting status for public games
          game.status = 'waiting';
          game.restartGame(); // Reset the board
          console.log(`🔄 Game ${gameId} reset to waiting status after player left`);
          
          const gameInfo = {
            id: gameId.toUpperCase(),
            creatorName: remainingUser.name,
            playerCount: game.users.size,
            maxPlayers: 2,
            isPublic: game.isPublic,
            status: game.status
          };
          io.to('lobby').emit('publicGameCreated', gameInfo);
        }
        
        // Notify the remaining player
        io.to(remainingUser.socketId).emit('userLeft', {
          user: removedUser,
          gameStatus: game.status
        });
      }
    }
  });

  // Handle disconnect
  socket.on('disconnect', () => {
    console.log(`User disconnected: ${socket.id}`);
    
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const game = games.get(userInfo.gameId);
      if (game) {
        const removedUser = game.removeUser(socket.id);
        if (removedUser) {
          // Notify other users in the game
          socket.to(userInfo.gameId).emit('userLeft', {
            user: removedUser
          });

          console.log(`${removedUser.name} disconnected from 4-in-a-row game ${userInfo.gameId}`);

          // If game becomes empty, delete it
          if (game.users.size === 0) {
            games.delete(userInfo.gameId);
            console.log(`🗑️ 4-in-a-row game ${userInfo.gameId} deleted (empty after disconnect)`);
            
            // Remove from public games list if it was public
            if (game.isPublic) {
              console.log(`📢 Broadcasting removal of public game ${userInfo.gameId} after disconnect`);
              io.to('lobby').emit('publicGameRemoved', { gameId: userInfo.gameId });
            }
          } else if (game.users.size === 1 && game.isPublic && game.status === 'playing') {
            // If game was playing but now only has 1 player, reset to waiting
            game.status = 'waiting';
            console.log(`🔄 Game ${userInfo.gameId} reset to waiting status after disconnect`);
            
            const gameInfo = {
              id: userInfo.gameId,
              creatorName: Array.from(game.users.values())[0].name,
              playerCount: game.users.size,
              maxPlayers: 2,
              isPublic: game.isPublic,
              status: game.status
            };
            io.to('lobby').emit('publicGameCreated', gameInfo);
          }
        }
      }
      userSockets.delete(socket.id);
    }
  });

  // Update peer ID (for future P2P features)
  socket.on('updatePeerId', (data) => {
    const { peerId } = data;
    const userInfo = userSockets.get(socket.id);
    
    if (!userInfo || !peerId) {
      socket.emit('error', { message: 'Invalid peer ID or user not in game' });
      return;
    }

    const game = games.get(userInfo.gameId);
    if (!game) {
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    const success = game.updateUserPeerId(socket.id, peerId);
    if (success) {
      const user = game.getUserBySocketId(socket.id);
      if (user) {
        // Notify other users in the game about the updated peer ID
        socket.to(userInfo.gameId).emit('userPeerIdUpdated', {
          user: user,
          peerId: peerId
        });
        console.log(`Peer ID updated for ${userInfo.userName}: ${peerId}`);
      }
    } else {
      socket.emit('error', { message: 'Failed to update peer ID' });
    }
  });

  // Periodic cleanup of old games (run every 10 minutes)
  setInterval(() => {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    
    for (const [gameId, game] of games.entries()) {
      if (game.createdAt < oneHourAgo && (game.status === 'finished' || game.users.size === 0)) {
        games.delete(gameId);
        console.log(`Cleaned up old 4-in-a-row game: ${gameId}`);
      }
    }
  }, 10 * 60 * 1000); // 10 minutes
});

// Periodic cleanup of stale games
setInterval(() => {
  console.log('🧹 Performing periodic game cleanup...');
  
  for (const [gameId, game] of games.entries()) {
    if (game.users.size === 0) {
      console.log(`🗑️ Cleaning up empty game: ${gameId}`);
      games.delete(gameId);
      
      if (game.isPublic) {
        io.to('lobby').emit('publicGameRemoved', { gameId: gameId });
      }
    } else if (game.users.size === 1 && game.isPublic && game.status === 'playing') {
      // Reset single-player games back to waiting
      game.status = 'waiting';
      game.restartGame();
      console.log(`🔄 Reset single-player game ${gameId} to waiting`);
      
      const remainingUser = Array.from(game.users.values())[0];
      const gameInfo = {
        id: gameId,
        creatorName: remainingUser.name,
        playerCount: 1,
        maxPlayers: 2,
        isPublic: true,
        status: 'waiting'
      };
      io.to('lobby').emit('publicGameCreated', gameInfo);
    }
  }
}, 30000); // Run every 30 seconds

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🏰 4-in-a-Row Multiplayer Server running on port ${PORT}`);
  console.log(`🎮 Game types supported: 4-in-a-Row with Fantasy Theme`);
  console.log(`🌐 WebSocket server ready for connections`);
  console.log(`📁 Serving static files from: ${path.join(__dirname, 'public')}`);
});