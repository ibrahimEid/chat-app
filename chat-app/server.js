// server.js
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const session = require('express-session');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

// Configure Express session
app.use(session({
  secret: 'secret',
  resave: false,
  saveUninitialized: false
}));

// Initialize Passport.js
app.use(passport.initialize());
app.use(passport.session());

// Connect to MongoDB (use MONGO_URL env var in Docker, fallback for local dev)
mongoose.connect(process.env.MONGO_URL || 'mongodb://localhost/chat-app');
const User = mongoose.model('User', new mongoose.Schema({
  username: String,
  password: String
}));
const Message = mongoose.model('Message', new mongoose.Schema({
  username:  { type: String, required: true },
  text:      { type: String, required: true },
  timestamp: { type: Number, default: Date.now }
}));


// Configure Passport local strategy
passport.use(new LocalStrategy((username, password, done) => {
  User.findOne({ username: username }, (err, user) => {
    if (err) { return done(err); }
    if (!user) { return done(null, false, { message: 'Incorrect username.' }); }
    bcrypt.compare(password, user.password, (err, res) => {
      if (res) {
        return done(null, user);
      } else {
        return done(null, false, { message: 'Incorrect password.' });
      }
    });
  });
}));

passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser((id, done) => {
  User.findById(id, (err, user) => {
    done(err, user);
  });
});


// Track online users: socket.id -> username
const onlineUsers = new Map();

function broadcastUserList() {
  io.emit('user list', Array.from(onlineUsers.values()));
}

io.on('connection', (socket) => {
  console.log('A user connected');

  socket.on('set username', async (username) => {
    socket.username = username;
    onlineUsers.set(socket.id, username);
    console.log(`User joined: ${username}`);
    // Send last 50 messages to the joining user
    try {
      const history = await Message.find().sort({ timestamp: 1 }).limit(50).lean();
      socket.emit('message history', history);
    } catch (err) {
      console.error('Failed to load history:', err);
    }
    // Notify everyone of the new user list and join message
    broadcastUserList();
    io.emit('system message', `${username} joined the chat`);
  });

  socket.on('disconnect', () => {
    const username = socket.username || 'unknown';
    console.log(`User disconnected: ${username}`);
    onlineUsers.delete(socket.id);
    broadcastUserList();
    if (socket.username) {
      socket.broadcast.emit('stop typing', socket.username);
      io.emit('system message', `${username} left the chat`);
    }
  });

  // Typing indicators
  socket.on('typing', () => {
    if (socket.username) socket.broadcast.emit('typing', socket.username);
  });

  socket.on('stop typing', () => {
    if (socket.username) socket.broadcast.emit('stop typing', socket.username);
  });

  // Listen for chat messages
  socket.on('chat message', async ({ username, text }) => {
    console.log(`[${username}]: ${text}`);
    const timestamp = Date.now();
    // Persist to MongoDB
    try {
      await Message.create({ username, text, timestamp });
    } catch (err) {
      console.error('Failed to save message:', err);
    }
    // Broadcast with server-side timestamp
    io.emit('chat message', { username, text, timestamp });
  });
});

// Serve static files from the public directory
app.use(express.static(require('path').join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
