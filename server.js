const express = require('express');
const http = require('http');
const https = require('https');
const url = require('url');

const app = express();
const PORT = process.env.PORT || 3000;

// Serve all static assets from the 'public' folder
app.use(express.static('public'));

// Root route handler - automatically serves your main dashboard
app.get('/', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// Robust Stream Proxy Endpoint (Clean audio stream without tick-tocking metadata)
app.get('/proxy-stream', (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl) {
        return res.status(400).send('Missing "url" query parameter.');
    }

    try {
        const parsedUrl = new URL(targetUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;

        const proxyReq = client.request(targetUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': '*/*'
            },
            agent: new client.Agent({ keepAlive: true })
        }, (proxyRes) => {
            if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
                let redirectUrl = proxyRes.headers.location;
                if (redirectUrl.startsWith('/')) {
                    redirectUrl = `${parsedUrl.protocol}//${parsedUrl.host}${redirectUrl}`;
                }
                return res.redirect(`/proxy-stream?url=${encodeURIComponent(redirectUrl)}&_t=${Date.now()}`);
            }

            res.writeHead(proxyRes.statusCode, {
                'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*'
            });

            proxyRes.pipe(res);
        });

        proxyReq.on('error', (err) => {
            console.error('Proxy stream error:', err.message);
            if (!res.headersSent) {
                res.status(500).send('Proxy error streaming audio.');
            }
        });

        req.on('close', () => {
            proxyReq.destroy();
        });

        proxyReq.end();
    } catch (err) {
        console.error('Invalid proxy URL:', err.message);
        res.status(400).send('Invalid URL format.');
    }
});

const server = http.createServer(app);
const io = require('socket.io')(server);

// ...
// ...

io.on('connection', (socket) => {
  socket.on('join-game', (playerName) => {
    socket.playerName = playerName;
    socket.join('game');
    io.to('game').emit('player-joined', { name: playerName, id: socket.id });
  });
  socket.on('buzz', () => {
    console.log(`Buzz received from ${socket.playerName}`);
    io.to('game').emit('buzzed', { name: socket.playerName, id: socket.id });
  });
});

// ---- F*CK: THE GAME lobby roster (room 'fck') ----
// A second, self-contained connection handler, so the Countdown events above are untouched.
// The server only keeps the live lobby list (so a "clear lobby" really wipes server state)
// and relays messages; the host page owns the game itself.
const fckRoom = 'fck';
let fckPlayers = []; // { id, name, source: 'phone' | 'host' }
const fckRoster = () => fckPlayers.map((p) => ({ id: p.id, name: p.name, source: p.source }));
const fckEmitRoster = () => io.to(fckRoom).emit('fck:roster', fckRoster());

io.on('connection', (socket) => {
  // The 15.6" host display registers here and gets the current lobby back.
  socket.on('fck:host', () => {
    socket.fckRole = 'host';
    socket.join(fckRoom);
    socket.emit('fck:roster', fckRoster());
  });

  // A phone used purely as the shared table flipper (a big FLIP / SLAP pad, no name)
  // still needs the host's live state, so it can sit in the room as a watcher without
  // ever appearing in the player roster.
  socket.on('fck:watch', () => {
    if (!socket.fckRole) socket.fckRole = 'flipper';
    socket.join(fckRoom);
  });

  // A phone joins the lobby with a name (the socket id becomes the player id).
  socket.on('fck:join', (name) => {
    const nm = String(name || '').trim().slice(0, 20) || 'Player';
    const existing = fckPlayers.find((p) => p.id === socket.id);
    if (existing) existing.name = nm;
    else fckPlayers.push({ id: socket.id, name: nm, source: 'phone' });
    socket.fckRole = 'phone';
    socket.join(fckRoom);
    fckEmitRoster();
  });

  // The host can add a player straight on the touchscreen. The updated roster goes straight
  // back to the adder (so its own screen updates immediately, with no round-trip wait) and is
  // broadcast to everyone else in the room.
  socket.on('fck:add', (name) => {
    const nm = String(name || '').trim().slice(0, 20) || 'Player';
    socket.join(fckRoom);
    fckPlayers.push({ id: 'screen-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: nm, source: 'host' });
    socket.emit('fck:roster', fckRoster());
    socket.to(fckRoom).emit('fck:roster', fckRoster());
  });

  // Remove a player (the x button); the matching phone is told so it can show "removed".
  socket.on('fck:remove', (id) => {
    fckPlayers = fckPlayers.filter((p) => p.id !== id);
    io.to(fckRoom).emit('fck:removed', { id });
    fckEmitRoster();
  });

  // Clean lobby reset: wipe every name on the server, then tell the host and the phones.
  socket.on('fck:reset', () => {
    fckPlayers = [];
    io.to(fckRoom).emit('fck:reset');
    fckEmitRoster();
  });

  // Game traffic is relayed, never interpreted: the host owns the game state.
  socket.on('fck:started', (payload) => socket.to(fckRoom).emit('fck:started', payload || {}));
  socket.on('fck:action', (payload) => socket.to(fckRoom).emit('fck:action', payload || {}));
  socket.on('fck:state', (payload) => socket.to(fckRoom).emit('fck:state', payload || {}));

  // A phone that drops out leaves the lobby automatically.
  socket.on('disconnect', () => {
    if (socket.fckRole !== 'phone') return;
    const before = fckPlayers.length;
    fckPlayers = fckPlayers.filter((p) => p.id !== socket.id);
    if (fckPlayers.length !== before) fckEmitRoster();
  });
});


server.listen(PORT, () => {
  console.log(`Server running successfully at: http://localhost:${PORT}`);
});
