import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {launch, wait} from "./chrome.mjs";
const manual = process.argv.includes("--manual");
const manualSmoke = process.argv.includes("--manual-smoke");
const windowed = manual || process.argv.includes("--window");
const base = fs.realpathSync(os.tmpdir());
const profile = fs.mkdtempSync(path.join(base, "zsj-integrated-"));
let browser;
try {
  browser = await launch(profile, windowed);
  console.log(browser.version + " · extension-integrated · 외부 DNS 차단");
  const tab = await browser.newTab(false,true);
  await tab.go("synthetic-a");
  const width = await browser.evaluate(tab.session,"innerWidth");
  const panel = await tab.panel();
  const page = code => browser.evaluate(panel.view,code);
  await wait(()=>page('!!document.querySelector(".screen-list")'),"패널 방 연결");
  assert.equal(await page('document.querySelector("#room-name:not([hidden])")?.textContent'),"대화방에 연결되었습니다.");
  assert.equal(await page('document.body.innerText.includes("synthetic-a")'),false);
  assert.equal(await page('document.querySelector(".room-bar small").textContent'),"현재 버전은 수동 기록을 지원합니다. 자동 수집은 제공되지 않습니다.");
  const manifest = await page("chrome.runtime.getManifest()");
  assert.equal(manifest.version,"0.7.5");
  assert.deepEqual(manifest.permissions,["sidePanel"]);
  assert.deepEqual(manifest.host_permissions,["https://zeta-ai.io/*"]);
  console.log("PASS A 실제 Chrome 사이드 패널 열기·검증된 A방");
  if (process.argv.includes("--event-safety")) {
    const {observe} = await import("./scenarios.mjs");
    const {exerciseEventSafety} = await import("./event-safety.mjs");
    await exerciseEventSafety(await observe(browser,panel));
  } else if (manual || manualSmoke) {
    const {observe} = await import("./scenarios.mjs");
    const {installControls, exerciseManual} = await import("./multi.mjs");
    const fixturePage = await observe(browser,panel);
    await installControls(fixturePage);
    if (manualSmoke) {
      await exerciseManual(fixturePage);
    } else {
      console.log("실제 사이드 패널 위 ‘합성 후보 연습’에서 A → B → A → 수정 → 삭제를 확인하세요. 확인을 마치면 전용 Chrome 창을 닫으세요.");
      await browser.exited;
    }
  } else {
    const {exercise} = await import("./scenarios.mjs");
    const expected = await exercise(browser,tab,panel,width,windowed);
    await browser.close();
    browser = await launch(profile, windowed);
    const again = await browser.newTab(false,true);
    await again.go("synthetic-a");
    const reopened = await again.panel();
    await wait(()=>browser.evaluate(reopened.view,'!!document.querySelector(".screen-list")'),"재시작 연결");
    const room = await browser.evaluate(reopened.view,'ZetaJournal.createRoomStorage().loadRoom("synthetic-a")');
    assert.deepEqual(room,expected);
    console.log("PASS Chrome 재시작 후 방 전체 스냅샷·수동값·근거·후보·나이 보존");
  }
} finally {
  await browser?.close();
  if (path.dirname(fs.realpathSync(profile)) === base && path.basename(profile).startsWith("zsj-integrated-")) {
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}
