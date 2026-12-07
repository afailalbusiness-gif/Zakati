/* Zakati Service Worker - Clean Notifications & Scheduled Checks */
const SW_DB_NAME = 'zakati_sw_db';
const SW_STORE = 'schedules';

function formatPlainNotification(payload) {
  const fallbackTitle = 'تذكير زَكاتي';
  if (!payload || typeof payload !== 'object') {
    return { title: fallbackTitle, body: '' };
  }
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim()
    : fallbackTitle;

  let body = '';
  if (typeof payload.body === 'string' && payload.body.trim()) {
    body = payload.body.trim();
  } else if (payload.amt !== undefined && payload.cur) {
    const amtFormatted = Number(payload.amt).toLocaleString('en-US');
    body = 'حان موعد إخراج زكاة مالك البالغ ' + amtFormatted + ' ' + String(payload.cur) + ' لتمام الحول الهجري';
  }
  return { title, body };
}

function openSwDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('No IndexedDB'));
      return;
    }
    const req = indexedDB.open(SW_DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(SW_STORE)) {
        db.createObjectStore(SW_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveScheduleToDb(items) {
  try {
    const db = await openSwDb();
    const tx = db.transaction(SW_STORE, 'readwrite');
    const store = tx.objectStore(SW_STORE);
    store.put({ key: 'reminders', items: Array.isArray(items) ? items : [], updated: Date.now() });
  } catch (e) {
    // Ignore storage errors silently in restricted contexts
  }
}

function getLocalDateKeySw(ts) {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

async function checkStoredSchedules() {
  try {
    const db = await openSwDb();
    const record = await new Promise((resolve) => {
      const tx = db.transaction(SW_STORE, 'readonly');
      const req = tx.objectStore(SW_STORE).get('reminders');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    if (!record || !Array.isArray(record.items)) return;

    const sentRecord = await new Promise((resolve) => {
      const tx = db.transaction(SW_STORE, 'readonly');
      const req = tx.objectStore(SW_STORE).get('sentMap');
      req.onsuccess = () => resolve((req.result && req.result.map) || {});
      req.onerror = () => resolve({});
    });

    const now = Date.now();
    const todayKey = getLocalDateKeySw(now);
    let sentChanged = false;
    let itemsChanged = false;

    for (const item of record.items) {
      if (!item || !item.id || !item.dueTs || now < item.dueTs) continue;
      if (item.kind === 'fitr' && now > (item.dueTs + 3 * 86400000)) continue;
      const sentKey = String(item.id) + '_' + todayKey;
      if (sentRecord[sentKey]) continue;

      const msg = formatPlainNotification(item);
      if (msg.body) {
        await self.registration.showNotification(msg.title, {
          body: msg.body,
          tag: String(item.tag || item.id),
          renotify: true,
          dir: item.dir === 'ltr' ? 'ltr' : 'rtl',
          lang: item.lang || 'ar'
        });
        sentRecord[sentKey] = now;
        sentChanged = true;

        if (item.kind === 'daily_price') {
          const nextD = new Date(now);
          nextD.setDate(nextD.getDate() + 1);
          nextD.setHours(8, 0, 0, 0);
          item.dueTs = nextD.getTime();
          itemsChanged = true;
        }
      }
    }

    if (sentChanged || itemsChanged) {
      const tx = db.transaction(SW_STORE, 'readwrite');
      const store = tx.objectStore(SW_STORE);
      if (sentChanged) store.put({ key: 'sentMap', map: sentRecord });
      if (itemsChanged) store.put({ key: 'reminders', items: record.items, updated: Date.now() });
    }
  } catch (e) {
    // Ignore errors silently
  }
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.clients.claim().then(() => checkStoredSchedules())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SHOW_NOTIFICATION') {
    const msg = formatPlainNotification(data.payload || data);
    if (msg.body) {
      event.waitUntil(
        self.registration.showNotification(msg.title, {
          body: msg.body,
          icon: 'icon.png',
          badge: 'icon.png',
          tag: String(data.tag || 'zakati-alert'),
          renotify: true,
          dir: data.dir === 'ltr' ? 'ltr' : 'rtl',
          lang: data.lang || 'ar'
        })
      );
    }
  } else if (data.type === 'SYNC_SCHEDULE') {
    event.waitUntil(saveScheduleToDb(data.items).then(() => checkStoredSchedules()));
  } else if (data.type === 'CHECK_DUE') {
    event.waitUntil(checkStoredSchedules());
  }
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'mizan-zakat-check') {
    event.waitUntil(checkStoredSchedules());
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'mizan-zakat-check') {
    event.waitUntil(checkStoredSchedules());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    })
  );
});
