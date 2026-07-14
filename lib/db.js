// ---------------------------------------------------------------
// lib/db.js
// Lightweight file-based storage for journal entries.
//
// Why not a real database? For a portfolio/demo deployment, asking
// someone to spin up Postgres just to run the project is a bad
// experience. This file plays the same role a Prisma/Postgres layer
// would in the production architecture described in the report —
// swap this module out for a real DB client later without touching
// server.js or the agent logic.
// ---------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const DB_FILE = path.join(__dirname, '..', 'data', 'entries.json');

function ensureDbFile() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ entries: [] }, null, 2));
  }
}

function readAll() {
  ensureDbFile();
  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  try {
    return JSON.parse(raw).entries || [];
  } catch (e) {
    return [];
  }
}

function writeAll(entries) {
  fs.writeFileSync(DB_FILE, JSON.stringify({ entries }, null, 2));
}

function addEntry(entry) {
  const entries = readAll();
  const newEntry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    createdAt: new Date().toISOString(),
    ...entry
  };
  entries.unshift(newEntry); // newest first
  writeAll(entries);
  return newEntry;
}

function getRecent(limit = 10) {
  return readAll().slice(0, limit);
}

function getAll() {
  return readAll();
}

module.exports = { addEntry, getRecent, getAll };
