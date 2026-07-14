require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const http = require('http');
const multer = require('multer');
const { Server } = require('socket.io');

const db = require('./lib/db');
const vectorStore = require('./lib/vectorStore');
const { runPipeline, companionAgentStream, weeklyReflectionAgent } = require('./lib/agents');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- POST /api/transcribe — real Whisper speech-to-text ----------
// Groq hosts whisper-large-v3 directly, so this uses the SAME GROQ_API_KEY
// as everything else — no extra signup needed for voice journaling.
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: 'GROQ_API_KEY is missing. Add it to your .env file.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No audio file uploaded.' });
  }
  try {
    const form = new FormData();
    form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype || 'audio/webm' }), 'entry.webm');
    form.append('model', 'whisper-large-v3');

    const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: form
    });

    if (!groqRes.ok) {
      const errText = await groqRes.text();
      throw new Error(`Groq Whisper error (${groqRes.status}): ${errText}`);
    }
    const data = await groqRes.json();
    res.json({ text: data.text });
  } catch (err) {
    console.error('Transcription error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- GET /api/reflection — AI-generated weekly narrative ----------
app.get('/api/reflection', async (req, res) => {
  try {
    const recent = db.getRecent(7);
    const result = await weeklyReflectionAgent(recent);
    res.json(result);
  } catch (err) {
    console.error('Reflection error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- POST /api/journal — run the real LangChain multi-agent pipeline ----------
app.post('/api/journal', async (req, res) => {
  const { text, mood } = req.body;
  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'Journal entry text is required.' });
  }

  try {
    const cleanText = text.trim();
    const result = await runPipeline(cleanText);

    const savedEntry = db.addEntry({
      text: cleanText,
      mood: mood || null,
      emotionLabel: result.emotion.label,
      moodScore: result.emotion.moodScore,
      patternNote: result.pattern.note,
      isRecurring: result.pattern.isRecurring,
      intervention: result.intervention.suggestion,
      isCrisis: result.intervention.isCrisis,
      embedding: result.embedding // real vector, stored locally for cosine-similarity RAG
    });

    // Index in Pinecone too, if configured (no-op in local mode).
    vectorStore.indexEntry(savedEntry.id, cleanText, result.embedding).catch((e) => {
      console.warn('Pinecone indexing skipped/failed:', e.message);
    });

    res.json({ ...result, entryId: savedEntry.id });
  } catch (err) {
    console.error('Pipeline error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- GET /api/entries — recent entries for the dashboard ----------
app.get('/api/entries', (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  res.json(db.getRecent(limit));
});

// ---------- GET /api/stats — computed dashboard stats from real data ----------
app.get('/api/stats', (req, res) => {
  const all = db.getAll();

  const totalEntries = all.length;
  const cbtCompleted = all.filter((e) => e.intervention).length;

  const daySet = new Set(all.map((e) => e.createdAt.slice(0, 10)));
  let streak = 0;
  let cursor = new Date();
  while (true) {
    const key = cursor.toISOString().slice(0, 10);
    if (daySet.has(key)) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else break;
  }

  const scored = all.filter((e) => typeof e.moodScore === 'number');
  let moodImprovementPct = 0;
  if (scored.length >= 2) {
    const newest5 = scored.slice(0, 5);
    const oldest5 = scored.slice(-5);
    const avg = (arr) => arr.reduce((s, e) => s + e.moodScore, 0) / arr.length;
    const newAvg = avg(newest5);
    const oldAvg = avg(oldest5);
    moodImprovementPct = oldAvg === 0 ? 0 : Math.round(((newAvg - oldAvg) / oldAvg) * 100);
  }

  const last7 = scored.slice(0, 7).reverse().map((e) => ({
    date: e.createdAt.slice(0, 10),
    v: e.moodScore * 10
  }));

  const heat = [];
  const hc = new Date();
  for (let i = 41; i >= 0; i--) {
    const d = new Date(hc);
    d.setDate(hc.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const count = all.filter((e) => e.createdAt.slice(0, 10) === key).length;
    heat.push({ date: key, count });
  }

  res.json({ totalEntries, cbtCompleted, streak, moodImprovementPct, last7, heat });
});

// ---------- Socket.io — real-time streaming companion reply ----------
io.on('connection', (socket) => {
  socket.on('companion:start', async (payload) => {
    const { text, emotion, pattern, intervention } = payload || {};
    if (!text || !emotion || !pattern || !intervention) {
      socket.emit('companion:error', { error: 'text, emotion, pattern and intervention are required.' });
      return;
    }
    try {
      for await (const chunk of companionAgentStream(text, emotion, pattern, intervention)) {
        socket.emit('companion:chunk', chunk);
      }
      socket.emit('companion:done');
    } catch (err) {
      console.error('Companion stream error:', err.message);
      socket.emit('companion:error', { error: err.message });
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n🌸 NeuroBloom AI running at http://localhost:${PORT}\n`);
  if (!process.env.GROQ_API_KEY) {
    console.warn('⚠️  GROQ_API_KEY not set — the journal demo will fail until you add it to .env. See README.md.\n');
  }
  if (process.env.PINECONE_API_KEY && process.env.PINECONE_INDEX) {
    console.log('🔗 Pinecone configured — using managed vector index for retrieval.\n');
  } else {
    console.log('🧠 Using local embeddings (no Pinecone configured) — fully working, zero extra signup.\n');
  }
});
