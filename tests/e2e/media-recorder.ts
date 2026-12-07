import type { BrowserContext, Page } from "@playwright/test";

/**
 * Grants microphone permission where Playwright exposes it. Firefox
 * rejects `microphone` as an unknown permission name (headless
 * Firefox handles capture devices differently); Chromium/WebKit
 * grant normally. Swallowing only that unsupported-permission case
 * keeps voice specs runnable cross-browser.
 */
export async function grantMicrophonePermission(
  context: BrowserContext,
): Promise<void> {
  try {
    await context.grantPermissions(["microphone"]);
  } catch {
    // Unsupported permission name on this browser (e.g. Firefox).
  }
}

/**
 * Deterministic "recording really started" wait for the voice specs.
 *
 * The chat composer shows "Stop recording" as soon as browser
 * dictation starts (instant in Chromium), but the MediaRecorder
 * behind native transcription starts asynchronously after
 * `getUserMedia`. Clicking Stop in between takes the dictation-only
 * path: no clip is transcribed and the UI reports "No speech
 * detected" instead of calling `/api/transcribe`.
 *
 * `trackMediaRecorderStart` installs an init script that flags when
 * `MediaRecorder.prototype.start` is first called;
 * `waitForMediaRecorderStart` waits for that flag. Call the tracker
 * before navigating to `/chat`.
 */
export async function trackMediaRecorderStart(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __e2eMediaRecorderStarted?: boolean;
      __e2eMediaRecorderStartedAt?: number;
      __e2eMediaRecorderHasData?: boolean;
    };
    const original = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (
      this: MediaRecorder,
      ...args: Parameters<MediaRecorder["start"]>
    ) {
      w.__e2eMediaRecorderStarted = true;
      w.__e2eMediaRecorderStartedAt = performance.now();
      this.addEventListener("dataavailable", (event) => {
        if (event.data && event.data.size > 0) {
          w.__e2eMediaRecorderHasData = true;
        }
      });
      return original.apply(this, args);
    };
  });
}

export async function waitForMediaRecorderStart(page: Page): Promise<void> {
  // Ready = recorder started AND (first data chunk seen OR >=3s of
  // audio elapsed since start). Chromium flushes data on stop, so the
  // time-based branch covers it. WebKit needs ~seconds of encoded
  // audio before stop yields a non-empty clip: probed at 500ms the
  // clip was 0 bytes ("No audio was recorded", transcribe never
  // called); at ~3.5s the clip transcribed correctly.
  await page.waitForFunction(() => {
    const w = window as unknown as {
      __e2eMediaRecorderStarted?: boolean;
      __e2eMediaRecorderStartedAt?: number;
      __e2eMediaRecorderHasData?: boolean;
    };
    if (!w.__e2eMediaRecorderStarted) return false;
    if (w.__e2eMediaRecorderHasData) return true;
    const startedAt = w.__e2eMediaRecorderStartedAt;
    return startedAt !== undefined && performance.now() - startedAt >= 3000;
  });
}

/**
 * Voice *capture* needs a fake microphone. Chromium gets one via
 * launch flags in playwright.config; Playwright Firefox headless has
 * no fake media device and no `microphone` permission grant
 * (`getUserMedia` never resolves — verified by probe), so capture
 * specs skip there with this reason instead of timing out.
 */
export const FIREFOX_VOICE_CAPTURE_SKIP_REASON =
  "Firefox headless has no fake microphone (getUserMedia never resolves; microphone permission unsupported by Playwright Firefox) — voice capture specs run on Chromium/WebKit";
