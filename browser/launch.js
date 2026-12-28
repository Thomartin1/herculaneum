// Chrome for Testing from Playwright (channel 'chromium'), never the installed Google Chrome: Chrome's code-sign clone
// (MacAppCodeSignClone) hard-links the app's executable once per launch and test browsers that stop without a clean close leave
// clones behind, which later fail to launch with "Library not loaded". Chrome for Testing is built without the clone (crbug.com/379125944).
// The channel also makes headless run the full browser, as `npx playwright-core install --no-shell chromium` installs it.
import { chromium } from 'playwright-core';

export const CHROME = { channel: 'chromium', headless: true };
export const launchChrome = (options = {}) => chromium.launch({ ...CHROME, ...options });
export const launchChromeProfile = (dir, options = {}) => chromium.launchPersistentContext(dir, { ...CHROME, ...options });
export const chromePath = () => chromium.executablePath();
