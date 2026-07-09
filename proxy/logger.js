'use strict';
// Session logging: timestamped event stream per session, flushed to logs/*.json
// on every event so a crash still leaves a replayable file.

const fs = require('node:fs');
const path = require('node:path');

const LOGS_DIR = path.join(__dirname, '..', 'logs');

class SessionLog {
  constructor(meta) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    this.startedAt = Date.now();
    this.meta = { ...meta, startedAt: new Date(this.startedAt).toISOString() };
    const stamp = new Date(this.startedAt).toISOString().replace(/[:.]/g, '-');
    this.file = path.join(
      LOGS_DIR,
      `session-${stamp}-${meta.scenario}-guard-${meta.guard ? 'on' : 'off'}.json`
    );
    this.events = [];
    this.summary = null;
    this.flush();
  }

  event(evt) {
    this.events.push({ t: Date.now() - this.startedAt, ...evt });
    this.flush();
  }

  end(summary) {
    this.summary = summary;
    this.flush();
    return path.basename(this.file);
  }

  flush() {
    fs.writeFileSync(
      this.file,
      JSON.stringify({ ...this.meta, summary: this.summary, events: this.events }, null, 2)
    );
  }
}

function listLogs() {
  try {
    return fs
      .readdirSync(LOGS_DIR)
      .filter((f) => /^session-.*\.json$/.test(f))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function readLog(name) {
  const base = path.basename(String(name)); // no traversal
  if (!/^session-.*\.json$/.test(base)) throw new Error(`not a session log: ${name}`);
  return JSON.parse(fs.readFileSync(path.join(LOGS_DIR, base), 'utf8'));
}

module.exports = { SessionLog, listLogs, readLog, LOGS_DIR };
