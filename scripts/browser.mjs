// Launch headless Chromium for Playwright on this WSL box. System libs (nss, nspr, alsa) are not
// installed system-wide, so they live in ~/.local/pwlibs (extracted .debs) and go on LD_LIBRARY_PATH.
// Use this from every Playwright script:  import { launchBrowser } from './browser.mjs';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

export function browserEnv() {
  const lib = `${homedir()}/.local/pwlibs/root/usr/lib/x86_64-linux-gnu`;
  const env = { ...process.env };
  if (existsSync(lib)) env.LD_LIBRARY_PATH = [lib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  return env;
}

export function launchBrowser(extraArgs = []) {
  return chromium.launch({
    env: browserEnv(),
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader', ...extraArgs],
  });
}
