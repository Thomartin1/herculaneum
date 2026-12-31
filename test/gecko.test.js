// The Firefox version gate (HERC-249 part firefox-native): which User-Agents are Gecko, and which version they name.
// The strings are what each browser sends; the intent is the task's words: Firefox desktop, Android, ESR and Firefox on iOS (WebKit, keeps the sealed route).
import test from 'node:test';
import assert from 'node:assert/strict';
import { geckoMajor, geckoNative, GECKO_NATIVE_FROM } from '../src/ui.js';

const UA = {
  desktopMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:134.0) Gecko/20100101 Firefox/134.0',
  desktopLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
  esr115: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/115.0',
  android: 'Mozilla/5.0 (Android 14; Mobile; rv:134.0) Gecko/134.0 Firefox/134.0',
  fxios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/134.0 Mobile/15E148 Safari/605.1.15',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
};
const ask = (ua, extra = {}) => ({ 'user-agent': ua, ...extra });

test('the Firefox major version is read from Firefox desktop, Android and ESR User-Agents', () => {
  assert.equal(geckoMajor(ask(UA.desktopMac)), 134);
  assert.equal(geckoMajor(ask(UA.desktopLinux)), 128);
  assert.equal(geckoMajor(ask(UA.esr115)), 115, 'ESR 115 says rv:109.0, the Firefox/ number is its version');
  assert.equal(geckoMajor(ask(UA.android)), 134);
});

test('Firefox on iOS, Safari, Chrome and a missing or odd User-Agent are not Firefox', () => {
  for (const ua of [UA.fxios, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X; rv:134.0) AppleWebKit/605.1.15 (KHTML, like Gecko) Gecko/20100101 Firefox/134.0 FxiOS/134.0', UA.safari, UA.chrome, '', 'Firefox/200.0', 'Mozilla/5.0 (X11; rv:300.0) Gecko/20100101 Firefox/128.0']) assert.equal(geckoMajor(ask(ua)), null, ua);
  assert.equal(geckoMajor({}), null);
  assert.equal(geckoMajor(ask(UA.desktopMac, { 'sec-ch-ua': '"Chromium";v="152"' })), null, 'a browser that sends Sec-CH-UA is Chromium, whatever it says');
});

test('the gate is empty in the code, so no Firefox gets the native route', () => {
  assert.equal(GECKO_NATIVE_FROM, null);
  assert.equal(geckoNative(ask(UA.desktopMac), { secondSite: true }), false);
});

test('the native route needs the gate set, a version at or above it, and a frame from the second domain', () => {
  const on = (ua, from, secondSite = true) => geckoNative(ask(ua), { from, secondSite });
  assert.equal(on(UA.desktopMac, 134), true, 'at the gate');
  assert.equal(on(UA.desktopMac, 120), true, 'above the gate');
  assert.equal(on(UA.desktopMac, 135), false, 'below the gate');
  assert.equal(on(UA.esr115, 128), false, 'ESR below the gate');
  assert.equal(on(UA.desktopMac, 134, false), false, 'a same-site frame keeps the sealed route');
  assert.equal(on(UA.fxios, 1), false, 'Firefox on iOS keeps the sealed route');
  assert.equal(on(UA.desktopMac, null), false, 'no gate');
});
