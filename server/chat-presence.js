// Who is online. In memory: it is about open connections, and the server runs as one instance.

/** A reload or a new token reconnects within seconds; nobody should see that as going offline. */
const OFFLINE_AFTER_MS = 8_000;
/** More changes than a person makes. Further ones wait for the next period. */
const MAX_CHANGES = 20;
const PERIOD_MS = 10_000;

export function createPresence(broadcast, { offlineAfterMs = OFFLINE_AFTER_MS } = {}) {
  /** user id -> { connections: Map<connection id, 'active' | 'away'>, shown, timer } */
  const people = new Map();

  const publish = (userId, state) => broadcast('presence:update', { userId, state });

  function refresh(userId, person) {
    // Active on one device is active.
    const state = [...person.connections.values()].includes('active') ? 'active' : 'away';
    if (person.shown === state) return;
    person.shown = state;
    publish(userId, state);
  }

  return {
    /** Registers a connection and returns how to report a change and how to end it. */
    connect(userId, connectionId) {
      let person = people.get(userId);
      if (!person) people.set(userId, (person = { connections: new Map(), shown: null, timer: null }));
      clearTimeout(person.timer);
      person.timer = null;
      person.connections.set(connectionId, 'active');
      refresh(userId, person);
      let changes = 0;
      let periodEnds = 0;
      return {
        set(active) {
          if (!person.connections.has(connectionId)) return;
          const now = Date.now();
          if (now > periodEnds) {
            periodEnds = now + PERIOD_MS;
            changes = 0;
          }
          changes += 1;
          if (changes > MAX_CHANGES) return;
          person.connections.set(connectionId, active ? 'active' : 'away');
          refresh(userId, person);
        },
        end() {
          person.connections.delete(connectionId);
          if (person.connections.size > 0) return refresh(userId, person);
          person.timer = setTimeout(() => {
            people.delete(userId);
            publish(userId, 'offline');
          }, offlineAfterMs);
          person.timer.unref?.();
        },
      };
    },
    /** Everybody who is online: { user id: 'active' | 'away' }. */
    snapshot: () => Object.fromEntries([...people].map(([id, p]) => [id, p.shown])),
  };
}
