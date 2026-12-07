'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Simple durable incident log (JSON file, atomic write, capped).
class IncidentStore {
  constructor(dir, cap = 1000) {
    this.file = path.join(dir, 'incidents.json');
    this.cap = cap;
    this.items = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      this.items = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(this.items)) this.items = [];
    } catch { this.items = []; }
  }
  _save() {
    const tmp = this.file + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(this.items, null, 1)); fs.renameSync(tmp, this.file); }
    catch (e) { /* keep running in-memory if disk is unavailable */ }
  }
  list({ status, limit = 100 } = {}) {
    const r = status ? this.items.filter((i) => i.status === status) : this.items;
    return r.slice(-limit).reverse();
  }
  add({ type, severity, message, step }) {
    const item = {
      id: crypto.randomUUID(), type, severity, message, step: step ?? null,
      status: 'open', createdAt: new Date().toISOString(), updatedAt: null,
    };
    this.items.push(item);
    if (this.items.length > this.cap) this.items.splice(0, this.items.length - this.cap);
    this._save();
    return item;
  }
  setStatus(id, status) {
    const it = this.items.find((i) => i.id === id);
    if (!it) return null;
    it.status = status;
    it.updatedAt = new Date().toISOString();
    this._save();
    return it;
  }
  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== n) { this._save(); return true; }
    return false;
  }
}
module.exports = { IncidentStore };
