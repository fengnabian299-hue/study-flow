/**
 * StudyFlow Zero-Dependency Supabase REST + Storage + Realtime + Offline Cache Engine
 * Works across Windows Desktop App, Android WebView APK, and HarmonyOS Tablet Browser.
 */
(function (global) {
  'use strict';

  const DEFAULT_SUPABASE_URL = 'https://amcvjdjmsptvxyhjtsob.supabase.co';
  const DEFAULT_SUPABASE_KEY = 'sb_publishable_GELD29OaFllMqshydVfnnA_eL4atpQo';
  const STORAGE_BUCKET = 'study-files';

  // Pure-JS SHA-256 fallback so hashing works even in non-SubtleCrypto WebViews
  function sha256Pure(ascii) {
    function rightRotate(value, amount) {
      return (value >>> amount) | (value << (32 - amount));
    }
    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const utf8 = unescape(encodeURIComponent(ascii));
    const asciiBitLength = utf8.length * 8;
    let hash = sha256Pure.h = sha256Pure.h || [];
    const k = sha256Pure.k = sha256Pure.k || [];
    let primeCounter = k.length;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    hash = hash.slice(0, 8);
    let str = utf8 + '\x80';
    while ((str.length % 64) - 56) str += '\x00';
    for (let i = 0; i < str.length; i++) {
      const j = str.charCodeAt(i);
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (let j = 0; j < words.length;) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15], w2 = w[i - 2];
        const a = hash[0], e = hash[4];
        const temp1 =
          hash[7] +
          (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
          ((e & hash[5]) ^ (~e & hash[6])) +
          k[i] +
          (w[i] =
            i < 16
              ? w[i]
              : (w[i - 16] +
                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                  w[i - 7] +
                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                0);
        const temp2 =
          (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
          ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(temp1 + temp2) | 0].concat(hash);
        hash[4] = (hash[4] + temp1) | 0;
        hash.pop();
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += (b < 16 ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  async function sha256Hex(text) {
    if (global.crypto && global.crypto.subtle) {
      try {
        const buf = new TextEncoder().encode(text);
        const digest = await global.crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch (_) {}
    }
    return sha256Pure(text);
  }

  function timeId(prefix) {
    const now = new Date();
    const stamp =
      now.getUTCFullYear().toString() +
      String(now.getUTCMonth() + 1).padStart(2, '0') +
      String(now.getUTCDate()).padStart(2, '0') +
      String(now.getUTCHours()).padStart(2, '0') +
      String(now.getUTCMinutes()).padStart(2, '0') +
      String(now.getUTCSeconds()).padStart(2, '0') +
      String(now.getUTCMilliseconds()).padStart(3, '0');
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${stamp}_${rand}`;
  }

  function localDateStr(dateObj) {
    const d = dateObj || new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function normalizeSyncCode(raw) {
    return String(raw || '').trim().toUpperCase();
  }

  // IndexedDB cache for PDF & Image blobs (supports offline viewing & instant switching)
  const BlobCache = {
    _dbPromise: null,
    open() {
      if (this._dbPromise) return this._dbPromise;
      this._dbPromise = new Promise((resolve, reject) => {
        if (!global.indexedDB) return resolve(null);
        const req = global.indexedDB.open('StudyFlowBlobDB', 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('files')) {
            db.createObjectStore('files', { keyPath: 'path' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      });
      return this._dbPromise;
    },
    async get(path) {
      const db = await this.open();
      if (!db) return null;
      return new Promise((resolve) => {
        const tx = db.transaction('files', 'readonly');
        const req = tx.objectStore('files').get(path);
        req.onsuccess = () => resolve(req.result ? req.result.blob : null);
        req.onerror = () => resolve(null);
      });
    },
    async put(path, blob) {
      const db = await this.open();
      if (!db) return;
      return new Promise((resolve) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').put({ path, blob, savedAt: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    },
    async remove(path) {
      const db = await this.open();
      if (!db) return;
      return new Promise((resolve) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').delete(path);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  };

  class StudySyncEngine {
    constructor(opts) {
      this.url = (opts && opts.url) || DEFAULT_SUPABASE_URL;
      this.key = (opts && opts.key) || DEFAULT_SUPABASE_KEY;
      this.syncCode = normalizeSyncCode((opts && opts.syncCode) || 'SAGE-2027');
      this.onRemoteChange = (opts && opts.onRemoteChange) || (() => {});
      this.onStatusChange = (opts && opts.onStatusChange) || (() => {});
      this.online = false;
      this.ws = null;
      this.wsHeartbeat = null;
      this.wsReconnect = null;
      this.refCounter = 1;
      this.roomTopic = '';
    }

    setConfig({ url, key, syncCode }) {
      if (url) this.url = url.replace(/\/+$/, '');
      if (key) this.key = key.trim();
      if (syncCode) this.syncCode = normalizeSyncCode(syncCode);
      this.connectRealtime();
    }

    headers(extra) {
      return Object.assign(
        {
          apikey: this.key,
          Authorization: `Bearer ${this.key}`,
          'x-sync-code': this.syncCode,
          'Content-Type': 'application/json'
        },
        extra || {}
      );
    }

    async rest(tableAndQuery, options) {
      const res = await fetch(`${this.url}/rest/v1/${tableAndQuery}`, Object.assign({
        headers: this.headers((options && options.headers) || {})
      }, options ? { method: options.method || 'GET', body: options.body } : {}));
      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }
      this._setOnline(true);
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }

    _setOnline(flag) {
      if (this.online !== flag) {
        this.online = flag;
        this.onStatusChange(flag);
      }
    }

    async fetchAll() {
      if (!this.syncCode || this.syncCode.length < 3) {
        return { subjects: [], sessions: [], notes: [], liveTimer: null };
      }
      try {
        const codeEnc = encodeURIComponent(this.syncCode);
        const [subjects, sessions, notes, timers] = await Promise.all([
          this.rest(`study_subjects?sync_code=eq.${codeEnc}&order=sort_order.asc,created_at.asc`),
          this.rest(`study_sessions?sync_code=eq.${codeEnc}&order=study_date.desc,started_at.desc&limit=1000`),
          this.rest(`study_notes?sync_code=eq.${codeEnc}&order=created_at.desc&limit=300`),
          this.rest(`study_live_timer?sync_code=eq.${codeEnc}&limit=1`)
        ]);
        return {
          subjects: subjects || [],
          sessions: sessions || [],
          notes: notes || [],
          liveTimer: timers && timers[0] ? timers[0] : null
        };
      } catch (err) {
        this._setOnline(false);
        throw err;
      }
    }

    async upsertSubject(subject) {
      const row = {
        id: subject.id,
        sync_code: this.syncCode,
        name: subject.name,
        daily_goal_minutes: subject.daily_goal_minutes,
        color: subject.color || '#30BD19',
        sort_order: subject.sort_order || 0,
        updated_at: new Date().toISOString()
      };
      await this.rest('study_subjects?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row)
      });
      this.broadcastPing('subjects');
    }

    async deleteSubject(id) {
      await this.rest(`study_subjects?id=eq.${encodeURIComponent(id)}&sync_code=eq.${encodeURIComponent(this.syncCode)}`, {
        method: 'DELETE'
      });
      this.broadcastPing('subjects');
    }

    async upsertSession(session) {
      const row = {
        id: session.id,
        sync_code: this.syncCode,
        subject_id: session.subject_id || null,
        subject_name: session.subject_name,
        mode: session.mode || 'stopwatch',
        duration_seconds: Math.max(1, Math.round(session.duration_seconds)),
        study_date: session.study_date || localDateStr(),
        started_at: session.started_at || new Date().toISOString(),
        ended_at: session.ended_at || new Date().toISOString(),
        device_name: session.device_name || 'web',
        note: session.note || ''
      };
      await this.rest('study_sessions?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row)
      });
      this.broadcastPing('sessions');
    }

    async deleteSession(id) {
      await this.rest(`study_sessions?id=eq.${encodeURIComponent(id)}&sync_code=eq.${encodeURIComponent(this.syncCode)}`, {
        method: 'DELETE'
      });
      this.broadcastPing('sessions');
    }

    async upsertLiveTimer(timer) {
      const row = {
        sync_code: this.syncCode,
        is_running: Boolean(timer.is_running),
        mode: timer.mode || 'stopwatch',
        subject_id: timer.subject_id || null,
        subject_name: timer.subject_name || '',
        started_at: timer.started_at || null,
        accumulated_seconds: Math.max(0, Math.round(timer.accumulated_seconds || 0)),
        target_seconds: Math.max(0, Math.round(timer.target_seconds || 1500)),
        active_device: timer.active_device || 'web',
        updated_at: new Date().toISOString()
      };
      await this.rest('study_live_timer?on_conflict=sync_code', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row)
      });
      this.broadcastPing('live_timer');
    }

    async upsertNote(note) {
      const row = {
        id: note.id,
        sync_code: this.syncCode,
        subject_id: note.subject_id || null,
        subject_name: note.subject_name || '未分类',
        note_type: note.note_type || 'text',
        title: note.title,
        content: note.content || '',
        file_path: note.file_path || null,
        file_name: note.file_name || null,
        file_mime: note.file_mime || null,
        file_size: note.file_size || null,
        source_device: note.source_device || 'web',
        updated_at: new Date().toISOString()
      };
      if (note.created_at) row.created_at = note.created_at;
      await this.rest('study_notes?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row)
      });
      this.broadcastPing('notes');
    }

    async deleteNote(note) {
      if (note && note.file_path) {
        try {
          await fetch(`${this.url}/storage/v1/object/${STORAGE_BUCKET}`, {
            method: 'DELETE',
            headers: {
              apikey: this.key,
              Authorization: `Bearer ${this.key}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ prefixes: [note.file_path] })
          });
          await BlobCache.remove(note.file_path);
        } catch (_) {}
      }
      const id = typeof note === 'string' ? note : note.id;
      await this.rest(`study_notes?id=eq.${encodeURIComponent(id)}&sync_code=eq.${encodeURIComponent(this.syncCode)}`, {
        method: 'DELETE'
      });
      this.broadcastPing('notes');
    }

    async uploadFile(file, noteId, onProgress) {
      const folderHash = await sha256Hex(this.syncCode);
      const extMatch = (file.name || '').match(/\.[a-zA-Z0-9]{1,8}$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : '';
      const safeKey = `${folderHash}/${noteId}${ext}`;
      const mime = file.type || (ext === '.pdf' ? 'application/pdf' : 'application/octet-stream');

      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const encodedPath = safeKey.split('/').map(encodeURIComponent).join('/');
        xhr.open('POST', `${this.url}/storage/v1/object/${STORAGE_BUCKET}/${encodedPath}`, true);
        xhr.setRequestHeader('apikey', this.key);
        xhr.setRequestHeader('Authorization', `Bearer ${this.key}`);
        xhr.setRequestHeader('Content-Type', mime);
        xhr.setRequestHeader('x-upsert', 'true');
        if (xhr.upload && onProgress) {
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) {
              onProgress(Math.round((evt.loaded / evt.total) * 100));
            }
          };
        }
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve();
          else reject(new Error(`上传失败 (${xhr.status}): ${xhr.responseText}`));
        };
        xhr.onerror = () => reject(new Error('网络异常，文件上传失败'));
        xhr.send(file);
      });

      await BlobCache.put(safeKey, file);
      return {
        file_path: safeKey,
        file_name: file.name,
        file_mime: mime,
        file_size: file.size
      };
    }

    async getFileBlob(filePath, expectedMime) {
      const cached = await BlobCache.get(filePath);
      if (cached) {
        return expectedMime && cached.type !== expectedMime
          ? new Blob([cached], { type: expectedMime })
          : cached;
      }
      const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
      const res = await fetch(`${this.url}/storage/v1/object/authenticated/${STORAGE_BUCKET}/${encodedPath}`, {
        headers: {
          apikey: this.key,
          Authorization: `Bearer ${this.key}`
        }
      });
      if (!res.ok) {
        throw new Error(`下载附件失败 (${res.status})`);
      }
      const rawBlob = await res.blob();
      const finalBlob = expectedMime ? new Blob([rawBlob], { type: expectedMime }) : rawBlob;
      await BlobCache.put(filePath, finalBlob);
      return finalBlob;
    }

    async connectRealtime() {
      this.disconnectRealtime();
      if (!global.WebSocket || !this.syncCode) return;
      const hash = await sha256Hex(this.syncCode);
      this.roomTopic = `realtime:study_room_${hash.slice(0, 20)}`;
      const wsBase = this.url.replace(/^http/, 'ws');
      const wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(this.key)}&vsn=1.0.0`;

      try {
        const ws = new WebSocket(wsUrl);
        this.ws = ws;
        ws.onopen = () => {
          this._setOnline(true);
          this._sendWs({
            topic: this.roomTopic,
            event: 'phx_join',
            payload: {
              config: {
                broadcast: { self: false, ack: false }
              }
            },
            ref: String(this.refCounter++)
          });
          this.wsHeartbeat = setInterval(() => {
            this._sendWs({
              topic: 'phoenix',
              event: 'heartbeat',
              payload: {},
              ref: String(this.refCounter++)
            });
          }, 25000);
        };
        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.event === 'broadcast' && msg.payload && msg.payload.event === 'sync_ping') {
              this.onRemoteChange(msg.payload.payload || {});
            }
          } catch (_) {}
        };
        ws.onclose = () => {
          clearInterval(this.wsHeartbeat);
          this.wsReconnect = setTimeout(() => this.connectRealtime(), 6000);
        };
        ws.onerror = () => {};
      } catch (_) {}
    }

    _sendWs(obj) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(obj));
      }
    }

    broadcastPing(scope) {
      this._sendWs({
        topic: this.roomTopic,
        event: 'broadcast',
        payload: {
          type: 'broadcast',
          event: 'sync_ping',
          payload: { scope, ts: Date.now() }
        },
        ref: String(this.refCounter++)
      });
    }

    disconnectRealtime() {
      clearInterval(this.wsHeartbeat);
      clearTimeout(this.wsReconnect);
      if (this.ws) {
        try {
          this.ws.onclose = null;
          this.ws.close();
        } catch (_) {}
        this.ws = null;
      }
    }
  }

  global.StudyFlowSync = {
    StudySyncEngine,
    BlobCache,
    sha256Hex,
    timeId,
    localDateStr,
    normalizeSyncCode,
    DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_KEY
  };
})(window);
