// Intent (backlog F74): with HERC_WWW_HOST set, the www host gets its own Caddy site that redirects permanently to the
// main address; without it there is no www site, and Caddy would reject an empty site address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const render = (env) => execFileSync('sh', ['deploy/caddy-config.sh'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });

// Alpha review F75: the proxy's body limit (8 MB) must stay above the app's 5 MB (MAX_BODY in src/server.js), so the app's own 413 reaches the person.
const MAIN = '\trequest_body {\n\t\tmax_size 8MB\n\t}\n\treverse_proxy 127.0.0.1:4180\n}\n';
// The global block comes first and turns off the admin API (no authentication on localhost:2019) and config persistence.
const GLOBAL = '{\n\tadmin off\n\tpersist_config off\n}\n';

test('the www host gets its own site that redirects to the main address', () => {
  assert.equal(
    render({ HERC_DOMAIN: 'main.example.test', HERC_WWW_HOST: 'www.example.test' }),
    `${GLOBAL}main.example.test {\n${MAIN}www.example.test {\n\tredir https://main.example.test{uri} permanent\n}\n`,
  );
});

test('without HERC_WWW_HOST only the main address is served, with the admin API off', () => {
  assert.equal(render({ HERC_DOMAIN: 'main.example.test' }), `${GLOBAL}main.example.test {\n${MAIN}`);
});

// HERC-249 part frame-domain: the frame domain is a site of its own with its own certificate, proxied to the same app; the app tells the names apart by Host.
test('HERC_FRAME_DOMAIN gets its own site that proxies to the app, after the www site', () => {
  assert.equal(
    render({ HERC_DOMAIN: 'main.example.test', HERC_WWW_HOST: 'www.example.test', HERC_FRAME_DOMAIN: 'frames.example.net' }),
    `${GLOBAL}main.example.test {\n${MAIN}www.example.test {\n\tredir https://main.example.test{uri} permanent\n}\nframes.example.net {\n\treverse_proxy 127.0.0.1:4180\n}\n`,
  );
  assert.equal(render({ HERC_DOMAIN: 'main.example.test', HERC_FRAME_DOMAIN: '' }), `${GLOBAL}main.example.test {\n${MAIN}`);
});
