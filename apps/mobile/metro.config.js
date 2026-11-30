// Metro config for Stelix — keep the watcher inside apps/mobile only.
//
// The repo is a monorepo, and Expo otherwise expands Metro's watch scope
// to the workspace root, which watches the whole tree (contracts, admin,
// keeper, node_modules everywhere). On Android / Termux the inotify cap
// (fs.inotify.max_user_watches, typically 8192) is exhausted and Metro
// crashes with ENOSPC. Limiting watchFolders to this app is the fix.
// EXPO_NO_METRO_WORKSPACE_ROOT=1 does the same thing from the command line.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Only watch this app folder, never the monorepo root.
config.watchFolders = [__dirname];

// Circle SDK: INSTALLED again (2026-11-29, @circle-fin/
// w3s-pw-react-native-sdk 2.2.9) for the EAS build — the old
// blockList below was removed so Metro can bundle it there. The SDK
// is only ever loaded by a dynamic import in src/lib/circle.ts
// (loadCircleSdk), never statically. Expo Go does not ship the
// native module, so Circle stays unavailable there; that breakage is
// expected and accepted by the user — the EAS build is the
// supported path.
// Circle Web SDK (2026-11-30): @circle-fin/w3s-pw-web-sdk requires
// `jsonwebtoken` -> `jws`, and `jws` calls `util.inherits` /
// `util.format` at module-evaluation time. Metro's web build resolves
// Node's `util` builtin to an EMPTY object (no inherits, no format),
// so the SDK module threw `TypeError: r(...).inherits is not a
// function` on load and the Circle screen could never start on web
// (probe -> 'sdk-missing', no iframe ever appended, no console error
// because the probe swallows it). Map `util` to the real `util`
// npm package (browser polyfill of Node's util — it ships inherits
// + format) so the SDK evaluates. The same empty-shim problem hits
// `stream` (jws does `util.inherits(DataStream, require('stream'))`,
// and Metro's `stream` is also `{}`), so `stream` maps to the local
// dependency-free shim in ./shims/stream.js (the PIN flow never
// instantiates a stream). These mappings are web-only in effect: the
// native bundle never imports the Web SDK.
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules ?? {}),
  util: require.resolve('util/util.js'),
  stream: require.resolve('./shims/stream.js'),
};

module.exports = config;
