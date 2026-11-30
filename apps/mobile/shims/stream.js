// Minimal Node `stream` base class for the web bundle (2026-11-30).
//
// Metro resolves Node's `stream` builtin to an EMPTY object on web, so
// `jws` (via jsonwebtoken, via the Circle Web SDK) threw
// `TypeError: Object prototype may only be an Object or null: undefined`
// at `util.inherits(DataStream, Stream)` — the required `stream` module
// exported nothing, so the superclass was undefined and
// `Object.create(undefined.prototype)` threw. That killed the whole
// Web SDK import, so the Circle screen could never start on web.
//
// Only the base class is needed: jws subclasses it at module load, and
// the Circle web PIN flow never instantiates a stream (no JWT signing
// or verification happens in the browser — the SDK only decodes).
// Dependency-free on purpose: requiring `events` would risk the same
// empty-shim failure one level down.
class Stream {
  constructor() {
    this._listeners = Object.create(null);
  }

  on(event, fn) {
    const list = (this._listeners[event] = this._listeners[event] || []);
    list.push(fn);
    return this;
  }

  once(event, fn) {
    const self = this;
    function wrapper(...args) {
      self.removeListener(event, wrapper);
      fn.apply(self, args);
    }
    return this.on(event, wrapper);
  }

  removeListener(event, fn) {
    const list = this._listeners[event];
    if (!list) return this;
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
    return this;
  }

  emit(event, ...args) {
    const list = this._listeners[event];
    if (!list) return false;
    for (const fn of list.slice()) fn.apply(this, args);
    return true;
  }

  pipe(dest) {
    this.on('data', (chunk) => {
      if (typeof dest.write === 'function') dest.write(chunk);
      else dest.emit('data', chunk);
    });
    this.on('end', () => {
      if (typeof dest.end === 'function') dest.end();
    });
    this.on('error', (err) => dest.emit('error', err));
    return dest;
  }
}

module.exports = Stream;
module.exports.Stream = Stream;
module.exports.default = Stream;
