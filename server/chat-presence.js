// Who is online. In memory: it is about open connections, and the server runs as one instance.

/** A reload or a new token reconnects within seconds; nobody should see that as going offline. */
const OFFLINE_AFTER_MS = 8_000;
/** More changes than a person makes. Further ones wait for the next period. */
const MAX_CHANGES = 20;
const PERIOD_MS = 10_000;

export function createPresence(broadcast, { offlineAfterMs = OFFLINE_AFTER_MS } = {}) {
  /** user id -> { connections: Map<connection id, 'active' | 'away'>, shown, timer, jams: Set<connection id>, inJam, jamTimer } */
  const people = new Map();

  const publish = (userId, state) => broadcast('presence:update', { userId, state });

  function refresh(userId, person) {
    // Active on one device is active.
    const state = [...person.connections.values()].includes('active') ? 'active' : 'away';
    if (person.shown === state) return;
    person.shown = state;
    publish(userId, state);
  }

  function refreshJam(userId, person) {
    const inJam = person.jams.size > 0;
    if (person.inJam === inJam) return;
    person.inJam = inJam;
    broadcast('presence:jam', { userId, inJam });
  }

  return {
    /** Registers a connection and returns how to report a change and how to end it. */
    connect(userId, connectionId) {
      let person = people.get(userId);
      if (!person) people.set(userId, (person = { connections: new Map(), shown: null, timer: null, jams: new Set(), inJam: false, jamTimer: null }));
      clearTimeout(person.timer);
      person.timer = null;
      person.connections.set(connectionId, 'active');
      refresh(userId, person);
      let changes = 0;
      let periodEnds = 0;
      const mayChange = () => {
        if (!person.connections.has(connectionId)) return false;
        const now = Date.now();
        if (now > periodEnds) {
          periodEnds = now + PERIOD_MS;
          changes = 0;
        }
        changes += 1;
        return changes <= MAX_CHANGES;
      };
      return {
        /** In a Jam or not. Which one is nobody's business: it may be in a private conversation. */
        setJam(inJam) {
          if (!mayChange()) return;
          if (inJam) person.jams.add(connectionId);
          else person.jams.delete(connectionId);
          refreshJam(userId, person);
        },
        set(active) {
          if (!mayChange()) return;
          person.connections.set(connectionId, active ? 'active' : 'away');
          refresh(userId, person);
        },
        end() {
          person.connections.delete(connectionId);
          // A new token reconnects while the Jam goes on, and says so again.
          if (person.jams.delete(connectionId)) {
            clearTimeout(person.jamTimer);
            person.jamTimer = setTimeout(() => refreshJam(userId, person), offlineAfterMs);
            person.jamTimer.unref?.();
          }
          if (person.connections.size > 0) return refresh(userId, person);
          person.timer = setTimeout(() => {
            people.delete(userId);
            clearTimeout(person.jamTimer);
            refreshJam(userId, person);
            publish(userId, 'offline');
          }, offlineAfterMs);
          person.timer.unref?.();
        },
      };
    },
    /** Everybody who is online: { user id: 'active' | 'away' }. */
    snapshot: () => Object.fromEntries([...people].map(([id, p]) => [id, p.shown])),
    /** The user ids of everybody in a Jam. */
    inJam: () => [...people].filter(([, p]) => p.inJam).map(([id]) => id),
  };
}
