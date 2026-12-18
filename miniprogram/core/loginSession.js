let current = null;

function get() {
  if (current && current.expiresAt <= Date.now()) current = null;
  return current;
}

function save(value) {
  current = value;
}

function clear() {
  current = null;
}

module.exports = { get, save, clear };
