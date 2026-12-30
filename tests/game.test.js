// Fake Bloom の自動テスト。依存なし（Node 18+ の node:test を使用）。
// 実行方法: リポジトリのルートで `node --test tests/game.test.js`
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadGame } = require("./harness");

const BASE_SETTINGS = { fakeCount: "2", bomber: "off", sound: "off", difficulty: "normal" };

// 決定的な乱数（mulberry32）。勝率のシミュレーションを再現可能にする。
function seededRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 全員を村ガールに戻す（役職固定テストの土台）。人間以外のプレイヤーを返す。
function resetToVillagers(FB) {
  const s = FB.state;
  s.players.forEach((p) => {
    p.roleKey = "villager";
    p.fakeDisplayRoleKey = null;
    // 隠し個体フラグも落とす（役職を固定するテストで占い師の判定が
    // ズレないようにする）。
    p.clumsy = false;
    p.alive = true;
    p.suspicion = 0;
  });
  return s.players.filter((p) => p.id !== FB.state.playerId);
}

function humanOf(FB) {
  return FB.state.players[FB.state.playerId];
}

// resolveNightActions を直接呼ぶための夜行動の下ごしらえ。
function craftNight(FB, actions) {
  const s = FB.state;
  s.nightActions = actions;
  s.nightActionTypes = {};
  s.protectedTargets = new Set();
  s.bombs = [];
  s.loneFakeAbility = null;
  return s;
}

// 素朴な自動プレイヤーで1試合を最後まで回す。夜は生存中の自分以外から
// 先頭を選び、投票は最も疑念が高い生存者を選ぶ。終了時の state を返す。
// パス＆プレイでは受け渡し画面と夜の順番入力もボタン経由で進める。
function playPnpNight(FB, elements) {
  const s = FB.state;
  let guard = 0;
  while (s.phase === "night" && guard++ < 40) {
    if (s.pnpStep === "nightCover") {
      elements.get("pnpRevealBtn").onclick();
    } else if (s.pnpStep === "nightResult") {
      elements.get("pnpConfirmBtn").onclick();
    } else if (s.pnpStep === "nightNoAction") {
      elements.get("pnpConfirmBtn").onclick();
    } else if (s.pnpStep === "nightFakeConsult" || s.pnpStep === "nightFakeAgree") {
      // 合意確認のあと、能力の対象入力へ進む（フェーズ3）。
      elements.get("pnpConfirmBtn").onclick();
    } else if (s.pnpStep === "nightFakeAbility") {
      const player = FB.pnpNightCurrentPlayer();
      const target = s.players.find((p) => p.alive && p.id !== player.id && FB.ROLES[p.roleKey].faction !== "インポスター");
      s.selectedId = target.id;
      elements.get("actionBtn").onclick();
    } else if (s.pnpStep === "nightAction") {
      const player = FB.pnpNightCurrentPlayer();
      const target = s.players.find((p) => p.alive && p.id !== player.id);
      s.selectedId = target.id;
      elements.get("actionBtn").onclick();
    } else {
      throw new Error(`夜入力の想定外のステップ: ${s.pnpStep}`);
    }
  }
  assert.ok(s.phase === "morning" || s.phase === "end", `夜が解決されなかった: ${s.phase} / ${s.pnpStep}`);
}

// パス＆プレイの投票入力を自動で回す。生存中の人間が順番に投票する。
function playPnpVote(FB, elements) {
  const s = FB.state;
  let guard = 0;
  while (s.phase === "vote" && guard++ < 40) {
    if (s.pnpStep === "voteCover") {
      elements.get("pnpRevealBtn").onclick();
    } else if (s.pnpStep === "voteAction") {
      const player = FB.pnpVoteCurrentPlayer();
      const target = s.players.find((p) => p.alive && p.id !== player.id);
      s.selectedId = target.id;
      elements.get("voteBtn").onclick();
    } else {
      throw new Error(`投票入力の想定外のステップ: ${s.pnpStep}`);
    }
  }
  // 投票で最後の人間が追放された場合、夜は人間なしで即解決され朝になる。
  assert.ok(["night", "morning", "end"].includes(s.phase), `投票が解決されなかった: ${s.phase} / ${s.pnpStep}`);
}

function enterDiscussion(FB, elements) {
  FB.morningToDiscussion();
  const s = FB.state;
  if (s.mode !== "pnp") return;
  for (const id of s.humanPlayerIds) {
    if (!s.players[id].alive) continue;
    assert.equal(s.pnpStep, "morningCover");
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "morningResult");
    elements.get("pnpConfirmBtn").onclick();
  }
  assert.equal(s.phase, "discussion");
}

function playFullGame(FB, elements, maxDays = 40) {
  FB.setupGame();
  if (FB.state.mode === "pnp") {
    // 受け渡し画面を全員分進める（最後の確認で夜入力が始まる）。
    const n = FB.state.humanPlayerIds.length;
    for (let i = 0; i < n; i++) {
      elements.get("pnpRevealBtn").onclick();
      elements.get("pnpConfirmBtn").onclick();
    }
  }
  let steps = 0;
  while (FB.state.phase !== "end" && steps++ < maxDays * 4) {
    const s = FB.state;
    const alive = s.players.filter((p) => p.alive);
    const me = s.players[s.playerId];
    if (s.phase === "night") {
      if (s.mode === "pnp") playPnpNight(FB, elements);
      else {
        s.selectedId = alive.find((p) => p.id !== me.id).id;
        FB.runNight();
      }
    } else if (s.phase === "morning") {
      enterDiscussion(FB, elements);
    } else if (s.phase === "discussion") {
      FB.discussionToVote();
    } else if (s.phase === "vote") {
      if (s.mode === "pnp") playPnpVote(FB, elements);
      else {
        const candidates = alive
          .filter((p) => p.id !== me.id)
          .sort((a, b) => b.suspicion - a.suspicion);
        s.selectedId = candidates[0].id;
        FB.doVote();
      }
    } else {
      throw new Error(`未知のフェーズ: ${s.phase}`);
    }
  }
  return FB.state;
}

test("setupGame: 8人・バカ1人・占い師1人・インポスター人数が設定通り", () => {
  for (const fakeCount of ["1", "2"]) {
    const { FB } = loadGame({ seedSettings: { ...BASE_SETTINGS, fakeCount } });
    FB.setupGame();
    const s = FB.state;
    assert.equal(s.players.length, 8);
    assert.ok(s.players.every((p) => p.alive));
    assert.equal(s.phase, "night");
    assert.equal(s.day, 1);
    assert.ok(s.playerId >= 0 && s.playerId < 8);
    const count = (k) => s.players.filter((p) => p.roleKey === k).length;
    assert.equal(count("baka"), 1);
    assert.equal(count("apprenticeSeer"), 1);
    assert.equal(count("fakeGirl") + count("mimic"), Number(fakeCount));
    assert.equal(count("bomber"), 0);
    const baka = s.players.find((p) => p.roleKey === "baka");
    assert.ok(FB.ROLES[baka.fakeDisplayRoleKey]);
    assert.equal(FB.ROLES[baka.fakeDisplayRoleKey].faction, "イノセント");
  }
});

test("setupGame: ランダム設定でも構成が崩れない", () => {
  for (let i = 0; i < 20; i++) {
    const { FB } = loadGame({ seedSettings: { fakeCount: "random", bomber: "random", sound: "off", difficulty: "normal" } });
    FB.setupGame();
    const s = FB.state;
    const count = (k) => s.players.filter((p) => p.roleKey === k).length;
    const fakes = count("fakeGirl") + count("mimic");
    assert.ok(fakes === 1 || fakes === 2);
    assert.ok(count("bomber") === 0 || count("bomber") === 1);
    assert.equal(count("baka"), 1);
    assert.equal(s.players.length, 8);
  }
});

test("gameSettings: 保存された設定が読まれ、不正な値は初期値に戻る", () => {
  const { FB } = loadGame({ seedSettings: { fakeCount: "1", bomber: "on", sound: "off", difficulty: "hard" } });
  assert.equal(FB.gameSettings.fakeCount, "1");
  assert.equal(FB.gameSettings.bomber, "on");
  assert.equal(FB.gameSettings.difficulty, "hard");
  const bad = loadGame({ seedSettings: { fakeCount: "9", bomber: "maybe", sound: "loud", difficulty: "extreme" } });
  assert.equal(bad.FB.gameSettings.fakeCount, "random");
  assert.equal(bad.FB.gameSettings.bomber, "random");
  assert.equal(bad.FB.gameSettings.sound, "on");
  assert.equal(bad.FB.gameSettings.difficulty, "normal");
});

test("gameSettings: BGM は既定オフ、古い保存データでもオフになる", () => {
  const on = loadGame({ seedSettings: { ...BASE_SETTINGS, bgm: "on" } });
  assert.equal(on.FB.gameSettings.bgm, "on");
  const bad = loadGame({ seedSettings: { ...BASE_SETTINGS, bgm: "loud" } });
  assert.equal(bad.FB.gameSettings.bgm, "off");
  // bgm キー自体がない古い設定（PR #40 時点の保存データ）→ 後方互換でオフ
  const legacy = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(legacy.FB.gameSettings.bgm, "off");
});

test("BGM: AudioContext が無ければ安全な no-op、あればコードが鳴り始める", () => {
  // Node の vm サンドボックスに AudioContext は無い → 壊れず false を返す
  const noAudio = loadGame({ seedSettings: { ...BASE_SETTINGS, bgm: "on" } });
  assert.equal(noAudio.FB.startBgm(), false);
  assert.equal(noAudio.FB.isBgmPlaying(), false);
  assert.doesNotThrow(() => noAudio.FB.stopBgm());

  // FakeAudioContext あり：START 押下で BGM が始まり、2回目は重複しない
  const { FB, elements, FakeAudioContext } = loadGame({
    seedSettings: { ...BASE_SETTINGS, bgm: "on" },
    fakeAudio: true,
  });
  FakeAudioContext.instances.length = 0;
  elements.get("startBtn").onclick();
  assert.equal(FB.isBgmPlaying(), true);
  assert.equal(FakeAudioContext.instances.length, 1);
  const ctx = FakeAudioContext.instances[0];
  assert.equal(ctx.createdOscillators.length, 4, "最初のコードは4声");
  assert.equal(FB.startBgm(), false, "再生中の再スタートは無視される");
  assert.equal(ctx.createdOscillators.length, 4, "再スタートで声は増えない");
  // START をもう一度押すと initAudio が既存の AudioContext を resume する
  elements.get("startBtn").onclick();
  assert.ok(ctx.resumed, "AudioContext が resume される");
  assert.equal(ctx.createdOscillators.length, 4, "START 再押下でも声は増えない");

  // 停止するとフラグが落ち、再開できる
  FB.stopBgm();
  assert.equal(FB.isBgmPlaying(), false);
  assert.equal(FB.startBgm(), true);
  assert.equal(FB.isBgmPlaying(), true);
  FB.stopBgm();
});

test("BGM: コード進行は4コード・各4声・可聴域の周波数", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(FB.BGM_CHORDS.length, 4);
  for (const chord of FB.BGM_CHORDS) {
    assert.equal(chord.length, 4);
    for (const freq of chord) {
      assert.equal(typeof freq, "number");
      assert.ok(freq >= 100 && freq <= 1000, `周波数 ${freq} が可聴域`);
    }
  }
});

test("フルゲーム: BGM オンでも40日以内に決着する", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, bgm: "on" }, fakeAudio: true });
  elements.get("startBtn").onclick(); // BGM を実際に鳴らしながら1試合回す
  assert.equal(FB.isBgmPlaying(), true);
  const end = playFullGame(FB, elements);
  assert.equal(end.phase, "end");
  assert.ok(end.day <= 40);
  FB.stopBgm();
});

test("getEffectiveRoleKey: バカは表示役職、それ以外は本来の役職", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const baka = s.players.find((p) => p.roleKey === "baka");
  assert.equal(FB.getEffectiveRoleKey(baka), baka.fakeDisplayRoleKey);
  const seer = s.players.find((p) => p.roleKey === "apprenticeSeer");
  assert.equal(FB.getEffectiveRoleKey(seer), "apprenticeSeer");
});

test("checkWin: 勝敗条件", () => {
  const { FB } = loadGame({ seedSettings: { ...BASE_SETTINGS, bomber: "on" } });
  const killAll = (faction) =>
    FB.state.players
      .filter((p) => FB.ROLES[p.roleKey].faction === faction)
      .forEach((p) => { p.alive = false; });

  FB.setupGame();
  assert.equal(FB.checkWin(), null);

  // インポスター全滅 → イノセント勝利
  killAll("インポスター");
  assert.match(FB.checkWin(), /イノセント陣営の勝利/);

  // イノセントがインポスターと同数以下 → インポスター勝利
  FB.setupGame();
  FB.state.players
    .filter((p) => FB.ROLES[p.roleKey].faction === "イノセント")
    .slice(0, 5)
    .forEach((p) => { p.alive = false; });
  assert.match(FB.checkWin(), /インポスター陣営の勝利/);

  // ボマーだけ生存 → ボマーの単独勝利
  FB.setupGame();
  FB.state.players
    .filter((p) => p.roleKey !== "bomber")
    .forEach((p) => { p.alive = false; });
  assert.match(FB.checkWin(), /ボマーの単独勝利/);

  // ボマーが爆弾で2人以上倒して生き残り、インポスター全滅 → 横取り勝利
  FB.setupGame();
  FB.state.bombKills = 2;
  killAll("インポスター");
  assert.match(FB.checkWin(), /横取り/);
});

test("resolveNightActions: 守り手が襲撃を防ぐ／防げなければ脱落する", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "guardian";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const alive = FB.state.players.filter((p) => p.alive);

  // 守り手が被害者を守っている場合
  let s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, alive);
  assert.equal(victim.alive, true);
  assert.equal(s.nightReport.type, "blocked");

  // 守り手がいない場合（夜行動を立て直す）
  victim.alive = true;
  s = craftNight(FB, { [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, alive);
  assert.equal(victim.alive, false);
  assert.equal(victim.deathCause, "襲撃");
  assert.equal(s.nightReport.type, "eliminated");
});

test("resolveNightActions: 罠は襲撃者を道連れにし、ドクターは蘇生する", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });

  // 罠
  FB.setupGame();
  let others = resetToVillagers(FB);
  let me = humanOf(FB);
  me.roleKey = "trapper";
  let fake = others[0];
  fake.roleKey = "fakeGirl";
  let victim = others[1];
  let s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(victim.alive, false);
  assert.equal(fake.alive, false);
  assert.equal(fake.deathCause, "罠");
  assert.ok(s.trapReport);

  // 蘇生
  FB.setupGame();
  others = resetToVillagers(FB);
  me = humanOf(FB);
  me.roleKey = "doctor";
  fake = others[0];
  fake.roleKey = "fakeGirl";
  victim = others[1];
  s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(victim.alive, true);
  assert.equal(s.nightReport.type, "revived");
  assert.ok(s.doctorReport);
});

test("resolveNightActions: 見習い占い師の調査はインポスターを正しく見抜く", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  for (let i = 0; i < 20; i++) {
    FB.setupGame();
    const others = resetToVillagers(FB);
    const me = humanOf(FB);
    me.roleKey = "apprenticeSeer";
    const fake = others[0];
    fake.roleKey = "fakeGirl";
    const s = craftNight(FB, { [me.id]: fake.id });
    FB.resolveNightActions(me, fake, FB.state.players.filter((p) => p.alive));
    assert.equal(s.lastInvestigation[me.id].result, "インポスター");
    assert.equal(s.lastInvestigation[me.id].targetId, fake.id);
  }
});

test("resolveNightActions: なりすましは調査でイノセントに化けることがある", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  const results = new Set();
  for (let i = 0; i < 60; i++) {
    FB.setupGame();
    const others = resetToVillagers(FB);
    const me = humanOf(FB);
    me.roleKey = "apprenticeSeer";
    const mimic = others[0];
    mimic.roleKey = "mimic";
    const s = craftNight(FB, { [me.id]: mimic.id });
    FB.resolveNightActions(me, mimic, FB.state.players.filter((p) => p.alive));
    results.add(s.lastInvestigation[me.id].result);
  }
  // 65%でイノセントに化けるため、両方の結果が出るはず
  assert.ok(results.has("イノセント"));
  assert.ok(results.has("インポスター"));
});

test("resolveNightActions: バカの占い結果は偽物（両方の判定が出る）", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  const results = new Set();
  for (let i = 0; i < 60; i++) {
    FB.setupGame();
    const others = resetToVillagers(FB);
    const me = humanOf(FB);
    me.roleKey = "baka";
    me.fakeDisplayRoleKey = "apprenticeSeer";
    const target = others[0];
    const s = craftNight(FB, { [me.id]: target.id });
    FB.resolveNightActions(me, target, FB.state.players.filter((p) => p.alive));
    results.add(s.lastInvestigation[me.id].result);
  }
  assert.ok(results.has("イノセント"));
  assert.ok(results.has("インポスター"));
});

test("roleHtmlFor: バカには表示役職だけを見せ、「バカ」「偽表示」は出ない", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const me = humanOf(FB);
  me.roleKey = "baka";
  me.fakeDisplayRoleKey = "guardian";
  const html = FB.roleHtmlFor(me);
  assert.ok(html.includes("守り手"), `表示役職が出る: ${html}`);
  assert.ok(!html.includes("バカ"), `バカの文言が出ない: ${html}`);
  assert.ok(!html.includes("偽表示"), `偽表示の文言が出ない: ${html}`);
  // 占い師表示のバカも同じ（説明・ヒントは表示役職のもの）。
  me.fakeDisplayRoleKey = "apprenticeSeer";
  const seerHtml = FB.roleHtmlFor(me);
  assert.ok(seerHtml.includes("見習い占い師"));
  assert.ok(!seerHtml.includes("バカ"));
  // バカ以外は従来通り自分の役職が出る。
  me.roleKey = "tracker";
  me.fakeDisplayRoleKey = null;
  assert.ok(FB.roleHtmlFor(me).includes("追跡係"));
});

test("役職カードとフェーズヒント: バカは表示役職として見える", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const me = humanOf(FB);
  me.roleKey = "baka";
  me.fakeDisplayRoleKey = "apprenticeSeer";
  s.phase = "night";
  FB.updateInGameRoleCard();
  assert.equal(elements.get("roleCardName").textContent, "見習い占い師");
  assert.ok(elements.get("roleCardIcon").innerHTML.includes('data-role-info="apprenticeSeer"'), "役職カードに説明ボタン");
  assert.ok(elements.get("roleCardIcon").innerHTML.includes("🔮"), "役職カードにアイコン");
  assert.equal(elements.get("roleCardFaction").textContent, "イノセント");
  assert.ok(!FB.getPhaseHint(FB.ROLES[me.roleKey]).includes("偽表示"), "ヒントに偽表示の文言は出ない");
  assert.match(FB.getPhaseHint(FB.ROLES[me.roleKey]), /調査/);
  // 村ガール表示のバカも表示役職のカードになる。
  me.fakeDisplayRoleKey = "villager";
  FB.updateInGameRoleCard();
  assert.equal(elements.get("roleCardName").textContent, "村ガール");
  assert.ok(elements.get("roleCardIcon").innerHTML.includes('data-role-info="villager"'));
});

test("公開情報: 脱落したバカは表示役職として公開される", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  const baka = others[0];
  baka.roleKey = "baka";
  baka.fakeDisplayRoleKey = "guardian";
  const fake = others[1];
  fake.roleKey = "fakeGirl";
  const s = craftNight(FB, { [fake.id]: baka.id });
  FB.resolveNightActions(me, baka, FB.state.players.filter((p) => p.alive));
  assert.equal(baka.alive, false);
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  const reveal = lines.find((l) => l.includes("役職:"));
  assert.ok(reveal, `公開ログがある: ${lines.join(" / ")}`);
  assert.ok(reveal.includes("守り手"), `表示役職で公開される: ${reveal}`);
  assert.ok(!reveal.includes("バカ"), `実役職は出ない: ${reveal}`);
  // カードの表示も表示役職（アイコン1つ）。
  FB.draw();
  const card = elements.get("cards").children[baka.id];
  assert.ok(card.innerHTML.includes("🛡️"), `カードも表示役職アイコン: ${card.innerHTML}`);
  assert.ok(!card.innerHTML.includes("バカ"));
  assert.ok(!card.innerHTML.includes("守り手"), "カードに役職名テキストは出ない（アイコン1つ）");
  assert.match(card.getAttribute("aria-label"), /守り手、脱落済み/);
  assert.equal(FB.getPublicRoleKey(baka), "guardian");
});

test("revealMouse: バカを公開しても表示役職が出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "mouse";
  const baka = others[0];
  baka.roleKey = "baka";
  baka.fakeDisplayRoleKey = "tracker";
  FB.revealMouse(me, baka);
  assert.equal(FB.state.revealedRoles[baka.id], "tracker");
  const lines = elements.get("dialogueLog").children.map((c) => c.textContent);
  assert.ok(lines.some((l) => l.includes("追跡係")), `表示役職で公開される: ${lines.join(" / ")}`);
  assert.ok(!lines.some((l) => l.includes("バカ")), `実役職は出ない: ${lines.join(" / ")}`);
});

test("setupGame: うっかり占い師は独立役職ではなく、占い師の隠し個体になった", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.ok(!("clumsySeer" in FB.ROLES), "ROLES に clumsySeer はない");
  let clumsyGames = 0;
  const games = 200;
  for (let i = 0; i < games; i++) {
    FB.setupGame();
    const s = FB.state;
    assert.equal(s.players.filter((p) => p.roleKey === "clumsySeer").length, 0);
    assert.equal(s.players.filter((p) => p.roleKey === "apprenticeSeer").length, 1);
    const seer = s.players.find((p) => p.roleKey === "apprenticeSeer");
    assert.equal(typeof seer.clumsy, "boolean");
    if (seer.clumsy) clumsyGames++;
    // バカの表示役職にうっかり占い師は出ない。
    const baka = s.players.find((p) => p.roleKey === "baka");
    assert.notEqual(baka.fakeDisplayRoleKey, "clumsySeer");
  }
  const rate = clumsyGames / games;
  assert.ok(rate > 0.05 && rate < 0.28, `うっかり個体の出現率が 15% 目安: ${(rate * 100).toFixed(0)}%`);
});

test("resolveNightActions: うっかり個体の占い師は判定がズレる（本人には分からない）", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  // うっかり個体：インポスターを調べてもイノセント判定が出ることがある。
  const clumsyResults = new Set();
  for (let i = 0; i < 60; i++) {
    FB.setupGame();
    const others = resetToVillagers(FB);
    const me = humanOf(FB);
    me.roleKey = "apprenticeSeer";
    me.clumsy = true;
    const fake = others[0];
    fake.roleKey = "fakeGirl";
    const s = craftNight(FB, { [me.id]: fake.id });
    FB.resolveNightActions(me, fake, FB.state.players.filter((p) => p.alive));
    clumsyResults.add(s.lastInvestigation[me.id].result);
  }
  assert.ok(clumsyResults.has("イノセント"), "うっかり個体はインポスターをイノセントと誤認する");
  assert.ok(clumsyResults.has("インポスター"), "うっかり個体でも正しい判定が出ることがある");
  // 通常の占い師は従来通りインポスターを正しく見抜く（clumsy フラグなし）。
  for (let i = 0; i < 20; i++) {
    FB.setupGame();
    const others = resetToVillagers(FB);
    const me = humanOf(FB);
    me.roleKey = "apprenticeSeer";
    me.clumsy = false;
    const fake = others[0];
    fake.roleKey = "fakeGirl";
    const s = craftNight(FB, { [me.id]: fake.id });
    FB.resolveNightActions(me, fake, FB.state.players.filter((p) => p.alive));
    assert.equal(s.lastInvestigation[me.id].result, "インポスター");
  }
});

test("showResults: 結果画面でバカと うっかり個体が開示される", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const baka = s.players.find((p) => p.roleKey === "baka");
  baka.fakeDisplayRoleKey = "guardian";
  const seer = s.players.find((p) => p.roleKey === "apprenticeSeer");
  seer.clumsy = true;
  // 人間をうっかり個体の占い師にして、個人の結果文も確認する。
  s.playerId = seer.id;
  FB.showResults("🎉 イノセント陣営の勝利！インポスターを全員追放したよ！");
  const rows = elements.get("resultRows").innerHTML;
  assert.ok(rows.includes("バカ（表示：守り手）"), `バカの実役職と表示役職が開示される: ${rows}`);
  assert.ok(rows.includes("実はうっかり個体でした"), `うっかり個体が開示される: ${rows}`);
  assert.match(elements.get("resultSub").textContent, /実はうっかり個体でした/);
});

test("renderStats: 旧セーブの clumsySeer 記録は当時の名前で表示される", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  localStorage.setItem("fakeBloomStats", JSON.stringify({
    games: 3, wins: 1,
    byRole: { clumsySeer: { games: 3, wins: 1 }, apprenticeSeer: { games: 2, wins: 0 } },
    factionWins: { "イノセント": 1 }, steals: 0, streak: 0, bestStreak: 1,
  }));
  assert.doesNotThrow(() => FB.renderStats());
  const chips = elements.get("statsRoles").innerHTML;
  assert.ok(chips.includes("うっかり占い師：3戦1勝"), `旧記録が表示される: ${chips}`);
  assert.ok(chips.includes("見習い占い師：2戦0勝"), `現行役職も表示される: ${chips}`);
});

test("シミュレーション: Feign 式秘匿化でも陣営勝率は目安から大きく崩れない", () => {
  // 素朴な自動プレイヤーで回す。変更前（2026-11-12 計測）の目安は
  // イノセント 46.5% / インポスター 53.0% / ボマー 0.5%（200試合）。
  // 2026-11-15 の計測で N=60 だと 30 回中 1 回だけ判定を外した
  // （イノセント 32% / インポスター 68.3%）が、N=200 だと 16 回中
  // 0 回で、平均もイノセント 約42% / インポスター 約57% / ボマー
  // 約1% と安定していた。標本を目安と同じ 200 試合に増やし、
  // 判定幅（28〜68% / ボマー 15% 以下）は変えずに誤検出を減らす。
  const counts = { "イノセント": 0, "インポスター": 0, "ニュートラル": 0 };
  // 2026-12-23 の計測では、勝率調整案5の適用前はイノセント約39% /
  // インポスター約60% で、200試合だとばらつきだけで約1%の確率で上限
  // 68% を超えて落ちていた。判定幅は変えず、標本を 600 試合に増やし、
  // 乱数も seed 固定にして、結果が実行ごとに変わらないようにする。
  // 案5適用後のおまかせはイノセント約47%（各4,000試合計測）で、
  // 判定幅の中央付近に収まる。
  const N = 600;
  const { FB, elements, sandbox } = loadGame({ seedSettings: { fakeCount: "random", bomber: "random", sound: "off", difficulty: "normal" } });
  sandbox.Math = Object.create(Math);
  sandbox.Math.random = seededRandom(20261223);
  for (let i = 0; i < N; i++) {
    const end = playFullGame(FB, elements);
    assert.equal(end.phase, "end", `試合 #${i} が終わらなかった`);
    counts[end.winnerFaction]++;
  }
  const pure = counts["イノセント"] / N;
  const fake = counts["インポスター"] / N;
  const bomber = counts["ニュートラル"] / N;
  assert.ok(pure >= 0.28 && pure <= 0.68, `イノセント勝率 ${(pure * 100).toFixed(0)}%`);
  assert.ok(fake >= 0.28 && fake <= 0.68, `インポスター勝率 ${(fake * 100).toFixed(0)}%`);
  assert.ok(bomber <= 0.15, `ボマー勝率 ${(bomber * 100).toFixed(0)}%`);
});

test("revealMouse: インポスターを公開すると疑念が上がり、イノセントだと下がる", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "mouse";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const villager = others[1];
  villager.privateSuspicion[fake.id] = 2;
  FB.revealMouse(me, fake);
  assert.equal(fake.id in villager.privateSuspicion, false);
  assert.equal(FB.state.revealedRoles[fake.id], "fakeGirl");
  assert.equal(fake.suspicion, 8);
  assert.equal(me.mouseUsed, true);

  me.mouseUsed = false;
  FB.revealMouse(me, villager);
  assert.equal(FB.state.revealedRoles[villager.id], "villager");
  assert.equal(villager.suspicion, -5);
});

test("buildHighlights: 名場面を最大2行でまとめ、なければ日数で締める", () => {
  const { FB } = loadGame({ seedSettings: { ...BASE_SETTINGS, bomber: "on" } });
  FB.setupGame();
  const s = FB.state;
  const bomber = s.players.find((p) => p.roleKey === "bomber");
  assert.ok(bomber, "ボマーがいるはず");

  // 何も起きていない試合 → 日数のフォールバック1行
  assert.equal(FB.buildHighlights().join("\n"), `📅 ${s.day}日目で決着`);

  // 爆弾2キル・罠・蘇生・護衛が全部起きた試合 → 優先度の高い2行だけ
  s.bombKills = 2;
  s.players[0].deathCause = "罠";
  s.revives = 1;
  s.guardSaves = 3;
  const top = FB.buildHighlights();
  assert.equal(top.length, 2);
  assert.match(top[0], new RegExp(`💣 ${bomber.name}の爆弾で2人が倒れた`));
  assert.match(top[1], /🪤 罠が1回作動/);

  // 爆弾1キルだけ → 1行で出る
  s.bombKills = 1;
  s.players[0].deathCause = null;
  s.revives = 0;
  s.guardSaves = 0;
  assert.equal(FB.buildHighlights().join("\n"), `💣 ${bomber.name}の爆弾で1人が倒れた`);

  // 蘇生と護衛だけ → 両方出る
  s.bombKills = 0;
  s.revives = 2;
  s.guardSaves = 1;
  assert.equal(FB.buildHighlights().join("\n"), "💉 ドクターの蘇生で2人が助かった\n🛡️ 護衛が1回、襲撃を防いだ");
});

test("resolveNightActions: 罠・蘇生・護衛がハイライト用カウンタに残る", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });

  // 罠：襲撃者が「罠」で倒れ、ハイライトに罠の行が出る
  FB.setupGame();
  let others = resetToVillagers(FB);
  let me = humanOf(FB);
  me.roleKey = "trapper";
  let fake = others[0];
  fake.roleKey = "fakeGirl";
  let victim = others[1];
  let s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.match(FB.buildHighlights().join("\n"), /🪤 罠が1回作動/);

  // 蘇生：revives が1になり、ハイライトに蘇生の行が出る
  FB.setupGame();
  others = resetToVillagers(FB);
  me = humanOf(FB);
  me.roleKey = "doctor";
  fake = others[0];
  fake.roleKey = "fakeGirl";
  victim = others[1];
  s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(s.revives, 1);
  assert.match(FB.buildHighlights().join("\n"), /💉 ドクターの蘇生で1人が助かった/);

  // 護衛：guardSaves が1になり、ハイライトに護衛の行が出る
  FB.setupGame();
  others = resetToVillagers(FB);
  me = humanOf(FB);
  me.roleKey = "guardian";
  fake = others[0];
  fake.roleKey = "fakeGirl";
  victim = others[1];
  s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(s.guardSaves, 1);
  assert.match(FB.buildHighlights().join("\n"), /🛡️ 護衛が1回、襲撃を防いだ/);
});

test("CHAR_TALK: 8人全員が全カテゴリの口調バリエーションを持つ", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const names = FB.state.players.map((p) => p.name);
  assert.deepEqual(Object.keys(FB.CHAR_TALK).sort(), [...names].sort());
  const tiered = ["defense", "pressure"];
  const flatWithTarget = ["claimFake", "claimWhite", "claimNeutral"];
  const flatWithoutTarget = ["tracker", "observe", "bomb", "guardian", "endgame"];
  for (const name of names) {
    const talk = FB.CHAR_TALK[name];
    for (const cat of tiered) {
      for (const tier of ["low", "mid", "high"]) {
        const pool = talk[cat][tier];
        assert.ok(Array.isArray(pool) && pool.length > 0, `${name} ${cat}.${tier}`);
        for (const line of pool) {
          assert.equal(typeof line, "string");
          assert.ok(line.length > 0);
          assert.ok(line.includes("{target}"), `${name} ${cat}.${tier} には {target} が必要`);
        }
      }
    }
    for (const cat of flatWithTarget) {
      assert.ok(Array.isArray(talk[cat]) && talk[cat].length > 0, `${name} ${cat}`);
      for (const line of talk[cat]) assert.ok(line.includes("{target}"), `${name} ${cat} には {target} が必要`);
    }
    for (const cat of flatWithoutTarget) {
      assert.ok(Array.isArray(talk[cat]) && talk[cat].length > 0, `${name} ${cat}`);
      for (const line of talk[cat]) assert.ok(!line.includes("{target}"), `${name} ${cat} に {target} は不要`);
    }
  }
});

test("pickTalkLine: キャラ固有のセリフと共通テンプレートの両方が選ばれる", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const player = FB.state.players.find((p) => p.id !== FB.state.playerId);
  const charPool = FB.CHAR_TALK[player.name].observe;
  const genericPool = ["共通セリフ1", "共通セリフ2"];
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(FB.pickTalkLine(player, "observe", null, genericPool));
  assert.ok(charPool.some((l) => seen.has(l)), "キャラ固有のセリフが選ばれる");
  assert.ok(genericPool.some((l) => seen.has(l)), "共通テンプレートも選ばれる");
  // 段位付きカテゴリもキャラプールから選ばれる
  const seenTiered = new Set();
  for (let i = 0; i < 200; i++) seenTiered.add(FB.pickTalkLine(player, "defense", "high", ["共通の高セリフ"]));
  assert.ok(FB.CHAR_TALK[player.name].defense.high.some((l) => seenTiered.has(l)));
  // 知らない名前のキャラは共通テンプレートだけ
  const stranger = { name: "知らない子" };
  for (let i = 0; i < 20; i++) assert.ok(genericPool.includes(FB.pickTalkLine(stranger, "observe", null, genericPool)));
});

test("morningToDiscussion: 議論ログにキャラ別セリフが出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const names = FB.state.players.map((p) => p.name);
  // {target} を全キャラ名で置換したキャラ別セリフの集合を作る。
  const charLines = new Set();
  for (const talk of Object.values(FB.CHAR_TALK)) {
    const collect = (pool) => pool.forEach((l) => names.forEach((n) => charLines.add(l.replaceAll("{target}", n))));
    for (const tier of ["low", "mid", "high"]) { collect(talk.defense[tier]); collect(talk.pressure[tier]); }
    for (const cat of ["tracker", "observe", "claimFake", "claimWhite", "claimNeutral", "bomb", "guardian", "endgame"]) collect(talk[cat]);
  }
  let sawCharLine = false;
  let totalLines = 0;
  for (let i = 0; i < 15; i++) {
    FB.setupGame();
    const s = FB.state;
    const alive = s.players.filter((p) => p.alive);
    s.selectedId = alive.find((p) => p.id !== s.playerId).id;
    FB.runNight();
    if (s.phase !== "morning") continue;
    const before = elements.get("dialogueLog").children.length;
    FB.morningToDiscussion();
    const lines = elements.get("dialogueLog").children.slice(before).map((c) => c.textContent);
    totalLines += lines.length;
    for (const line of lines) {
      const said = line.slice(line.indexOf("：") + 1);
      if (charLines.has(said)) sawCharLine = true;
    }
  }
  assert.ok(totalLines > 0, "議論ログが出る");
  assert.ok(sawCharLine, "キャラ別セリフが議論ログに出る");
});

// 吹き出しの検証用：発言者のカードに付いた .speech-bubble を返す。
function bubbleOf(elements, playerId) {
  const card = elements.get("cards").children.find(
    (c) => c.getAttribute("data-player") === String(playerId));
  if (!card) return null;
  return card.children.find((c) => c.className === "speech-bubble") || null;
}
function allBubbles(elements) {
  return elements.get("cards").children.flatMap((c) =>
    c.children.filter((x) => x.className === "speech-bubble"));
}
// ログ行から吹き出しに入るはずのセリフ部分を取り出す。
// 議論セリフは「名前：セリフ」、マウス公開は「🐭 名前「セリフ」」形式。
function bubbleTextOf(line) {
  const m = line.match(/「(.*)」$/);
  if (m) return m[1];
  return line.slice(line.indexOf("：") + 1);
}
// 夜を1回回して議論フェーズまで進める。朝にならなかったら false。
function reachDiscussion(FB) {
  for (let i = 0; i < 15; i++) {
    FB.setupGame();
    const s = FB.state;
    const alive = s.players.filter((p) => p.alive);
    s.selectedId = alive.find((p) => p.id !== s.playerId).id;
    FB.runNight();
    if (s.phase === "morning") return true;
  }
  return false;
}

test("speech bubble: 議論の最初のセリフが発言者のカードに吹き出しで出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.ok(reachDiscussion(FB), "議論まで進まなかった");
  const before = elements.get("dialogueLog").children.length;
  FB.morningToDiscussion();
  const lines = elements.get("dialogueLog").children.slice(before).map((c) => c.textContent);
  assert.ok(lines.length > 0, "議論ログが出る");
  // 先頭の発言者のカードにだけ吹き出しが出て、セリフが入っている。
  const first = lines[0];
  const speaker = FB.state.players.find((p) => first.startsWith(`${p.name}：`) || first.startsWith(`🐭 ${p.name}「`));
  assert.ok(speaker, `先頭行の発言者が特定できない: ${first}`);
  const bubble = bubbleOf(elements, speaker.id);
  assert.ok(bubble, "発言者のカードに吹き出しがない");
  assert.equal(bubble.textContent, bubbleTextOf(first));
  assert.equal(allBubbles(elements).length, 1, "同時に表示される吹き出しは1つだけ");
  // ログへの記録は従来通り即時（全員分が残る）。
  assert.equal(elements.get("dialogueLog").children.length - before, lines.length);
});

test("speech bubble: キューが順番に処理される", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.ok(reachDiscussion(FB), "議論まで進まなかった");
  const before = elements.get("dialogueLog").children.length;
  FB.morningToDiscussion();
  const lines = elements.get("dialogueLog").children.slice(before).map((c) => c.textContent);
  assert.ok(lines.length >= 2, "キュー検証には2行以上のセリフが必要");
  const queued = FB.speechQueue.length;
  assert.ok(queued > 0, "残りのセリフがキューに残る");
  // 1件分が終わると次の発言者の吹き出しに切り替わる。
  const firstBubble = allBubbles(elements)[0];
  FB.expireSpeechBubble();
  assert.equal(FB.speechQueue.length, queued - 1);
  assert.equal(allBubbles(elements).length, 1, "切り替え後も吹き出しは1つだけ");
  assert.ok(!allBubbles(elements).includes(firstBubble), "前の吹き出しは消えている");
  const second = allBubbles(elements)[0];
  assert.ok(lines.slice(1).some((l) => bubbleTextOf(l) === second.textContent),
    "2番目の吹き出しは次のセリフのもの");
});

test("speech bubble: 議論中のマウス公開（再描画）でも表示中の吹き出しが残る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.ok(reachDiscussion(FB), "議論まで進まなかった");
  FB.morningToDiscussion();
  const firstBubble = allBubbles(elements)[0];
  assert.ok(firstBubble, "議論の吹き出しが出ていない");
  const firstText = firstBubble.textContent;
  // 表示中の吹き出しがある最中に、別の発言者がマウス公開する。
  // revealMouse は内部で draw() を呼び #cards を再構築する。
  const me = humanOf(FB);
  me.roleKey = "mouse";
  me.mouseUsed = false;
  const target = FB.state.players.find((p) => p.alive && p.id !== me.id);
  FB.revealMouse(me, target);
  // 表示中の吹き出しが発言者の新しいカードへ付け直されている。
  const kept = allBubbles(elements).find((b) => b.textContent === firstText);
  assert.ok(kept, "再描画で表示中の吹き出しが消えた");
  // キューは捨てられていない（マウス公開のセリフが後続に残る）。
  assert.ok(FB.speechQueue.length > 0, "再描画でキューが捨てられた");
  // 期限切れでキューが進み、やがてマウス公開の吹き出しが出る
  // （マウス公開のセリフはキューの末尾に入るため、直後とは限らない）。
  let sawMouse = false;
  for (let i = 0; i < 20 && !sawMouse; i++) {
    FB.expireSpeechBubble();
    const b = allBubbles(elements)[0];
    if (b && b.textContent.includes("マウス能力")) sawMouse = true;
    if (!b && FB.speechQueue.length === 0) break;
  }
  assert.ok(sawMouse, "キューを進めてもマウス公開の吹き出しが出ない");
});

test("speech bubble: マウス公開のセリフがマウスのカードに吹き出しで出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  s.phase = "discussion";
  FB.draw();
  const me = humanOf(FB);
  me.roleKey = "mouse";
  me.mouseUsed = false;
  const target = s.players.find((p) => p.alive && p.id !== me.id);
  FB.revealMouse(me, target);
  const bubble = bubbleOf(elements, me.id);
  assert.ok(bubble, "マウスのカードに吹き出しがない");
  assert.ok(bubble.textContent.includes(target.name), "吹き出しに公開対象の名前が入る");
  assert.equal(allBubbles(elements).length, 1);
});

test("speech bubble: 投票フェーズへ移ると吹き出しとキューが消える", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.ok(reachDiscussion(FB), "議論まで進まなかった");
  FB.morningToDiscussion();
  assert.equal(allBubbles(elements).length, 1, "議論中は吹き出しが出る");
  assert.ok(FB.speechQueue.length > 0, "議論中はキューが残る");
  FB.discussionToVote();
  assert.equal(FB.state.phase, "vote");
  assert.equal(allBubbles(elements).length, 0, "投票フェーズに吹き出しが残らない");
  assert.equal(FB.speechQueue.length, 0, "投票フェーズにキューが残らない");
});

test("speech bubble: 夜の個人結果では吹き出しが出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const alive = s.players.filter((p) => p.alive);
  s.selectedId = alive.find((p) => p.id !== s.playerId).id;
  FB.runNight();
  assert.ok(["morning", "end"].includes(s.phase), `夜が解決されなかった: ${s.phase}`);
  assert.equal(allBubbles(elements).length, 0, "夜の結果で吹き出しが出てはいけない");
  assert.equal(FB.speechQueue.length, 0, "夜の結果でキューが残ってはいけない");
});

test("フルゲーム: 各種設定で40日以内に必ず決着し、戦績が記録される", () => {
  const settingsList = [
    { fakeCount: "1", bomber: "off", difficulty: "easy" },
    { fakeCount: "2", bomber: "on", difficulty: "normal" },
    { fakeCount: "random", bomber: "random", difficulty: "hard" },
  ];
  for (const settings of settingsList) {
    for (let i = 0; i < 10; i++) {
      const { FB, localStorage, elements } = loadGame({ seedSettings: { ...settings, sound: "off" } });
      const end = playFullGame(FB, elements);
      assert.equal(end.phase, "end", `設定 ${JSON.stringify(settings)} #${i} が終わらなかった`);
      assert.ok(["イノセント", "インポスター", "ニュートラル"].includes(end.winnerFaction));
      assert.ok(end.day <= 40);
      // 結果画面のハイライト欄が空でないこと（フォールバック行でもよい）
      assert.ok(elements.get("resultHighlights").innerHTML.length > 0);
      const stats = JSON.parse(localStorage.getItem("fakeBloomStats"));
      assert.equal(stats.games, 1);
      assert.equal(stats.wins, end.myWin ? 1 : 0);
    }
  }
});

test("アクセシビリティ: プレイヤーカードはキーボードで選べる", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  humanOf(FB).roleKey = "apprenticeSeer";
  FB.draw();
  const cards = elements.get("cards").children;
  assert.equal(cards.length, 8);
  const me = s.players[s.playerId];
  // 占い師本人は対象外なのでタブ移動から外れる。
  for (const card of cards) {
    assert.equal(card.getAttribute("role"), "button");
    assert.equal(card.tabIndex, card === cards[me.id] ? -1 : 0);
    assert.match(card.getAttribute("aria-label"), /生存中/);
  }
  // Enter / Space で対象選択（夜フェーズ）。自分以外を選ぶ。
  const target = s.players.find((p) => p.id !== me.id);
  const card = cards[target.id];
  card.dispatch("keydown", { key: "Enter", preventDefault() {} });
  assert.equal(s.selectedId, target.id);
  s.selectedId = null;
  card.dispatch("keydown", { key: " ", preventDefault() {} });
  assert.equal(s.selectedId, target.id);
  // 関係ないキーは何もしない
  s.selectedId = null;
  card.dispatch("keydown", { key: "a", preventDefault() {} });
  assert.equal(s.selectedId, null);

  // 脱落したカードはタブ移動から外れ、aria-disabled になる
  target.alive = false;
  FB.draw();
  const deadCard = elements.get("cards").children[target.id];
  assert.equal(deadCard.tabIndex, -1);
  assert.equal(deadCard.getAttribute("aria-disabled"), "true");
  assert.match(deadCard.getAttribute("aria-label"), /脱落済み/);
});

test("アクセシビリティ: 設定ボタンは aria-pressed で選択状態を示す", () => {
  const { FB, sandbox } = loadGame({ seedSettings: { ...BASE_SETTINGS, difficulty: "hard", sound: "off" } });
  // paintSettings が読む .seg をスタブで用意する（静的 HTML のボタン相当）。
  const mkBtn = (value) => ({
    dataset: { value },
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    _attrs: {},
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) { return this._attrs[k] ?? null; },
  });
  const buttons = [mkBtn("easy"), mkBtn("normal"), mkBtn("hard")];
  const seg = { dataset: { setting: "difficulty" }, querySelectorAll: () => buttons };
  sandbox.document.querySelectorAll = (sel) => (sel === ".seg" ? [seg] : []);
  FB.paintSettings();
  assert.equal(buttons[0].getAttribute("aria-pressed"), "false");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(buttons[2].getAttribute("aria-pressed"), "true");
});

test("gameSettings: パス＆プレイ設定の既定値と不正値の扱い", () => {
  const def = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(def.FB.gameSettings.mode, "solo");
  assert.equal(def.FB.gameSettings.humanCount, "2");
  const pnp = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "5" } });
  assert.equal(pnp.FB.gameSettings.mode, "pnp");
  assert.equal(pnp.FB.gameSettings.humanCount, "5");
  const bad = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "party", humanCount: "9" } });
  assert.equal(bad.FB.gameSettings.mode, "solo");
  assert.equal(bad.FB.gameSettings.humanCount, "2");
});

test("paintSettings: 参加人数の行はパス＆プレイのときだけ表示される", () => {
  const solo = loadGame({ seedSettings: BASE_SETTINGS });
  solo.FB.paintSettings();
  assert.equal(solo.elements.get("humanCountRow").classList.contains("hidden"), true);
  const pnp = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp" } });
  pnp.FB.paintSettings();
  assert.equal(pnp.elements.get("humanCountRow").classList.contains("hidden"), false);
});

test("パス＆プレイ: 受け渡し画面で全員の役職を順番に確認できる", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "3" } });
  FB.setupGame();
  const s = FB.state;
  assert.equal(s.mode, "pnp");
  assert.equal(s.humanPlayerIds.length, 3);
  assert.equal(new Set(s.humanPlayerIds).size, 3);
  assert.equal(s.pnpIndex, 0);
  // ソロの役職画面は出ない（showRole が呼ばれず playerRole 要素も作られない）
  assert.equal(elements.has("playerRole"), false);
  for (let i = 0; i < 3; i++) {
    const player = s.players[s.humanPlayerIds[i]];
    const cover = elements.get("pnpCoverText").innerHTML;
    assert.ok(cover.includes(`P${i + 1}`), `カバー画面は P${i + 1} を示す`);
    assert.ok(cover.includes(player.name), "カバー画面はキャラ名を示す");
    assert.ok(!cover.includes(FB.ROLES[player.roleKey].name), "カバー画面に役職名は出ない");
    elements.get("pnpRevealBtn").onclick();
    const roleHtml = elements.get("pnpPlayerRole").innerHTML;
    assert.ok(roleHtml.includes(player.name), "役職画面は本人の名前を示す");
    // バカには表示役職だけが見える（役職画面は表示役職を示す）。
    assert.ok(roleHtml.includes(FB.ROLES[FB.getEffectiveRoleKey(player)].name), "役職画面は本人の役職を示す");
    elements.get("pnpConfirmBtn").onclick();
    if (i < 2) {
      assert.equal(elements.get("pnpRole").classList.contains("hidden"), true, "確認後は次の人のカバー画面に戻る");
    }
  }
  assert.equal(s.pnpIndex, 2);
  // 受け渡し完了後はそのまま夜行動の順番入力へ（フェーズ2）。
  // 受け渡し画面は閉じず、夜のカバー画面に切り替わる。
  assert.equal(elements.get("pnpScreen").classList.contains("hidden"), false, "受け渡し後は夜のカバー画面が出る");
  assert.equal(s.pnpStep, "nightCover");
  assert.match(elements.get("pnpCoverText").innerHTML, /夜行動/);
});

test("パス＆プレイ: 人間の調査結果が行動ログに出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  for (let i = 0; i < 10; i++) {
    FB.setupGame();
    const s = FB.state;
    const humans = s.humanPlayerIds.map((id) => s.players[id]);
    const others = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
    s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
    humans[0].roleKey = "apprenticeSeer";
    others[0].roleKey = "fakeGirl";
    FB.runNight();
    assert.equal(s.phase, "morning");
    const lines = elements.get("actionLog").children.map((c) => c.textContent);
    assert.ok(!lines.some((l) => l.includes("判定:")), `調査結果が漏れた: ${lines.join(" / ")}`);
    assert.ok(!lines.some((l) => l.includes("の正体は")));
  }
});

test("フルゲーム: パス＆プレイで40日以内に決着し、個人情報が漏れず戦績も汚れない", () => {
  const PRIVATE_MARKERS = [/判定:/, /の正体は/, /を訪れた人/, /訪問先/, /罠設置 →/, /診察 →/, /爆弾設置 →/, /妨害されて/, /→ 防衛$/];
  for (const humanCount of ["2", "8"]) {
    for (let i = 0; i < 5; i++) {
      const { FB, elements, localStorage } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount, bomber: "on" } });
      const end = playFullGame(FB, elements);
      assert.equal(end.phase, "end", `パス＆プレイ ${humanCount}人 #${i} が終わらなかった`);
      assert.ok(end.day <= 40);
      assert.equal(end.myWin, null);
      assert.match(elements.get("resultSub").textContent, /パス＆プレイ/);
      assert.ok(!elements.get("resultRows").innerHTML.includes("（あなた）"), "結果画面に（あなた）が出ない");
      assert.equal(localStorage.getItem("fakeBloomStats"), null, "パス＆プレイでソロ戦績が記録されない");
      // フェーズ4：パス＆プレイの戦績は別キーに記録される。
      const pnpStats = JSON.parse(localStorage.getItem("fakeBloomPnpStats"));
      assert.equal(pnpStats.games, 1, "パス＆プレイの戦績が1戦記録される");
      assert.ok(["イノセント", "インポスター", "ニュートラル"].includes(Object.keys(pnpStats.factionWins)[0]), "勝った陣営が記録される");
      const actionLines = elements.get("actionLog").children.map((c) => c.textContent);
      for (const line of actionLines) {
        for (const marker of PRIVATE_MARKERS) {
          assert.ok(!marker.test(line), `行動ログに個人情報が漏れた: ${line}`);
        }
      }
      const humanNames = end.humanPlayerIds.map((id) => end.players[id].name);
      const talkLines = elements.get("dialogueLog").children.map((c) => c.textContent);
      for (const line of talkLines) {
        assert.ok(!humanNames.some((n) => line.startsWith(`${n}：`)), `人間の自動セリフが漏れた: ${line}`);
      }
    }
  }
});

test("アクセシビリティ: ログは aria-live、設定グループは role=group を持つ", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<div id="dialogueLog" class="log" aria-live="polite">/);
  assert.match(html, /<div id="actionLog" class="log" aria-live="polite">/);
  for (const label of ["インポスター人数", "効果音", "BGM", "難易度", "ボマー", "遊び方", "参加人数", "議論タイマー"]) {
    assert.ok(html.includes(`role="group" aria-label="${label}"`), `${label} の設定グループ`);
  }
});

test("共有プレビュー: description と OG メタタグを持つ", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<meta name="description" content="[^"]*正体隠匿[^"]*" \/>/);
  assert.match(html, /<meta property="og:type" content="website" \/>/);
  assert.match(html, /<meta property="og:title" content="Fake Bloom[^"]*" \/>/);
  assert.match(html, /<meta property="og:description" content="[^"]*正体隠匿[^"]*" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary" \/>/);
});

test("アクセシビリティ: prefers-reduced-motion でカットインの顔と役職説明カードも止まる", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const blocks = [...html.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n    \}/g)].map((m) => m[1]);
  const reduced = blocks.join("\n");
  // .cutin-char は止まっても子の .cutin-face（種類別・自分用・small の各アニメ）は別指定のため、
  // 明示しないと動き続ける。.role-info-card の bubblePop も同様。
  assert.match(reduced, /\.cutin-face[,\s]/);
  assert.match(reduced, /\.role-info-card[,\s]/);
  assert.match(reduced, /animation: none !important/);
});

test("CSS 変数監査: var(--x) は :root で定義されているか、要素の style 属性で与えられるものだけ", () => {
  // 2026-11-12 の不具合：.seg button.active が未定義の --accent/--accent2 を参照し、
  // 背景が透明になって白文字が見えなくなっていた（--line も未定義で枠線が出ていなかった）。
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const root = style.match(/:root \{([\s\S]*?)\}/)[1];
  const defined = new Set([...root.matchAll(/--([a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  // 要素の style 属性で与えられる変数（歩行者の --i / --bd）は例外。
  const inlineVars = new Set(["i", "bd"]);
  const used = new Set([...style.matchAll(/var\(--([a-zA-Z0-9-]+)\)/g)].map((m) => m[1]));
  for (const name of used) {
    assert.ok(defined.has(name) || inlineVars.has(name), `未定義の CSS 変数 var(--${name}) が使われている`);
  }
  // 報告された不具合の再発防止：選択中の設定ボタンはピンク→紫のグラデ＋白文字。
  for (const name of ["accent", "accent2", "line"]) {
    assert.ok(defined.has(name), `:root に --${name} が定義されていない`);
  }
  assert.match(style, /\.seg button\.active \{[^}]*background: linear-gradient\(90deg, var\(--accent\), var\(--accent2\)\)/);
  assert.match(style, /\.seg \{[^}]*border: 2px solid var\(--line\)/);
});

test("パス＆プレイ フェーズ2: 夜行動の順番入力で人間の対象が使われ、結果は本人だけに貯まる", () => {
  // 単独インポスターの妨害で占い師がブロックされる回があるため、妨害されずに
  // 調査が通った回で検証する（妨害の対象は CPU 守り手と占い師からランダム）。
  for (let attempt = 0; attempt < 10; attempt++) {
    const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
    FB.setupGame();
    const s = FB.state;
    const humans = s.humanPlayerIds.map((id) => s.players[id]);
    const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
    s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; p.clumsy = false; });
    humans[0].roleKey = "apprenticeSeer";
    cpus[0].roleKey = "fakeGirl";
    cpus[1].roleKey = "guardian";
    // 受け渡しを全員分進める（最後の確認で夜入力が始まる）
    for (let i = 0; i < 2; i++) {
      elements.get("pnpRevealBtn").onclick();
      elements.get("pnpConfirmBtn").onclick();
    }
    assert.equal(s.pnpStep, "nightCover");
    assert.equal(s.phase, "night");
    // P1（占い師）の番：カバー→対象選択→決定
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "nightAction");
    assert.equal(FB.pnpNightCurrentPlayer().id, humans[0].id);
    assert.equal(elements.get("pnpTurnBanner").classList.contains("hidden"), false);
    assert.match(elements.get("pnpTurnBanner").textContent, /見習い占い師/);
    s.selectedId = cpus[0].id; // インポスターを調査
    elements.get("actionBtn").onclick();
    assert.equal(s.pnpNightInputs[humans[0].id], cpus[0].id);
    // P2（村ガール）の番：能力なし画面で確認だけ
    assert.equal(s.pnpStep, "nightCover");
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "nightNoAction");
    assert.match(elements.get("pnpPlayerRole").innerHTML, /能力がありません/);
    elements.get("pnpConfirmBtn").onclick();
    // 夜が解決される
    assert.equal(s.phase, "morning");
    const inv = s.lastInvestigation[humans[0].id];
    if (!inv) continue; // 占い師が妨害された回はやり直し
    assert.equal(inv.result, "インポスター");
    assert.equal(inv.targetId, cpus[0].id);
    // 結果は本人の pnpNightResults に貯まり、公開ログには出ない
    const mine = s.pnpNightResults[humans[0].id] || [];
    assert.ok(mine.some((m) => m.includes("判定: インポスター")), `本人の結果: ${mine.join(" / ")}`);
    const lines = elements.get("actionLog").children.map((c) => c.textContent);
    assert.ok(!lines.some((l) => l.includes("判定:")), `調査結果が漏れた: ${lines.join(" / ")}`);
    assert.equal(elements.get("selfLog").children.length, 0);
    // 人間の調査は CPU の疑念を上げない（ソロと同じ）
    assert.equal(cpus[0].suspicion, 0);
    return;
  }
  assert.fail("10回試しても妨害されない夜を引けなかった");
});

test("パス＆プレイ: 人間のボマーは夜の順番入力で爆弾の対象を選べる", () => {
  // 設計メモ §6 の未決事項「人間のボマーの爆弾入力も夜行動の順番入力に
  // 含める想定でよいか」の答え：含める。ボマーには夜行動 plant があり、
  // buildPnpNightActionView は能力あり（null）を返して対象選択画面へ進む。
  // 単独インポスターの妨害でボマーがブロックされる回があるため、
  // 爆弾が設置された回で検証する。
  for (let attempt = 0; attempt < 10; attempt++) {
    const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "on" } });
    FB.setupGame();
    const s = FB.state;
    const humans = s.humanPlayerIds.map((id) => s.players[id]);
    const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
    s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; p.clumsy = false; });
    humans[0].roleKey = "bomber";
    cpus[0].roleKey = "fakeGirl";
    // 守り手も入れておく：単独インポスターの妨害は夜行動を持つ者から選ばれるため、
    // ボマーだけだと毎回ボマーが妨害されて爆弾が設置されない。
    cpus[1].roleKey = "guardian";
    // 受け渡しを全員分進める（最後の確認で夜入力が始まる）
    for (let i = 0; i < 2; i++) {
      elements.get("pnpRevealBtn").onclick();
      elements.get("pnpConfirmBtn").onclick();
    }
    assert.equal(s.pnpStep, "nightCover");
    assert.equal(s.phase, "night");
    // P1（ボマー）の番：カバー→対象選択画面へ（能力なし画面ではない）
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "nightAction");
    assert.equal(FB.pnpNightCurrentPlayer().id, humans[0].id);
    assert.match(elements.get("pnpTurnBanner").textContent, /ボマー/);
    const target = cpus[2];
    s.selectedId = target.id;
    elements.get("actionBtn").onclick();
    assert.equal(s.pnpNightInputs[humans[0].id], target.id);
    // P2（村ガール）の番：能力なし画面で確認だけ
    assert.equal(s.pnpStep, "nightCover");
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "nightNoAction");
    const dayAtNight = s.day;
    elements.get("pnpConfirmBtn").onclick();
    // 夜が解決される
    assert.equal(s.phase, "morning");
    const planted = (s.bombs || []).find((b) => b.targetId === target.id);
    if (!planted) continue; // ボマーが妨害された回はやり直し
    assert.equal(planted.explodeDay, dayAtNight + 1);
    return;
  }
  assert.fail("10回試しても爆弾が設置される夜を引けなかった");
});

test("パス＆プレイ フェーズ2: 夜結果は次の夜の番で本人だけに表示され、他人には見えない", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "apprenticeSeer";
  // 前夜の結果が貯まっている状態を作る（解決時の蓄積は別テストで確認）
  s.pnpNightResults[humans[0].id] = ["見習い占い師 → ルナ → 判定: インポスター"];
  s.phase = "night";
  FB.startPnpNight();
  assert.equal(s.pnpStep, "nightCover");
  // P1の番：カバー→前夜の結果が本人だけに表示される
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightResult");
  assert.match(elements.get("pnpPlayerRole").innerHTML, /判定: インポスター/);
  assert.match(elements.get("pnpRoleTitle").textContent, /前夜の結果/);
  // 結果を見た後は消費される（vm 内の配列なので長さで確認する）
  elements.get("pnpConfirmBtn").onclick();
  assert.equal(s.pnpStep, "nightAction");
  assert.equal(s.pnpNightResults[humans[0].id].length, 0);
  // P1の入力を済ませ、P2の番へ。P2の画面にP1の結果は出ない
  s.selectedId = cpus[0].id;
  elements.get("actionBtn").onclick();
  assert.equal(s.pnpStep, "nightCover");
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightNoAction");
  assert.ok(!elements.get("pnpPlayerRole").innerHTML.includes("判定:"));
});

test("パス＆プレイ フェーズ2: インポスター人間の代表者が入力した襲撃先が使われる", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "fakeGirl";
  humans[1].roleKey = "mimic"; // インポスター人間2人：代表者は humans[0]
  s.day = 2; // 勝率調整案5：2人陣営の初日は襲撃できないため2日目で検証
  const victim = cpus[0];
  // 受け渡しを全員分進める
  for (let i = 0; i < 2; i++) {
    elements.get("pnpRevealBtn").onclick();
    elements.get("pnpConfirmBtn").onclick();
  }
  // P1（代表者）の番：襲撃先を入力
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightAction");
  assert.equal(FB.pnpHumanFakeRep().id, humans[0].id);
  s.selectedId = victim.id;
  elements.get("actionBtn").onclick();
  assert.equal(s.pnpNightInputs[humans[0].id], victim.id);
  // P2（代表者以外）の番：合意画面で襲撃先を確認する（フェーズ3で相談画面から変更）
  assert.equal(s.pnpStep, "nightCover");
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightFakeAgree");
  assert.match(elements.get("pnpPlayerRole").innerHTML, /合意/);
  assert.ok(elements.get("pnpPlayerRole").innerHTML.includes(victim.name), "合意画面は襲撃先を示す");
  // 合意のあと、能力（盗み見）の対象を入力する
  elements.get("pnpConfirmBtn").onclick();
  assert.equal(s.pnpStep, "nightFakeAbility");
  s.selectedId = cpus[1].id;
  elements.get("actionBtn").onclick();
  assert.equal(s.pnpNightInputs[humans[1].id], cpus[1].id);
  // 夜が解決され、入力した襲撃先が倒れる
  assert.equal(s.phase, "morning");
  assert.equal(victim.alive, false);
  assert.equal(victim.deathCause, "襲撃");
  assert.equal(s.nightReport.type, "eliminated");
  assert.equal(s.nightReport.victimId, victim.id);
});

test("パス＆プレイ フェーズ3: インポスター仲間の表示に P 番号が付く", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "fakeGirl";
  humans[1].roleKey = "mimic";
  // P1 の役職画面を開く（受け渡し画面）。
  elements.get("pnpRevealBtn").onclick();
  const roleHtml = elements.get("pnpPlayerRole").innerHTML;
  assert.ok(roleHtml.includes(`インポスター仲間：P2（${humans[1].name}）`), `仲間確認: ${roleHtml}`);
});

test("パス＆プレイ フェーズ3: インポスター非代表者は襲撃先に合意し、能力の対象を入力する", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "fakeGirl"; // 代表者（humanPlayerIds の先頭）
  humans[1].roleKey = "mimic"; // 非代表者：盗み見の対象を入力する
  s.day = 2; // 勝率調整案5：2人陣営の初日は襲撃できないため2日目で検証
  const victim = cpus[0];
  const spyTarget = cpus[1];
  // 受け渡しを全員分進める
  for (let i = 0; i < 2; i++) {
    elements.get("pnpRevealBtn").onclick();
    elements.get("pnpConfirmBtn").onclick();
  }
  // P1（代表者）の番：襲撃先を入力
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightAction");
  s.selectedId = victim.id;
  elements.get("actionBtn").onclick();
  assert.equal(s.pnpNightInputs[humans[0].id], victim.id);
  // P2（非代表者）の番：合意画面に代表者の襲撃先が出る
  assert.equal(s.pnpStep, "nightCover");
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightFakeAgree");
  assert.match(elements.get("pnpPlayerRole").innerHTML, /合意/);
  assert.ok(elements.get("pnpPlayerRole").innerHTML.includes(victim.name), "合意画面は襲撃先を示す");
  // 合意すると能力入力画面へ
  elements.get("pnpConfirmBtn").onclick();
  assert.equal(s.pnpStep, "nightFakeAbility");
  assert.match(elements.get("pnpTurnBanner").textContent, /盗み見/);
  // インポスターの仲間は能力の対象に選べない
  FB.selectTarget(humans[0].id);
  assert.equal(s.selectedId, null, "インポスターの仲間は能力の対象に選べない");
  FB.selectTarget(spyTarget.id);
  assert.equal(s.selectedId, spyTarget.id);
  elements.get("actionBtn").onclick();
  assert.equal(s.pnpNightInputs[humans[1].id], spyTarget.id);
  // 夜が解決され、襲撃先が倒れ、盗み見の対象が記録される
  assert.equal(s.phase, "morning");
  assert.equal(victim.alive, false);
  assert.equal(victim.deathCause, "襲撃");
  assert.equal(s.nightActions[humans[1].id], spyTarget.id);
  assert.equal(s.fakeIntel[spyTarget.id], spyTarget.roleKey);
  assert.equal(elements.get("selfLog").children.length, 0);
  // 盗み見の結果は本人の夜結果に貯まり、公開ログに出ない
  const mine = s.pnpNightResults[humans[1].id] || [];
  assert.ok(mine.some((m) => m.includes("正体は")), `本人の盗み見結果: ${mine.join(" / ")}`);
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(!lines.some((l) => l.includes("正体は")), `盗み見の結果が漏れた: ${lines.join(" / ")}`);
});

test("パス＆プレイ フェーズ3: 投票の順番入力で人間の票が集計に使われる", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "3", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  cpus[0].roleKey = "fakeGirl"; // 夜に襲撃するインポスター（全員村人だと夜1で即勝利するため）
  // 受け渡しを全員分進める（最後の確認で夜入力が始まる）
  for (let i = 0; i < 3; i++) {
    elements.get("pnpRevealBtn").onclick();
    elements.get("pnpConfirmBtn").onclick();
  }
  // 夜は全員能力なしで進む
  playPnpNight(FB, elements);
  assert.equal(s.phase, "morning");
  enterDiscussion(FB, elements);
  // 投票先：インポスターの CPU を人間全員で狙う。CPU の票も同じ相手へ向くよう
  // 疑念を上げておく（難易度 normal のブレ幅 1 より十分大きい）。
  const target = cpus[0];
  target.suspicion = 10;
  FB.discussionToVote();
  assert.equal(s.phase, "vote");
  assert.equal(s.pnpStep, "voteCover");
  assert.equal(elements.get("pnpScreen").classList.contains("hidden"), false);
  const aliveHumans = s.humanPlayerIds.filter((id) => s.players[id].alive);
  for (const humanId of aliveHumans) {
    const player = s.players[humanId];
    const cover = elements.get("pnpCoverText").innerHTML;
    assert.ok(cover.includes(player.name), "投票カバーは番の人の名前を示す");
    assert.ok(!cover.includes(target.name), "投票カバーに投票先は出ない");
    elements.get("pnpRevealBtn").onclick();
    assert.equal(s.pnpStep, "voteAction");
    assert.equal(FB.pnpVoteCurrentPlayer().id, player.id);
    assert.equal(elements.get("voteBtn").textContent, "🗳️ 投票先を選んでね");
    assert.equal(elements.get("pnpTurnBanner").classList.contains("hidden"), false);
    assert.match(elements.get("pnpTurnBanner").textContent, /投票/);
    // 自分への投票は選べない
    s.selectedId = player.id;
    elements.get("voteBtn").onclick();
    assert.equal(s.pnpVoteInputs[player.id], undefined, "自分への投票は記録されない");
    assert.equal(s.pnpStep, "voteAction", "無効な投票では番が進まない");
    s.selectedId = target.id;
    elements.get("voteBtn").onclick();
    assert.equal(s.pnpVoteInputs[player.id], target.id);
  }
  // 全員分が終わると集計され、狙った相手が追放される
  assert.equal(target.alive, false);
  assert.equal(target.deathCause, "追放");
  assert.equal(s.phase, "end", "インポスターを追放してイノセント陣営の勝利");
});

test("tallyVotes: 政治家の票は2票分で、パス＆プレイの集計でも反映される", () => {
  const { FB } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "politician";
  cpus[0].roleKey = "fakeGirl";
  const targetA = cpus[0];
  const targetB = cpus[1];
  s.phase = "vote";
  const votes = new Map();
  FB.addVoteTo(votes, targetA.id, humans[0]); // 政治家：2票
  FB.addVoteTo(votes, targetB.id, humans[1]); // 1票
  FB.tallyVotes(votes);
  // 政治家の2票がなければ同数で追放なしになる
  assert.equal(targetA.alive, false);
  assert.equal(targetA.deathCause, "追放");
  assert.equal(targetB.alive, true);
  assert.equal(s.phase, "end", "インポスターを追放してイノセント陣営の勝利");
});

test("gameSettings: 議論タイマーの既定値と不正値の扱い", () => {
  const def = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(def.FB.gameSettings.discussTimer, "0");
  const timed = loadGame({ seedSettings: { ...BASE_SETTINGS, discussTimer: "120" } });
  assert.equal(timed.FB.gameSettings.discussTimer, "120");
  const bad = loadGame({ seedSettings: { ...BASE_SETTINGS, discussTimer: "90" } });
  assert.equal(bad.FB.gameSettings.discussTimer, "0");
  // discussTimer キー自体がない古い設定 → 後方互換でなし
  const legacy = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp" } });
  assert.equal(legacy.FB.gameSettings.discussTimer, "0");
});

test("paintSettings: 議論タイマーの行はパス＆プレイのときだけ表示される", () => {
  const solo = loadGame({ seedSettings: BASE_SETTINGS });
  solo.FB.paintSettings();
  assert.equal(solo.elements.get("discussTimerRow").classList.contains("hidden"), true);
  const pnp = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp" } });
  pnp.FB.paintSettings();
  assert.equal(pnp.elements.get("discussTimerRow").classList.contains("hidden"), false);
});

test("朝の受け渡しは本人の結果だけを表示し、全員確認後に発言とタイマーを開始する", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "3", discussTimer: "60" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  const [first, , last] = s.humanPlayerIds;
  s.pnpNightResults[first] = ["秘密A"];
  s.pnpNightResults[last] = ["秘密B"];
  const dialogue = elements.get("dialogueLog").children;
  const before = dialogue.length;
  elements.get("nextBtn").onclick();
  let title, button;
  for (const id of s.humanPlayerIds) {
    assert.equal(s.phase, "morning");
    assert.equal(s.pnpStep, "morningCover");
    assert.ok(elements.get("pnpCoverText").innerHTML.includes(s.players[id].name));
    assert.ok(elements.get("pnpRole").classList.contains("hidden"));
    elements.get("pnpRevealBtn").onclick();
    FB.morningToDiscussion();
    assert.equal(s.pnpStep, "morningResult");
    assert.equal(s.phase, "morning");
    assert.equal(dialogue.length, before);
    assert.equal(FB.discussSecondsLeft, 0);
    const body = id === first ? "秘密A" : id === last ? "秘密B" : "昨夜、あなた宛ての個人結果はありません。";
    assert.equal(elements.get("pnpPlayerRole").innerHTML, "<div>" + body + "</div>");
    title ??= elements.get("pnpRoleTitle").textContent;
    button ??= elements.get("pnpConfirmBtn").textContent;
    assert.equal(elements.get("pnpRoleTitle").textContent, title);
    assert.equal(elements.get("pnpConfirmBtn").textContent, button);
    assert.equal(s.pnpNightResults[id].length, 0);
    elements.get("pnpConfirmBtn").onclick();
  }
  assert.equal(s.phase, "discussion");
  assert.ok(dialogue.length > before);
  assert.equal(FB.discussSecondsLeft, 60);
  assert.ok(elements.get("pnpScreen").classList.contains("hidden"));
  for (const line of [...dialogue, ...elements.get("actionLog").children, ...elements.get("selfLog").children]) {
    assert.doesNotMatch(line.textContent, /秘密[AB]/);
  }
});

test("朝の受け渡しは脱落者を飛ばして未読結果を破棄する", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  const [dead, alive] = s.humanPlayerIds;
  s.players[dead].alive = false;
  s.pnpNightResults[dead] = ["秘密"];
  FB.morningToDiscussion();
  assert.equal(s.pnpNightResults[dead], undefined);
  assert.ok(elements.get("pnpCoverText").innerHTML.includes(s.players[alive].name));
  assert.ok(elements.get("pnpCoverText").innerHTML.includes("P2"), "P番号は脱落者でずれない");
  elements.get("pnpRevealBtn").onclick();
  elements.get("pnpConfirmBtn").onclick();
  assert.equal(s.phase, "discussion");
});

test("人間が全員脱落した朝は直接議論へ進む", () => {
  const { FB } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  for (const id of s.humanPlayerIds) s.players[id].alive = false;
  FB.morningToDiscussion();
  assert.equal(s.phase, "discussion");
});

test("morningToDiscussion: パス＆プレイでは CPU の発言数が人数に応じて減る", () => {
  const countNewTalkLines = (FB, elements, setup) => {
    FB.setupGame();
    setup();
    const s = FB.state;
    s.phase = "morning";
    const before = elements.get("dialogueLog").children.length;
    enterDiscussion(FB, elements);
    assert.equal(s.phase, "discussion");
    return elements.get("dialogueLog").children.length - before;
  };
  // ソロ：CPU 7人全員が発言する（従来通り）。
  const solo = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(countNewTalkLines(solo.FB, solo.elements, () => {}), 7);
  // パス＆プレイ2人：上限4人まで（CPU 6人中4人）。
  const pnp2 = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  assert.equal(countNewTalkLines(pnp2.FB, pnp2.elements, () => assert.equal(pnp2.FB.pnpCpuTalkCap(), 4)), 4);
  // パス＆プレイ6人：上限1人まで（CPU 2人中1人）。
  const pnp6 = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "6" } });
  assert.equal(countNewTalkLines(pnp6.FB, pnp6.elements, () => assert.equal(pnp6.FB.pnpCpuTalkCap(), 1)), 1);
  // パス＆プレイ8人：CPU がいないので発言は0行。
  const pnp8 = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "8" } });
  assert.equal(countNewTalkLines(pnp8.FB, pnp8.elements, () => {}), 0);
});

test("議論タイマー: パス＆プレイの議論で残り時間が表示され、時間切れで投票を促す", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", discussTimer: "60" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  enterDiscussion(FB, elements);
  assert.equal(s.phase, "discussion");
  const box = elements.get("discussTimer");
  assert.equal(box.classList.contains("hidden"), false);
  assert.match(box.textContent, /残り 1:00/);
  // 59秒進めると残り1秒になる
  for (let i = 0; i < 59; i++) FB.discussTimerTick();
  assert.match(box.textContent, /残り 0:01/);
  // 最後の1秒で時間切れになり、投票を促す（自動では進まない）
  FB.discussTimerTick();
  assert.match(box.textContent, /時間切れ/);
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines.some((l) => l.includes("議論時間")), `時間切れの合図: ${lines.join(" / ")}`);
  assert.equal(s.phase, "discussion", "時間切れでも自動で投票へは進まない");
  // 投票へ進むとタイマー表示が消える
  FB.discussionToVote();
  assert.equal(box.classList.contains("hidden"), true);
  assert.equal(s.phase, "vote");
});

test("議論タイマー: 残り30秒以下で警告色になり、時間切れで投票ボタンが目立つ", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", discussTimer: "60" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  enterDiscussion(FB, elements);
  const box = elements.get("discussTimer");
  const nextBtn = elements.get("nextBtn");
  // 開始直後（残り60秒）は警告なし
  assert.equal(box.classList.contains("timer-low"), false);
  assert.equal(box.classList.contains("timer-expired"), false);
  assert.equal(nextBtn.classList.contains("vote-ready"), false);
  // 29秒進めて残り31秒：まだ警告なし
  for (let i = 0; i < 29; i++) FB.discussTimerTick();
  assert.match(box.textContent, /残り 0:31/);
  assert.equal(box.classList.contains("timer-low"), false);
  // 残り30秒で警告色が付く
  FB.discussTimerTick();
  assert.match(box.textContent, /残り 0:30/);
  assert.equal(box.classList.contains("timer-low"), true);
  assert.equal(box.classList.contains("timer-expired"), false);
  assert.equal(nextBtn.classList.contains("vote-ready"), false);
  // 時間切れで投票ボタンが目立ち、タイマーも時間切れ色になる
  for (let i = 0; i < 30; i++) FB.discussTimerTick();
  assert.match(box.textContent, /時間切れ/);
  assert.equal(box.classList.contains("timer-low"), false);
  assert.equal(box.classList.contains("timer-expired"), true);
  assert.equal(nextBtn.classList.contains("vote-ready"), true);
  assert.equal(s.phase, "discussion", "時間切れでも自動で投票へは進まない");
  // 投票へ進むと強調がすべて外れる
  FB.discussionToVote();
  assert.equal(box.classList.contains("hidden"), true);
  assert.equal(box.classList.contains("timer-expired"), false);
  assert.equal(nextBtn.classList.contains("vote-ready"), false);
});

test("議論タイマー: タイマーなし（既定）では議論中に表示されない", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  FB.setupGame();
  const s = FB.state;
  s.phase = "morning";
  enterDiscussion(FB, elements);
  assert.equal(elements.get("discussTimer").classList.contains("hidden"), true);
  // ソロでもタイマー設定があっても表示されない
  const solo = loadGame({ seedSettings: { ...BASE_SETTINGS, discussTimer: "60" } });
  solo.FB.setupGame();
  solo.FB.state.phase = "morning";
  solo.FB.morningToDiscussion();
  assert.equal(solo.elements.get("discussTimer").classList.contains("hidden"), true);
});

test("パス＆プレイ フェーズ4: 戦績は別キーに記録され、ソロ戦績は汚れない", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  // インポスターを全員脱落させてイノセント勝利にする
  s.players.filter((p) => FB.ROLES[p.roleKey].faction === "インポスター").forEach((p) => { p.alive = false; });
  FB.showResults("🎉 イノセント陣営の勝利！インポスターを全員追放したよ！");
  assert.equal(s.winnerFaction, "イノセント");
  assert.equal(localStorage.getItem("fakeBloomStats"), null, "ソロ戦績は記録されない");
  const pnp = JSON.parse(localStorage.getItem("fakeBloomPnpStats"));
  assert.equal(pnp.games, 1);
  assert.equal(pnp.factionWins["イノセント"], 1);
  for (const h of humans) {
    const entry = pnp.byRole[h.roleKey];
    assert.ok(entry && entry.games === 1, `${h.roleKey} の戦績が記録される`);
    assert.equal(entry.wins, FB.ROLES[h.roleKey].faction === "イノセント" ? 1 : 0);
  }
  // タイトル画面のパス＆プレイ戦績パネルに表示される
  assert.match(elements.get("pnpStatsSummary").textContent, /通算 1戦/);
  assert.match(elements.get("pnpStatsSummary").textContent, /イノセント勝利 1/);
  // 2試合目は加算される（インポスター勝利で）
  FB.setupGame();
  const s2 = FB.state;
  s2.players.filter((p) => FB.ROLES[p.roleKey].faction === "イノセント").forEach((p) => { p.alive = false; });
  FB.showResults("💀 インポスター陣営の勝利…生存者数が同数以上になった。");
  const pnp2 = JSON.parse(localStorage.getItem("fakeBloomPnpStats"));
  assert.equal(pnp2.games, 2);
  assert.equal(pnp2.factionWins["イノセント"], 1);
  assert.equal(pnp2.factionWins["インポスター"], 1);
});

test("renderPnpStats: 保存されたパス＆プレイ戦績が表示される", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  localStorage.setItem("fakeBloomPnpStats", JSON.stringify({
    games: 5, factionWins: { "イノセント": 3, "インポスター": 2 },
    byRole: { villager: { games: 4, wins: 2 }, fakeGirl: { games: 1, wins: 1 } },
  }));
  FB.renderPnpStats();
  assert.match(elements.get("pnpStatsSummary").textContent, /通算 5戦/);
  assert.match(elements.get("pnpStatsSummary").textContent, /イノセント勝利 3/);
  assert.match(elements.get("pnpStatsSummary").textContent, /インポスター勝利 2/);
  const chips = elements.get("pnpStatsRoles").innerHTML;
  assert.ok(chips.includes("村ガール：4戦2勝"), `役職チップ: ${chips}`);
  assert.ok(chips.includes("フェイクガール：1戦1勝"), `役職チップ: ${chips}`);
  // 記録がない場合は「まだ記録がありません」になる
  const fresh = loadGame({ seedSettings: BASE_SETTINGS });
  assert.match(fresh.elements.get("pnpStatsSummary").textContent, /まだパス＆プレイの記録がありません/);
});

test("renderPnpStats: 改名前の陣営キー（ピュア／フェイク）で保存された戦績は新陣営名へ読み替える", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  localStorage.setItem("fakeBloomPnpStats", JSON.stringify({
    games: 5, factionWins: { "ピュア": 3, "フェイク": 2 },
    byRole: { villager: { games: 4, wins: 2 } },
  }));
  FB.renderPnpStats();
  assert.match(elements.get("pnpStatsSummary").textContent, /イノセント勝利 3/);
  assert.match(elements.get("pnpStatsSummary").textContent, /インポスター勝利 2/);
  assert.doesNotMatch(elements.get("pnpStatsSummary").textContent, /ピュア勝利|フェイク勝利/);
});

test("フルゲーム: 議論タイマー付きのパス＆プレイでも40日以内に決着する", () => {
  for (const humanCount of ["2", "6"]) {
    const { FB, elements, localStorage } = loadGame({
      seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount, bomber: "on", discussTimer: "60" },
    });
    const end = playFullGame(FB, elements);
    assert.equal(end.phase, "end", `パス＆プレイ ${humanCount}人・タイマー付きが終わらなかった`);
    assert.ok(end.day <= 40);
    assert.equal(JSON.parse(localStorage.getItem("fakeBloomPnpStats")).games, 1);
    assert.equal(localStorage.getItem("fakeBloomStats"), null);
  }
});

test("画面遷移：結果画面で見出し（resultTitle）にフォーカスが移る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  FB.showResults("🎉 イノセント陣営の勝利！インポスターを全員追放したよ！");
  assert.equal(elements.get("resultTitle")._focused, true);
});

test("画面遷移：タイトル→役職画面→ゲーム画面でフォーカスが移る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  elements.get("startBtn").onclick();
  assert.equal(elements.get("roleScreenTitle")._focused, true, "役職画面の見出しへ");
  elements.get("toGameBtn").onclick();
  assert.equal(elements.get("phaseText")._focused, true, "ゲーム画面のフェーズ表示へ");
});

test("画面遷移：パス＆プレイのカバー→役職確認でボタンにフォーカスが移る", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  elements.get("startBtn").onclick();
  assert.equal(elements.get("pnpRevealBtn")._focused, true, "受け渡しカバーで表示ボタンへ");
  elements.get("pnpRevealBtn").onclick();
  assert.equal(elements.get("pnpConfirmBtn")._focused, true, "役職確認で確認ボタンへ");
});

test("画面遷移：リトライで役職画面の見出しにフォーカスが移る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  elements.get("startBtn").onclick();
  playFullGame(FB, elements);
  assert.equal(FB.state.phase, "end");
  elements.get("roleScreenTitle")._focused = false;
  elements.get("retryBtn").onclick();
  assert.equal(elements.get("roleScreenTitle")._focused, true);
});

test("結果画面：タイトルに戻るボタンでタイトルへ戻り、戦績が更新される", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  elements.get("startBtn").onclick();
  playFullGame(FB, elements);
  assert.equal(FB.state.phase, "end");
  // 結果画面ではリトライとタイトルに戻るの両方が出る。
  assert.equal(elements.get("retryBtn").classList.contains("hidden"), false);
  assert.equal(elements.get("titleBtn").classList.contains("hidden"), false);
  // タイトルへ戻るとゲーム画面が隠れ、タイトルが出て戦績が更新される。
  elements.get("titleBtn").onclick();
  assert.equal(elements.get("titleScreen").classList.contains("hidden"), false);
  assert.equal(elements.get("gameScreen").classList.contains("hidden"), true);
  assert.equal(elements.get("titleBtn").classList.contains("hidden"), true);
  assert.equal(elements.get("retryBtn").classList.contains("hidden"), true);
  assert.equal(elements.get("startBtn")._focused, true);
  assert.match(elements.get("statsSummary").textContent, /通算 1戦/);
  assert.equal(JSON.parse(localStorage.getItem("fakeBloomStats")).games, 1);
  // タイトルから START すると新しい試合が始まり、ボタンは隠れたまま。
  elements.get("startBtn").onclick();
  assert.equal(FB.state.phase, "night");
  assert.equal(elements.get("titleBtn").classList.contains("hidden"), true);
  assert.equal(elements.get("retryBtn").classList.contains("hidden"), true);
});

test("タイトル復帰とオンライン退室で表示中・待ちのカットインが消える", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  FB.showCutin("表示中", "", "phase");
  FB.showCutin("待ち", "", "phase");
  assert.equal(FB.cutinQueueLength, 1);
  assert.equal(elements.get("cutin").classList.contains("hidden"), false);
  elements.get("titleBtn").onclick();
  assert.equal(FB.cutinQueueLength, 0);
  assert.equal(elements.get("cutin").classList.contains("hidden"), true);
  FB.showCutin("表示中", "", "phase");
  FB.showCutin("待ち", "", "phase");
  FB.leaveOnlineRoom();
  assert.equal(FB.cutinQueueLength, 0);
  assert.equal(elements.get("cutin").classList.contains("hidden"), true);
});

test("キャラモーション第1弾：待機の呼吸と公開イベントのモーションCSSがある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  // 待機の呼吸：ステージの歩行者に歩行＋呼吸の2アニメーション
  assert.match(html, /\.stage \.walker \{[^}]*animation-name: walkAcross, stageBreathe/);
  assert.match(html, /@keyframes stageBreathe/);
  for (const name of ["motionFlinch", "motionBlast", "motionTrap", "motionRevive", "motionExile", "stageFlashRed", "winJump", "loseDroop"]) {
    assert.ok(html.includes(`@keyframes ${name}`), `${name} のキーフレームがない`);
  }
  // 動きを減らす設定では呼吸・イベント・勝敗モーションが止まる
  assert.ok(html.includes(".stage .walker, .stage .walker .wbody, .stage.flash-red,"));
  assert.ok(html.includes(".result-row.winner .avatar, .result-row.loser .avatar,"));
});

test("キャラモーション第1弾：夜の襲撃で被害者がよろめき、ステージが赤く光る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "fakeGirl";
  const victim = others[0];
  const stage = elements.get("stage");
  const before = stage.children.length;
  FB.state.selectedId = victim.id;
  FB.runNight();
  assert.equal(FB.state.nightReport.type, "eliminated");
  assert.equal(FB.state.nightReport.victimId, victim.id);
  // 個人カットイン（襲撃）を送って襲撃カットインを出す
  elements.get("cutin").onclick();
  // 被害者のゴースト歩行者が1体だけステージに出る
  assert.equal(stage.children.length, before + 1);
  assert.match(stage.children[stage.children.length - 1].className, /motion-flinch/);
  // 襲撃の赤フラッシュ
  assert.ok(stage.classList.contains("flash-red"));
});

test("キャラモーション第1弾：私的な夜行動だけではモーションが付かない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  const target = others[0];
  const stage = elements.get("stage");
  FB.state.selectedId = target.id;
  FB.runNight();
  assert.equal(FB.state.nightReport.type, "none");
  // ゴーストも赤フラッシュも出ない（占いは私的な行動）
  assert.equal(stage.children.length, 0);
  assert.ok(!stage.classList.contains("flash-red"));
});

test("キャラモーション第1弾：爆弾の爆発で被害者が吹っ飛ぶ", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "villager";
  const victim = others[0];
  const s = craftNight(FB, {});
  s.bombs = [{ targetId: victim.id, explodeDay: s.day }];
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  // vm 内で作られた配列は deepEqual が通らないため要素で比べる
  assert.equal(s.bombReport.explodedVictims.length, 1);
  assert.equal(s.bombReport.explodedVictims[0], victim.id);
  FB.draw();
  const stage = elements.get("stage");
  const before = stage.children.length;
  FB.nightCutins(me, victim, null);
  // 夜行動なしのカットインを送って爆発カットインを出す
  elements.get("cutin").onclick();
  assert.equal(stage.children.length, before + 1);
  assert.match(stage.children[stage.children.length - 1].className, /motion-blast/);
});

test("キャラモーション第1弾：罠が作動すると被害者のよろめきと襲撃者の道連れが出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "trapper";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.ok(s.trapReport);
  FB.draw();
  const stage = elements.get("stage");
  const before = stage.children.length;
  FB.nightCutins(me, victim, null);
  // 個人カットイン（罠設置）を送って襲撃カットインを出す
  elements.get("cutin").onclick();
  assert.equal(stage.children.length, before + 1);
  assert.match(stage.children[stage.children.length - 1].className, /motion-flinch/);
  // 襲撃カットインを送って罠カットインを出す
  elements.get("cutin").onclick();
  assert.equal(stage.children.length, before + 2);
  assert.match(stage.children[stage.children.length - 1].className, /motion-trap/);
});

test("キャラモーション第1弾：ドクターの蘇生で助かった人がふわりと浮く", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "doctor";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(s.nightReport.type, "revived");
  assert.ok(s.doctorReport);
  FB.draw();
  FB.nightCutins(me, victim, null);
  // 個人カットイン（診察）を送って蘇生カットインを出す
  elements.get("cutin").onclick();
  const stage = elements.get("stage");
  const walker = stage.querySelector(`.walker[data-player="${victim.id}"]`);
  assert.ok(walker, "蘇生した人の歩行者がステージにある");
  assert.ok(walker.classList.contains("motion-revive"));
});

test("カットイン：蘇生カットインがキューに残っている間に報告が消えても落ちない", () => {
  // 断続的な失敗の回帰テスト：シミュレーション終了後に残ったタイマーが
  // 発火し、既に置き換わった state の doctorReport（null）の victimId
  // を読んで TypeError になった。表示時コールバックはキューに入れた
  // 時点の id を値で固定するため、報告が消えても落ちない。
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "doctor";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(s.nightReport.type, "revived");
  assert.ok(s.doctorReport);
  FB.draw();
  FB.nightCutins(me, victim, null);
  // 個人カットイン（診察）は即表示され、蘇生カットインがキューに残る。
  assert.equal(FB.cutinQueueLength, 1);
  // 次の夜の解決で doctorReport / trapReport が null に置き換わった状態。
  s.doctorReport = null;
  s.trapReport = null;
  // キューに残った蘇生カットインを出す（タップで送る）。修正前はここで
  // `state.doctorReport.victimId` の読み取りで TypeError になった。
  assert.doesNotThrow(() => elements.get("cutin").onclick());
  assert.equal(elements.get("cutinTitle").textContent, "💉 蘇生した！");
  // モーションの対象はキューに入れた時点の被害者のまま。
  const stage = elements.get("stage");
  const walker = stage.querySelector(`.walker[data-player="${victim.id}"]`);
  assert.ok(walker, "蘇生した人の歩行者がステージにある");
  assert.ok(walker.classList.contains("motion-revive"));
});

test("カットイン：新しい試合を始めると前試合のカットインは残らない", async () => {
  // リトライ連打と同じ経路：キューとタイマーが残ったまま setupGame
  // すると、前試合のカットインが新しい試合の画面に出てしまう。
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "doctor";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  FB.draw();
  FB.nightCutins(me, victim, null);
  assert.equal(FB.cutinQueueLength, 1, "蘇生カットインがキューに残っている");
  // キューが残ったまま新しい試合を始める。
  FB.setupGame();
  assert.equal(FB.cutinQueueLength, 0, "キューが空になる");
  assert.ok(elements.get("cutin").classList.contains("hidden"), "カットインが隠れる");
  // 前試合のタイマーが残っていれば 1450ms 後に古いカットインが出る。
  // タイマーが消えていることを、表示間隔を超えて待って確認する。
  await new Promise((r) => setTimeout(r, 1700));
  assert.ok(elements.get("cutin").classList.contains("hidden"), "待っても古いカットインは出ない");
  assert.equal(FB.cutinQueueLength, 0);
});

test("キャラモーション第1弾：追放でフェードアウトし、結果画面で勝敗の動きが付く", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "politician";
  cpus[0].roleKey = "fakeGirl";
  const targetA = cpus[0];
  const targetB = cpus[1];
  s.phase = "vote";
  const votes = new Map();
  FB.addVoteTo(votes, targetA.id, humans[0]); // 政治家：2票
  FB.addVoteTo(votes, targetB.id, humans[1]); // 1票
  const stage = elements.get("stage");
  const before = stage.children.length;
  FB.tallyVotes(votes);
  assert.equal(targetA.alive, false);
  assert.equal(targetA.deathCause, "追放");
  assert.equal(s.phase, "end", "インポスターを追放してイノセント陣営の勝利");
  // 追放された人のゴーストがフェードアウトする
  assert.equal(stage.children.length, before + 1);
  assert.match(stage.children[stage.children.length - 1].className, /motion-exile/);
  // 結果画面：勝ったイノセント陣営は winner、負けたインポスター陣営は loser
  const rows = elements.get("resultRows").innerHTML;
  assert.match(rows, /result-row [^"]*winner/);
  assert.match(rows, /result-row [^"]*loser/);
});

test("キャラモーション第2弾：自分のアクションのモーションCSSがある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const name of ["ownLungeR", "ownLungeL", "ownPeek", "ownGuard", "ownSneak", "ownSlash", "ownPlant"]) {
    assert.ok(html.includes(`@keyframes ${name}`), `${name} のキーフレームがない`);
  }
  for (const family of ["peek", "guard", "sneak", "slash", "plant"]) {
    for (const dir of ["r", "l"]) {
      assert.ok(html.includes(`.motion-own-${family}-${dir} .wbody`), `motion-own-${family}-${dir} のルールがない`);
    }
  }
  // 動きを減らす設定では .wbody のアニメーションが止まる（第1弾と同じ枠）
  assert.ok(html.includes(".stage .walker, .stage .walker .wbody, .stage.flash-red,"));
});

test("キャラモーション第2弾：ソロで占いを選ぶと自分のキャラが対象へ寄ってのぞき込む", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  me.clumsy = false;
  const target = others.find((p) => p.id > me.id) || others[0];
  const stage = elements.get("stage");
  FB.state.selectedId = target.id;
  FB.runNight();
  const walker = stage.querySelector(`.walker[data-player="${me.id}"]`);
  assert.ok(walker, "自分の歩行者がステージにある");
  if (target.id > me.id) {
    assert.ok(walker.classList.contains("motion-own-peek-r"), "対象が右なので右へ寄る");
  } else {
    assert.ok(walker.classList.contains("motion-own-peek-l"), "対象が左なので左へ寄る");
  }
});

test("キャラモーション第2弾：護衛は対象が左なら左へ寄って盾を構える", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "guardian";
  const target = others.find((p) => p.id < me.id) || others[0];
  const stage = elements.get("stage");
  FB.state.selectedId = target.id;
  FB.runNight();
  const walker = stage.querySelector(`.walker[data-player="${me.id}"]`);
  assert.ok(walker, "自分の歩行者がステージにある");
  if (target.id < me.id) {
    assert.ok(walker.classList.contains("motion-own-guard-l"), "対象が左なので左へ寄る");
  } else {
    assert.ok(walker.classList.contains("motion-own-guard-r"), "対象が右なので右へ寄る");
  }
});

test("キャラモーション第2弾：妨害された夜は自分のアクションモーションが出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  const target = others[0];
  FB.draw();
  const s = FB.state;
  s.humanBlocked = true;
  s.nightActionTypes = { [me.id]: "investigate" };
  s.nightReport = null;
  s.bombReport = { explodedVictims: [], fizzled: false };
  s.trapReport = null;
  s.doctorReport = null;
  FB.nightCutins(me, target, null);
  const stage = elements.get("stage");
  const walker = stage.querySelector(`.walker[data-player="${me.id}"]`);
  assert.ok(walker, "自分の歩行者がステージにある");
  assert.ok(!walker.classList.contains("motion-own-peek-r") && !walker.classList.contains("motion-own-peek-l"),
    "妨害された夜はのぞき込みモーションが出てはいけない");
});

test("キャラモーション第2弾：CPUの夜行動だけでは誰にも自分のアクションモーションが付かない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "villager";
  others[0].roleKey = "apprenticeSeer";
  const target = others[1];
  const stage = elements.get("stage");
  FB.state.selectedId = target.id;
  FB.runNight();
  for (let i = 0; i < 5; i++) elements.get("cutin").onclick();
  for (const p of FB.state.players.filter((x) => x.alive)) {
    const w = stage.querySelector(`.walker[data-player="${p.id}"]`);
    if (!w) continue;
    for (const family of ["peek", "guard", "sneak", "slash", "plant"]) {
      assert.ok(!w.classList.contains(`motion-own-${family}-r`) && !w.classList.contains(`motion-own-${family}-l`),
        `${p.name} に自分のアクションモーションが付いてはいけない`);
    }
  }
});

test("キャラモーション第2弾：パス＆プレイで対象を選ぶと自分の番だけモーションが付く", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; p.clumsy = false; });
  humans[0].roleKey = "apprenticeSeer";
  // 受け渡しを全員分進めて夜入力へ
  for (let i = 0; i < humans.length; i++) {
    elements.get("pnpRevealBtn").onclick();
    elements.get("pnpConfirmBtn").onclick();
  }
  assert.equal(s.pnpStep, "nightCover");
  elements.get("pnpRevealBtn").onclick();
  assert.equal(s.pnpStep, "nightAction");
  const player = FB.pnpNightCurrentPlayer();
  assert.equal(player.id, humans[0].id);
  const target = s.players.find((p) => p.alive && p.id !== player.id);
  const stage = elements.get("stage");
  FB.selectTarget(target.id);
  const walker = stage.querySelector(`.walker[data-player="${player.id}"]`);
  assert.ok(walker, "自分の歩行者がステージにある");
  assert.ok(walker.classList.contains("motion-own-peek-r") || walker.classList.contains("motion-own-peek-l"),
    "自分の番の占いでのぞき込みモーションが付く");
  // 他の人間の歩行者には付かない
  const other = stage.querySelector(`.walker[data-player="${humans[1].id}"]`);
  assert.ok(other, "他の人間の歩行者がステージにある");
  for (const family of ["peek", "guard", "sneak", "slash", "plant"]) {
    assert.ok(!other.classList.contains(`motion-own-${family}-r`) && !other.classList.contains(`motion-own-${family}-l`),
      "他の人間の歩行者にモーションが付いてはいけない");
  }
});

test("キャラモーション第2弾：パス＆プレイの投票選択ではモーションが付かない", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; p.clumsy = false; });
  humans[0].roleKey = "apprenticeSeer";
  // 投票フェーズにして対象を選ぶ（夜のモーションが出てはいけない）
  s.phase = "vote";
  FB.draw();
  const target = s.players.find((p) => p.alive && p.id !== humans[0].id);
  const stage = elements.get("stage");
  FB.selectTarget(target.id);
  const walker = stage.querySelector(`.walker[data-player="${humans[0].id}"]`);
  assert.ok(walker, "自分の歩行者がステージにある");
  for (const family of ["peek", "guard", "sneak", "slash", "plant"]) {
    assert.ok(!walker.classList.contains(`motion-own-${family}-r`) && !walker.classList.contains(`motion-own-${family}-l`),
      "投票の選択で夜のモーションが出てはいけない");
  }
});

test("脱落アイコンのバッテン：脱落カードと結果行のアバターに ✕ が重なる", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // ゲーム画面のカードと結果画面の行、両方に ✕ のルールがある
  // （::after の描画自体はハーネスでは見えないため静的に確認する）。
  assert.match(style, /\.card\.dead \.avatar::after, \.result-row\.dead \.avatar::after \{[^}]*content: "✕"/);
  assert.match(style, /\.card\.dead \.avatar::after, \.result-row\.dead \.avatar::after \{[^}]*color: var\(--danger\)/);
  assert.match(style, /\.card\.dead \.avatar::after, \.result-row\.dead \.avatar::after \{[^}]*z-index: 2/);
  // PC（アバター64px）では ✕ をほぼ全面の 3.4rem に
  assert.match(style, /\.card\.dead \.avatar::after, \.result-row\.dead \.avatar::after \{[^}]*font-size: 3\.4rem;/);
  // 結果画面の行アバターは 40px なので ✕ は 2.4rem に抑える
  assert.match(style, /\.result-row\.dead \.avatar::after \{ font-size: 2\.4rem; \}/);
  // スマホ（アバター40px）では ✕ を 2.4rem に
  assert.match(style, /\.card\.dead \.avatar::after, \.result-row\.dead \.avatar::after \{ font-size: 2\.4rem; \}/);
  // 脱落カードはグレー背景＋薄さを戻す。カード全体に grayscale を
  // かけると ✕ までグレーになるので、カード自体に filter が無いこと
  const deadCardRule = style.match(/\.card\.dead \{[^}]*\}/)[0];
  assert.match(deadCardRule, /background: #e2e2ea/);
  assert.match(deadCardRule, /opacity: 0\.75/);
  assert.doesNotMatch(deadCardRule, /filter:/);
  // グレースケールは顔画像だけにかける（✕ は赤のまま残る）
  assert.match(style, /\.card\.dead \.avatar-img, \.result-row\.dead \.avatar-img \{ filter: grayscale\(1\); \}/);
  // 脱落カードの名前・メタもグレー系に
  assert.match(style, /\.card\.dead \.name \{ color: #6f6f78; \}/);
  assert.match(style, /\.card\.dead \.meta \{ color: #8a8a96; \}/);
  // 結果画面の行も同じ扱い（背景グレー＋名前・役職をグレー系に）
  const deadRowRule = style.match(/\.result-row\.dead \{[^}]*\}/)[0];
  assert.match(deadRowRule, /background: #e2e2ea/);
  assert.match(deadRowRule, /opacity: 0\.75/);
  assert.match(style, /\.result-row\.dead \.result-name \{ color: #6f6f78; \}/);
  assert.match(style, /\.result-row\.dead \.result-role \{ color: #8a8a96; \}/);
  // 生存者のカードには dead クラスが付かず、脱落すると付く
  // （✕ は dead クラス経由でのみ出るので、生存者には出ない）。
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const target = s.players.find((p) => p.alive && p.id !== s.playerId);
  const card = elements.get("cards").children[target.id];
  assert.ok(!card.className.includes("dead"), "生存中のカードに dead クラスが付いてはいけない");
  target.alive = false;
  FB.draw();
  const deadCard = elements.get("cards").children[target.id];
  assert.ok(deadCard.className.includes("dead"), "脱落したカードに dead クラスが付く");
  assert.ok(deadCard.innerHTML.includes('class="avatar"'), "脱落カードにアバターがある（✕ を重ねる対象）");
  // ドクター蘇生で生き返れば dead クラスが外れて ✕ も消える
  target.alive = true;
  FB.draw();
  const revivedCard = elements.get("cards").children[target.id];
  assert.ok(!revivedCard.className.includes("dead"), "蘇生したカードから dead クラスが外れる");
});

test("Feign風UI第2弾：結果画面は町のボード風ダークテーマ", () => {
  // 結果画面は #gameScreen の中にあるので、基本ルール（白いパネル）を
  // そのまま残し、#gameScreen 内だけダークテーマで上書きする。
  // （基本ルールの色を assert する既存テストを壊さないため。）
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // 基本ルールは白いパネルのまま（上書き方式の前提）。
  const basePanel = style.match(/\.result-panel \{[^}]*\}/)[0];
  assert.match(basePanel, /background: linear-gradient\(180deg, #fff 0%, #fdf4ff 100%\)/);
  // ゲーム画面内は濃紺グラデ＋白文字。
  const panel = style.match(/#gameScreen \.result-panel \{[^}]*\}/)[0];
  assert.match(panel, /background: linear-gradient\(180deg, #2a2145 0%, #1d1733 100%\)/);
  assert.match(panel, /border: 2px solid var\(--town-deep\)/);
  assert.match(panel, /color: #fff/);
  // 見出しはフェーズ名と同じゴールド→ピンクのグラデ文字。
  const title = style.match(/#gameScreen \.result-title \{[^}]*\}/)[0];
  assert.match(title, /background: linear-gradient\(90deg, var\(--gold\), var\(--pink\)\)/);
  assert.match(title, /background-clip: text/);
  assert.match(title, /color: transparent/);
  // サブ文言と役職名は薄紫、ハイライトはゴールド。
  assert.match(style, /#gameScreen \.result-sub \{ color: #cfc2ee; \}/);
  const highlight = style.match(/#gameScreen \.result-highlight \{[^}]*\}/)[0];
  assert.match(highlight, /background: rgba\(255, 201, 77, 0\.14\)/);
  assert.match(highlight, /border-color: rgba\(255, 201, 77, 0\.55\)/);
  assert.match(highlight, /color: var\(--gold\)/);
  // 行は半透明の白、脱落行はさらに薄く・名前と役職は淡いグレー紫。
  const row = style.match(/#gameScreen \.result-row \{[^}]*\}/)[0];
  assert.match(row, /background: rgba\(255, 255, 255, 0\.08\)/);
  assert.match(row, /border-color: rgba\(255, 255, 255, 0\.22\)/);
  assert.match(row, /color: #fff/);
  assert.match(style, /#gameScreen \.result-row \.result-role \{ color: #cfc2ee; \}/);
  const deadRow = style.match(/#gameScreen \.result-row\.dead \{[^}]*\}/)[0];
  assert.match(deadRow, /background: rgba\(255, 255, 255, 0\.05\)/);
  assert.match(style, /#gameScreen \.result-row\.dead \.result-name \{ color: #b0a6cc; \}/);
  assert.match(style, /#gameScreen \.result-row\.dead \.result-role \{ color: #8f86ad; \}/);
});

test("Feign風UI第2弾：タイトル画面はロビー風レイアウト（参加者一覧＋設定パネルの左右配置）", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // 参加者一覧と設定パネルは .lobby にまとめる。基本は1列（設定→参加者）。
  const lobby = style.match(/\.lobby \{[^}]*\}/)[0];
  assert.match(lobby, /display: grid/);
  assert.match(lobby, /gap: 14px/);
  assert.match(lobby, /width: 100%/);
  assert.match(lobby, /max-width: 880px/);
  assert.doesNotMatch(lobby, /grid-template-columns/);
  // 幅641px以上でだけ左右2列にし、参加者を左・設定を右に置く。
  assert.match(style, /@media \(min-width: 641px\) \{[\s\S]*?\.lobby \{ grid-template-columns: 1fr 1fr; align-items: start; \}/);
  assert.match(style, /@media \(min-width: 641px\) \{[\s\S]*?\.lobby-roster \{ order: -1; \}/);
  // 参加者パネルはゲーム画面と同じ町のボード風ダークテーマ。
  const roster = style.match(/\.lobby-roster \{[^}]*\}/)[0];
  assert.match(roster, /background: linear-gradient\(180deg, #2a2145 0%, #1d1733 100%\)/);
  assert.match(roster, /border: 2px solid var\(--town-deep\)/);
  assert.match(roster, /color: #fff/);
  const head = style.match(/\.lobby-head \{[^}]*\}/)[0];
  assert.match(head, /color: var\(--gold\)/);
  const note = style.match(/\.lobby-note \{[^}]*\}/)[0];
  assert.match(note, /color: #cfc2ee/);
  // 参加者チップは2列グリッドで、半透明の白い pill。
  const list = style.match(/\.lobby-roster-list \{[^}]*\}/)[0];
  assert.match(list, /grid-template-columns: 1fr 1fr/);
  const item = style.match(/\.lobby-roster-item \{[^}]*\}/)[0];
  assert.match(item, /background: rgba\(255, 255, 255, 0\.08\)/);
  // HTML: .lobby の中に設定パネルと参加者一覧が入る。
  assert.match(html, /<div class="lobby">\s*<div class="settings-panel"/);
  assert.match(html, /<div class="lobby-roster" role="group" aria-label="参加者">/);
  assert.match(html, /<ul id="lobbyRosterList" class="lobby-roster-list"><\/ul>/);
  // スマホ（641px以下）の既存寸法は変えない：タイトル画面とパレードの
  // モバイル用ルールがそのまま残っている。
  assert.match(style, /\.title-screen \{ min-height: 52vh; gap: 14px; \}/);
  assert.match(style, /\.parade \{ height: 118px; margin-top: 6px; \}/);
});

test("Feign風UI第2弾：ステージの町並みは家・街灯・夜の窓明かり", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // 旧版の絵文字の家並みはなくなり、SVG のシルエットに置き換わる。
  assert.doesNotMatch(style, /🏠 🏡 🏠 🏘️ 🏠/);
  // 家並みは ::before に SVG（屋根＋窓＋木）で描き、ステージ下部に並べる。
  const houses = style.match(/#gameScreen \.stage::before \{[^}]*\}/)[0];
  assert.match(houses, /content: ""/);
  assert.match(houses, /bottom: 0/);
  assert.match(houses, /height: 44px/);
  assert.match(houses, /z-index: 0/);
  assert.match(houses, /background-image: url\("data:image\/svg\+xml,/);
  assert.match(houses, /background-repeat: repeat-x/);
  assert.match(houses, /background-position: left bottom/);
  assert.match(houses, /background-size: 220px 44px/);
  assert.match(houses, /polygon points='4,18 31,4 58,18'/); // 屋根
  assert.match(houses, /%23ffe9a8/); // 昼の窓
  assert.match(houses, /%234e8a5f/); // 木
  // 街灯は ::after に SVG（柱＋灯り）で描く。家並みより細かく繰り返す。
  const lamps = style.match(/#gameScreen \.stage::after \{[^}]*\}/)[0];
  assert.match(lamps, /content: ""/);
  assert.match(lamps, /bottom: 0/);
  assert.match(lamps, /height: 44px/);
  assert.match(lamps, /z-index: 0/);
  assert.match(lamps, /background-image: url\("data:image\/svg\+xml,/);
  assert.match(lamps, /background-repeat: repeat-x/);
  assert.match(lamps, /background-size: 110px 44px/);
  // 夜は窓明かりが金色に灯り（ハロー付き）、街灯の光も強くなる。
  const nightHouses = style.match(/body\[data-phase="night"\] #gameScreen \.stage::before \{[^}]*\}/)[0];
  assert.match(nightHouses, /%23ffd24d/);
  assert.match(nightHouses, /opacity='0\.3'/); // 窓のハロー
  assert.doesNotMatch(nightHouses, /%23ffe9a8/); // 昼の窓色は使わない
  const nightLamps = style.match(/body\[data-phase="night"\] #gameScreen \.stage::after \{[^}]*\}/)[0];
  assert.match(nightLamps, /opacity='0\.45'/); // 昼（0.18）より強い灯り
  // 歩行者は z-index: 1 で町並み（0）より前に出る。
  assert.match(style, /\.walker \{ position: absolute; bottom: 8px; left: 0; z-index: 1;/);
  // スマホ（641px以下）は町並みを縮小し、ステージと歩行者の既存寸法は変えない。
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?#gameScreen \.stage::before \{ height: 30px; background-size: 150px 30px; \}/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?#gameScreen \.stage::after \{ height: 30px; background-size: 75px 30px; \}/);
  assert.match(style, /@media \(max-width: 640px\) \{ \.stage \{ height: 64px; \} \.stage \.wbody img \{ height: 50px; \} \}/);
  assert.match(style, /\.stage \{ position: relative; height: 92px;/);
  assert.match(style, /\.stage \.wbody img \{ height: 74px; \}/);
});

test("Feign風UI第2弾：ログパネルはチャット／ノート風の見出しと配置", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // 基本ルールはそのまま（白いパネル・.log の高さ）。上書き方式の前提。
  const basePanel = style.match(/^\s*\.screen \{[^}]*\}/m)[0];
  assert.match(basePanel, /background: var\(--panel\)/);
  const baseLog = style.match(/^\s*\.log \{[^}]*\}/m)[0];
  assert.match(baseLog, /background: #fcf9ff/);
  assert.match(baseLog, /height: clamp\(220px, 34vh, 360px\)/);
  // ゲーム画面内のログセクションは町のボード風ダークテーマ。
  const section = style.match(/#gameScreen \.right-panel \.log-section \{[^}]*\}/)[0];
  assert.match(section, /background: linear-gradient\(180deg, #2a2145 0%, #1d1733 100%\)/);
  assert.match(section, /border: 2px solid var\(--town-deep\)/);
  assert.match(section, /color: #fff/);
  // 見出しはゴールド文字のヘッダー風（濃紺の帯）で、アイコン付き。
  const toggle = style.match(/#gameScreen \.log-toggle \{[^}]*\}/)[0];
  assert.match(toggle, /background: rgba\(20, 14, 38, 0\.55\)/);
  assert.match(toggle, /border: 1px solid rgba\(255, 255, 255, 0\.25\)/);
  assert.match(toggle, /color: var\(--gold\)/);
  assert.match(style, /#gameScreen #dialogueLogToggle::before \{ content: "💬 "; \}/);
  assert.match(style, /#gameScreen #actionLogToggle::before \{ content: "📝 "; \}/);
  // ログ本体は濃紺の半透明＋白文字。
  const log = style.match(/#gameScreen \.log \{[^}]*\}/)[0];
  assert.match(log, /background: rgba\(20, 14, 38, 0\.55\)/);
  assert.match(log, /border-color: rgba\(255, 255, 255, 0\.25\)/);
  assert.match(log, /color: #fff/);
  // セリフの各行は吹き出し風、行動ログの各行はノート風（左に紫の罫）。
  const bubble = style.match(/#gameScreen #dialogueLog p \{[^}]*\}/)[0];
  assert.match(bubble, /background: rgba\(255, 255, 255, 0\.08\)/);
  assert.match(bubble, /border-radius: 12px/);
  const note = style.match(/#gameScreen #actionLog p \{[^}]*\}/)[0];
  assert.match(note, /border-left: 3px solid #cfc2ee/);
  // .log の高さ・折りたたみの既存ルールは変わらない。
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.log \{ height: min\(24vh, 220px\);/);
  assert.match(html, /<button type="button" class="log-toggle" id="dialogueLogToggle" aria-expanded="false" aria-controls="dialogueLog">▸ セリフ<\/button>/);
  assert.match(html, /<button type="button" class="log-toggle" id="actionLogToggle" aria-expanded="false" aria-controls="actionLog">▸ 行動ログ<\/button>/);
});

test("役職アイコン: ROLES 全役職に仕様通りのアイコンがあり、重複・キャラ絵文字との衝突がない", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  const expected = {
    apprenticeSeer: "🔮", guardian: "🛡️", tracker: "👣", police: "🚔",
    lookout: "🔭", trapper: "🪤", doctor: "🩺", mouse: "🐭",
    politician: "🗳️", villager: "🏠", fakeGirl: "🎭", mimic: "🪞",
    bomber: "💣", baka: "🃏",
  };
  const icons = [];
  for (const [key, icon] of Object.entries(expected)) {
    assert.equal(FB.ROLES[key].icon, icon, `${key} のアイコン`);
    icons.push(icon);
  }
  assert.equal(new Set(icons).size, icons.length, "アイコンの重複なし");
  // キャラ絵文字（プレイヤーアイコン）と被らないこと。
  const charEmojis = ["🌸", "🪄", "🧁", "🎀", "💫", "🫧", "🍬", "🌙"];
  for (const icon of icons) {
    assert.ok(!charEmojis.includes(icon), `キャラ絵文字と衝突: ${icon}`);
  }
  // 役職ボード（共有モジュールの buildRoleGuideView が生成し、
  // renderRoleGuide が描く）にも同じアイコンが説明ボタンとして並んでいる。
  const tiles = FB.buildRoleGuideViewLogic();
  for (const [key, icon] of Object.entries(expected)) {
    const name = FB.ROLES[key].name;
    const tile = tiles.find(t => t.roleKey === key);
    assert.ok(tile, `ボードに ${name} のタイル`);
    assert.ok(tile.iconButtonHtml.includes(`data-role-info="${key}" aria-label="${name}の簡単な説明を見る">${icon}</button>`), `ボードに ${icon} ${name} のボタン`);
    assert.ok(tile.tileHtml.includes(`<strong>${name}</strong>`), `ボードに ${name}`);
  }
});

test("スマホ1画面レイアウト: ≤980px で右パネルはタブ式1列、≤640px でカード4列・ログが詰まる", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /@media \(max-width: 980px\) \{[\s\S]*?\.right-panel \{ position: static; grid-template-columns: 1fr; \}/);
  assert.match(style, /@media \(max-width: 980px\) \{[\s\S]*?#logTabs \{ display: flex; \}\s*\.right-panel \.tab-hidden, \.right-panel \.log-section h3 \{ display: none; \}/);
  assert.match(html, /<div id="logTabs">/);
  // ≤640px: カード4列・縦型、役職カード2列グリッド、ログ高さ 24vh/220px。
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.cards \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); gap: 8px; \}/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.card \{[^}]*display: block; text-align: center;/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.player-role-meta \{[^}]*grid-template-columns: 1fr 1fr;/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.player-role-meta div:nth-child\(n\+3\) \{ grid-column: 1 \/ -1; \}/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.log \{ height: min\(24vh, 220px\);/);
  // 名前・メタは1行省略（狭い4列でも折り返して縦を食わない）。
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.name \{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.meta \{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
  // 生存者のメタはスマホで「？」だけ（「 ・ 生存中」を隠す）。
  assert.match(style, /@media \(max-width: 640px\) \{[\s\S]*?\.meta-state \{ display: none; \}/);
  // 吹き出しのしっぽは中央のまま（縦型カードのアバターは中央）。
  assert.doesNotMatch(style, /\.speech-bubble::after \{ left: 22px;/);
});

test("カードのメタ: 脱落は表示役職アイコン1つ、生存は「？」のみ（バカの実役職は漏れない）", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  // 生存カードは「？」＋「 ・ 生存中」（PC表示。スマホでは CSS が後者を隠す）。
  const alive = others[0];
  FB.draw();
  const aliveCard = elements.get("cards").children[alive.id];
  assert.ok(aliveCard.innerHTML.includes("？"), "生存カードは「？」");
  assert.ok(!aliveCard.innerHTML.includes("🏠"), "生存カードに役職アイコンは出ない");
  // 脱落カードは表示役職のアイコン1つ（役職名テキストなし）。
  const dead = others[1];
  dead.roleKey = "guardian";
  dead.alive = false;
  FB.draw();
  const deadCard = elements.get("cards").children[dead.id];
  assert.ok(deadCard.innerHTML.includes("🛡️"), `脱落カードは守り手アイコン: ${deadCard.innerHTML}`);
  assert.ok(!deadCard.innerHTML.includes("守り手"), "脱落カードに役職名テキストは出ない");
  assert.ok(!deadCard.innerHTML.includes("脱落済み"), "脱落カードに「脱落済み」テキストは出ない");
  assert.match(deadCard.getAttribute("aria-label"), /守り手、脱落済み/);
  // 脱落したバカは表示役職のアイコンで、🃏（実役職）は出ない。
  const baka = others[2];
  baka.roleKey = "baka";
  baka.fakeDisplayRoleKey = "apprenticeSeer";
  baka.alive = false;
  FB.draw();
  const bakaCard = elements.get("cards").children[baka.id];
  assert.ok(bakaCard.innerHTML.includes("🔮"), `バカのカードは表示役職アイコン: ${bakaCard.innerHTML}`);
  assert.ok(!bakaCard.innerHTML.includes("🃏"), "バカの実役職アイコンは出ない");
  assert.ok(!bakaCard.innerHTML.includes("バカ"));
  assert.match(bakaCard.getAttribute("aria-label"), /見習い占い師、脱落済み/);
  // 蘇生で生き返れば「？」に戻る。
  dead.alive = true;
  FB.draw();
  assert.ok(elements.get("cards").children[dead.id].innerHTML.includes("？"));
});

test("役職アイコン併記: 役職画面・役職カード・結果画面の役職名の前にアイコンが付く", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  me.clumsy = false;
  assert.ok(FB.roleHtmlFor(me).includes('data-role-info="apprenticeSeer"'), "役職画面に説明ボタン");
  assert.ok(FB.roleHtmlFor(me).includes("🔮"), "役職画面にアイコン");
  assert.ok(FB.roleHtmlFor(me).includes("見習い占い師"), "役職画面に役職名");
  FB.updateInGameRoleCard();
  assert.equal(elements.get("roleCardName").textContent, "見習い占い師");
  assert.ok(elements.get("roleCardIcon").innerHTML.includes("🔮"), "役職カードにアイコン");
  // バカの役職画面・役職カードは表示役職のアイコンになる。
  me.roleKey = "baka";
  me.fakeDisplayRoleKey = "guardian";
  assert.ok(FB.roleHtmlFor(me).includes('data-role-info="guardian"'), "バカの役職画面は表示役職のボタン");
  assert.ok(FB.roleHtmlFor(me).includes("🛡️"));
  assert.ok(!FB.roleHtmlFor(me).includes("🃏"));
  assert.ok(!FB.roleHtmlFor(me).includes('data-role-info="baka"'), "バカ実役職のボタンは出ない");
  FB.updateInGameRoleCard();
  assert.equal(elements.get("roleCardName").textContent, "守り手");
  assert.ok(elements.get("roleCardIcon").innerHTML.includes('data-role-info="guardian"'));
  // 結果画面は種明かしなので実役職のアイコン。
  const seer = s.players.find((p) => p.id !== me.id);
  seer.roleKey = "apprenticeSeer";
  seer.clumsy = false;
  FB.showResults("🎉 イノセント陣営の勝利！インポスターを全員追放したよ！");
  const rows = elements.get("resultRows").innerHTML;
  assert.ok(rows.includes('data-role-info="baka"'), "結果画面にバカの実役職ボタン");
  assert.ok(rows.includes("🃏"), "結果画面にバカの実役職アイコン");
  assert.ok(rows.includes("バカ"), "結果画面にバカの実役職名");
  assert.ok(rows.includes('data-role-info="apprenticeSeer"'), "結果画面に占い師ボタン");
  assert.ok(rows.includes("🔮"), "結果画面に占い師アイコン");
  assert.ok(rows.includes("見習い占い師"), "結果画面に占い師の名前");
});

test("ログの折りたたみ: 見出しがトグルボタンになり、aria-controls と CSS がある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<button type="button" class="log-toggle" id="dialogueLogToggle" aria-expanded="false" aria-controls="dialogueLog">▸ セリフ<\/button>/);
  assert.match(html, /<button type="button" class="log-toggle" id="actionLogToggle" aria-expanded="false" aria-controls="actionLog">▸ 行動ログ<\/button>/);
  // aria-live は維持（折りたたみで消えていない）。
  assert.match(html, /<div id="dialogueLog" class="log" aria-live="polite">/);
  assert.match(html, /<div id="actionLog" class="log" aria-live="polite">/);
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /\.log-toggle \{[^}]*cursor: pointer;/);
  assert.match(style, /\.log-toggle:focus-visible \{[^}]*outline:/);
});

test("ログの折りたたみ: 既定は全てたたみ、トグルで個別に開閉でき、状態が保存される", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  // 既定（保存なし）は全て折りたたみ。
  assert.ok(elements.get("selfLog").classList.contains("hidden"));
  assert.equal(elements.get("selfLogToggle").getAttribute("aria-expanded"), "false");
  assert.equal(elements.get("selfLogToggle").textContent, "▸ 自分の結果");
  assert.ok(elements.get("dialogueLog").classList.contains("hidden"), "セリフは既定でたたむ");
  assert.ok(elements.get("actionLog").classList.contains("hidden"), "行動ログは既定でたたむ");
  assert.equal(elements.get("dialogueLogToggle").getAttribute("aria-expanded"), "false");
  assert.equal(elements.get("dialogueLogToggle").textContent, "▸ セリフ");
  assert.equal(elements.get("actionLogToggle").getAttribute("aria-expanded"), "false");
  assert.equal(elements.get("actionLogToggle").textContent, "▸ 行動ログ");
  // セリフだけ開く（行動ログはたたんだまま）。
  elements.get("dialogueLogToggle").onclick();
  assert.ok(!elements.get("dialogueLog").classList.contains("hidden"), "セリフが開く");
  assert.ok(elements.get("actionLog").classList.contains("hidden"), "行動ログはたたんだまま");
  assert.equal(elements.get("dialogueLogToggle").getAttribute("aria-expanded"), "true");
  assert.equal(elements.get("dialogueLogToggle").textContent, "▾ セリフ");
  // 状態が保存される。
  assert.equal(localStorage.getItem(FB.LOG_FOLD_KEY), JSON.stringify({ dialogue: false, action: true, self: true }));
  // もう一度押すとたたみ直す。
  elements.get("dialogueLogToggle").onclick();
  assert.ok(elements.get("dialogueLog").classList.contains("hidden"));
  assert.equal(localStorage.getItem(FB.LOG_FOLD_KEY), JSON.stringify({ dialogue: true, action: true, self: true }));
  // setLogFolded でも同じ状態になる。
  FB.setLogFolded("action", false);
  assert.ok(!elements.get("actionLog").classList.contains("hidden"), "行動ログが開く");
  assert.equal(elements.get("actionLogToggle").getAttribute("aria-expanded"), "true");
});

test("ログの折りたたみ: 保存された開閉状態が次回起動時に復元される", () => {
  const { elements } = loadGame({
    seedSettings: BASE_SETTINGS,
    seedStorage: { fakeBloomLogFold: JSON.stringify({ dialogue: false, action: true }) },
  });
  assert.ok(!elements.get("dialogueLog").classList.contains("hidden"), "保存で開いていたセリフは開いたまま");
  assert.ok(elements.get("actionLog").classList.contains("hidden"), "保存でたたんでいた行動ログはたたんだまま");
  assert.equal(elements.get("dialogueLogToggle").getAttribute("aria-expanded"), "true");
  assert.equal(elements.get("dialogueLogToggle").textContent, "▾ セリフ");
});

test("ログの折りたたみ: 保存データが壊れていても両方たたんだ既定で始まる", () => {
  const broken = loadGame({ seedSettings: BASE_SETTINGS, seedStorage: { fakeBloomLogFold: "not-json{" } });
  assert.ok(broken.elements.get("dialogueLog").classList.contains("hidden"));
  assert.ok(broken.elements.get("actionLog").classList.contains("hidden"));
  // 片方だけ不正な値は、その片方だけ既定に戻る。
  const partial = loadGame({
    seedSettings: BASE_SETTINGS,
    seedStorage: { fakeBloomLogFold: JSON.stringify({ dialogue: false, action: "yes" }) },
  });
  assert.ok(!partial.elements.get("dialogueLog").classList.contains("hidden"), "正しい値は生かす");
  assert.ok(partial.elements.get("actionLog").classList.contains("hidden"), "不正な値は既定（たたむ）に戻る");
});

test("ログの折りたたみ: 新しい行が追加されても自動で開き直さない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  // ゲーム開始の行が行動ログに入っても、たたんだまま。
  assert.ok(elements.get("actionLog").children.length > 0, "行動ログに行が入る");
  assert.ok(elements.get("actionLog").classList.contains("hidden"), "追記してもたたんだまま");
  // 議論のセリフが入っても、セリフログはたたんだまま。
  let discussed = false;
  for (let i = 0; i < 15 && !discussed; i++) {
    FB.setupGame();
    const s = FB.state;
    const alive = s.players.filter((p) => p.alive);
    s.selectedId = alive.find((p) => p.id !== s.playerId).id;
    FB.runNight();
    if (FB.state.phase !== "morning") continue;
    FB.morningToDiscussion();
    discussed = true;
  }
  assert.ok(discussed, "議論まで進んだ");
  assert.ok(elements.get("dialogueLog").children.length > 0, "セリフログに行が入る");
  assert.ok(elements.get("dialogueLog").classList.contains("hidden"), "セリフも追記で開かない");
});

test("カットインのキャラアニメ：顔の CSS と種類別・系統別キーフレームがある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.ok(html.includes('id="cutinChar"'), "カットイン帯に顔の要素がない");
  for (const name of ["cutinFlinch", "cutinBlast", "cutinFloat", "cutinHop", "cutinSway", "cutinPop",
    "cutinOwnPeek", "cutinOwnGuard", "cutinOwnSneak", "cutinOwnSlash", "cutinOwnPlant"]) {
    assert.ok(html.includes(`@keyframes ${name}`), `${name} のキーフレームがない`);
  }
  assert.match(html, /\.cutin-char \{[^}]*display: flex/);
  assert.match(html, /\.cutin-face \{[^}]*width: 96px/);
  // 種類別モーション（attack＝よろめき、bomb＝吹っ飛び、protect＝浮く、info＝跳ねる、phase＝ゆらゆら）
  for (const [kind, anim] of [["attack", "cutinFlinch"], ["bomb", "cutinBlast"], ["protect", "cutinFloat"],
    ["info", "cutinHop"], ["phase", "cutinSway"]]) {
    assert.ok(html.includes(`.cutin[data-kind="${kind}"] .cutin-face:not(.small) { animation: ${anim}`),
      `${kind} の顔モーションルールがない`);
  }
  // 自分のアクションの系統モーション（種類別より後ろ＝優先される）
  for (const family of ["peek", "guard", "sneak", "slash", "plant"]) {
    assert.ok(html.includes(`.cutin-char[data-own="${family}"] .cutin-face:not(.small)`),
      `系統 ${family} の顔モーションルールがない`);
  }
  assert.ok(html.indexOf('.cutin-char[data-own="peek"]') > html.indexOf('.cutin[data-kind="attack"]'),
    "系統モーションのルールが種類別より後ろにない（優先されない）");
  // 動きを減らす設定ではカットインの顔アニメも止まる
  assert.ok(html.includes(".cutin-band, .cutin-char,"), "reduced-motion の対象に .cutin-char がない");
  // スマホでは顔を小さくする
  assert.ok(html.includes("@media (max-width: 640px) { .cutin-face { width: 76px;"));
});

test("カットインのキャラアニメ：charId 付きで顔が出て、なしでは隠れたまま", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const me = humanOf(FB);
  // charId 0（falsy な id）でも顔が出ること
  FB.showCutin("テスト", "サブ", "info", null, { charId: 0 });
  const charBox = elements.get("cutinChar");
  assert.ok(!charBox.classList.contains("hidden"), "charId 付きなのに顔が出ていない");
  assert.ok(charBox.innerHTML.includes(FB.state.players[0].icon), "0番の顔が出ていない");
  assert.ok(charBox.innerHTML.includes('class="cutin-face"'), "顔の要素がない");
  assert.equal(charBox.dataset.own, "", "系統モーションなしのはず");
  elements.get("cutin").onclick();
  // 顔なしカットインでは隠れたまま（前の顔が残らない）
  FB.showCutin("テスト2", "", "phase");
  assert.ok(charBox.classList.contains("hidden"), "顔なしなのに顔が出ている");
  assert.equal(charBox.innerHTML, "", "顔なしなのに前の顔が残っている");
  elements.get("cutin").onclick();
  assert.ok(charBox.classList.contains("hidden"), "閉じたあとも顔が隠れたままのはず");
});

test("カットインのキャラアニメ：自分の夜アクションは自分の顔＋系統モーション＋相手の小さい顔", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  me.clumsy = false;
  const target = others[0];
  FB.state.selectedId = target.id;
  FB.runNight();
  // 最初のカットインは自分の占い（個人）
  const charBox = elements.get("cutinChar");
  assert.ok(!charBox.classList.contains("hidden"), "自分のアクションの顔が出ていない");
  assert.equal(charBox.dataset.own, "peek", "占いは peek 系統のはず");
  assert.ok(charBox.innerHTML.includes(me.icon), "自分の顔が出ていない");
  assert.ok(charBox.innerHTML.includes(target.icon), "相手の顔が出ていない");
  assert.ok(charBox.innerHTML.includes('class="cutin-face small"'), "相手の顔が小さくない");
  assert.equal(elements.get("cutin").dataset.kind, "info", "占いのカットイン種別のはず");
});

test("カットインのキャラアニメ：夜の襲撃カットインに被害者の顔が出る（よろめき）", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "fakeGirl";
  const victim = others[0];
  FB.state.selectedId = victim.id;
  FB.runNight();
  assert.equal(FB.state.nightReport.type, "eliminated");
  const charBox = elements.get("cutinChar");
  // 個人カットイン（襲撃・slash 系統）を送る
  assert.equal(charBox.dataset.own, "slash", "襲撃は slash 系統のはず");
  elements.get("cutin").onclick();
  // 襲撃カットイン：被害者の顔だけ（相手の小さい顔はない）
  assert.ok(!charBox.classList.contains("hidden"), "被害者の顔が出ていない");
  assert.equal(charBox.dataset.own, "", "公開カットインに系統モーションが付いてはいけない");
  assert.ok(charBox.innerHTML.includes(victim.icon), "被害者の顔が出ていない");
  assert.ok(!charBox.innerHTML.includes("cutin-face small"), "被害者カットインに小さい顔があってはいけない");
  assert.equal(elements.get("cutin").dataset.kind, "attack");
});

test("カットインのキャラアニメ：防がれた襲撃のカットインには誰の顔も出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "guardian";
  const fake = others[0];
  fake.roleKey = "fakeGirl";
  const victim = others[1];
  const s = craftNight(FB, { [me.id]: victim.id, [fake.id]: victim.id });
  FB.resolveNightActions(me, victim, FB.state.players.filter((p) => p.alive));
  assert.equal(s.nightReport.type, "blocked", "守り手の護衛で襲撃が防がれるはず");
  FB.draw();
  FB.nightCutins(me, victim, null);
  const charBox = elements.get("cutinChar");
  // 個人カットイン（護衛・guard 系統）には自分の顔が出る
  assert.equal(charBox.dataset.own, "guard", "護衛は guard 系統のはず");
  elements.get("cutin").onclick();
  // 「襲撃は防がれた」カットイン：守った人・狙われた人は未発表なので顔なし
  assert.ok(charBox.classList.contains("hidden"), "防がれたカットインに顔が出てはいけない");
  assert.equal(charBox.innerHTML, "");
  assert.equal(elements.get("cutinTitle").textContent, "🛡️ 襲撃は防がれた！");
});

test("カットインのキャラアニメ：爆弾の不発カットインには誰の顔も出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  resetToVillagers(FB);
  const me = humanOf(FB);
  const target = FB.state.players.find((p) => p.id !== me.id);
  const s = FB.state;
  s.humanBlocked = false;
  s.nightActionTypes = {};
  s.nightReport = null;
  s.bombReport = { explodedVictims: [], fizzled: true };
  s.trapReport = null;
  s.doctorReport = null;
  FB.nightCutins(me, target, null);
  const charBox = elements.get("cutinChar");
  // 村ガール（能力なし）の夜行動カットインは顔なし
  assert.ok(charBox.classList.contains("hidden"), "静かな夜のカットインに顔が出てはいけない");
  elements.get("cutin").onclick();
  // 「爆弾は不発」カットインも顔なし
  assert.ok(charBox.classList.contains("hidden"), "不発のカットインに顔が出てはいけない");
  assert.equal(charBox.innerHTML, "");
  assert.equal(elements.get("cutinTitle").textContent, "💣 爆弾は不発だった");
});

test("カットインのキャラアニメ：追放カットインに追放された人の顔が出る", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2", bomber: "off" } });
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  s.players.forEach((p) => { p.roleKey = "villager"; p.fakeDisplayRoleKey = null; });
  humans[0].roleKey = "politician";
  cpus[0].roleKey = "fakeGirl";
  const targetA = cpus[0];
  const targetB = cpus[1];
  s.phase = "vote";
  const votes = new Map();
  FB.addVoteTo(votes, targetA.id, humans[0]);
  FB.addVoteTo(votes, targetB.id, humans[1]);
  FB.tallyVotes(votes);
  assert.equal(targetA.alive, false);
  const charBox = elements.get("cutinChar");
  assert.ok(!charBox.classList.contains("hidden"), "追放された人の顔が出ていない");
  assert.ok(charBox.innerHTML.includes(targetA.icon), "追放された人の顔が出ていない");
  assert.ok(!charBox.innerHTML.includes(targetB.icon), "追放されなかった人の顔が出てはいけない");
  assert.equal(elements.get("cutin").dataset.kind, "phase");
});

test("カットインのキャラアニメ：マウス公開のカットインに公開された人の顔が出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const others = resetToVillagers(FB);
  const me = humanOf(FB);
  const target = others[0];
  FB.revealMouse(me, target);
  const charBox = elements.get("cutinChar");
  assert.ok(!charBox.classList.contains("hidden"), "公開された人の顔が出ていない");
  assert.ok(charBox.innerHTML.includes(target.icon), "公開された人の顔が出ていない");
  assert.equal(elements.get("cutin").dataset.kind, "info");
  assert.equal(elements.get("cutinTitle").textContent, "🐭 役職公開");
});

test("ファビコン: head にインライン SVG のアイコンがある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
  // favicon.ico への外部リクエストを出さないよう、data URI の SVG を1つだけ置く。
  const links = [...head.matchAll(/<link rel="icon"[^>]*>/g)];
  assert.equal(links.length, 1, "favicon の link が1つない");
  const href = links[0][0].match(/href="([^"]*)"/)[1];
  assert.ok(href.startsWith("data:image/svg+xml,"), "SVG の data URI ではない");
  assert.ok(href.includes("%3Csvg"), "SVG 本体がない");
  assert.ok(href.includes("🌸"), "花の絵文字がない");
  assert.ok(href.includes("%23ff6fb3"), "テーマ色（ピンク）がない");
});

test("役職アイコン拡大とFeign風UI: ボタンは大きく、ゲーム画面は町のボード風ダークテーマ", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  // アイコンボタンは従来の 1.05rem から拡大（基本 1.65rem／ボード 2rem）。
  assert.match(style, /\.role-icon-btn \{[^}]*width: 44px; height: 44px;[^}]*font-size: 1\.65rem;/);
  assert.match(style, /\.role-tile \.role-icon-btn \{[^}]*font-size: 2rem;/);
  assert.match(style, /\.card \.role-icon-btn \{[^}]*font-size: 1\.6rem;/);
  // 陣営カラーの枠（Feign のダッシュボード風）。
  assert.match(style, /\.role-icon-btn\.faction-innocent \{ border-color: var\(--innocent\); \}/);
  assert.match(style, /\.role-icon-btn\.faction-impostor \{ border-color: var\(--impostor\); \}/);
  assert.match(style, /\.role-icon-btn\.faction-neutral \{ border-color: var\(--neutral\); \}/);
  // ゲーム画面はダークな町のボード、選択中はゴールド枠、ステージに家並み
  // （Feign風UI第2弾その3で絵文字から SVG のシルエットに置き換わった）。
  assert.match(style, /#gameScreen \{[^}]*linear-gradient\(180deg, #342a55/);
  assert.match(style, /#gameScreen \.card\.selected \{[^}]*outline: 3px solid var\(--gold\);/);
  assert.match(style, /#gameScreen \.stage::before \{[^}]*data:image\/svg\+xml/);
  // 役職ボードは陣営カラーのタイル一覧。
  assert.match(style, /\.role-tile\.faction-innocent \{[^}]*border-left-color: var\(--innocent\);/);
  assert.match(style, /\.role-tile\.faction-impostor \{[^}]*border-left-color: var\(--impostor\);/);
  assert.ok(html.includes("役職ボード（アイコンを押すと簡単な説明）"), "ボードの見出し");
  assert.ok(html.includes('id="roleInfoBackdrop"'), "ポップオーバーの土台がある");
});

test("役職説明ポップオーバー: showRoleInfo で短い説明が出て、閉じられる", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  // ハーネスは静的 HTML の class を再現しないため、まず閉じてから検証する
  // （実ブラウザでは markup の hidden で最初から閉じている）。
  FB.closeRoleInfo();
  assert.ok(elements.get("roleInfoBackdrop").classList.contains("hidden"), "閉じている");
  FB.showRoleInfo("guardian");
  assert.ok(!elements.get("roleInfoBackdrop").classList.contains("hidden"), "開いた");
  assert.equal(elements.get("roleInfoName").textContent, "守り手");
  assert.equal(elements.get("roleInfoDesc").textContent, FB.ROLES.guardian.shortDesc);
  assert.equal(elements.get("roleInfoFactionChip").textContent, "イノセント");
  // 未知のキーは何も起きない（開いたままの内容も変わらない）。
  FB.showRoleInfo("no-such-role");
  assert.equal(elements.get("roleInfoName").textContent, "守り手");
  FB.closeRoleInfo();
  assert.ok(elements.get("roleInfoBackdrop").classList.contains("hidden"), "閉じた");
});

test("役職説明ポップオーバー: document のキャプチャ委譲でアイコンのクリックだけ拾い、親へ伝えない", () => {
  const { FB, elements, sandbox } = loadGame({ seedSettings: BASE_SETTINGS });
  const clicks = (sandbox.document._listeners.click || []);
  assert.equal(clicks.length, 1, "委譲リスナーが1つ登録されている");
  assert.equal(clicks[0].capture, true, "キャプチャ段階で拾う");
  let stopped = false;
  const btn = { dataset: { roleInfo: "tracker" }, focus() {}, closest(sel) { return sel === "[data-role-info]" ? this : null; } };
  sandbox.document.dispatch("click", {
    target: btn,
    preventDefault() {},
    stopPropagation() { stopped = true; },
  });
  assert.ok(stopped, "親のクリック処理へ伝えない");
  assert.ok(!elements.get("roleInfoBackdrop").classList.contains("hidden"), "ポップオーバーが開く");
  assert.equal(elements.get("roleInfoName").textContent, "追跡係");
  // アイコン以外のクリックは素通りする。
  FB.closeRoleInfo();
  sandbox.document.dispatch("click", {
    target: { closest() { return null; } },
    preventDefault() { throw new Error("アイコン以外で preventDefault しない"); },
    stopPropagation() { throw new Error("アイコン以外で stopPropagation しない"); },
  });
  assert.ok(elements.get("roleInfoBackdrop").classList.contains("hidden"), "アイコン以外では開かない");
});

test("オンライン入口：ハーネス環境（location なし）では入口ボタンは hidden のまま", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(FB.isOnlineAvailableLogic(""), false);
  assert.equal(FB.connectOnline(), false, "WebSocket がない環境では接続しない");
  // 入口ボタンは HTML で hidden 付きで置き、サーバー配信のときだけ
  // JS が外す（Pages 版では hidden のまま。ハーネスのスタブは初期
  // クラスを再現しないため、ここでは HTML の原文で確認する）。
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<button id="onlineBtn" class="secondary hidden">オンラインで遊ぶ<\/button>/);
});

test("オンライン入口：サーバー配信の合図があると isServerServed が true になり、入口判定も通る", () => {
  // 合図なし（Pages 版の静的ファイルと同じ状態）では false のまま。
  const plain = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(plain.FB.isServerServed(), false);
  assert.equal(plain.FB.isOnlineAvailableLogic("kawahara-dev.github.io", plain.FB.isServerServed()), false);
  // サーバー配信の合図があると、ホスト名に関係なく入口判定が通る
  // （トンネル経由の公開と同じ状態。ハーネスの location は空文字）。
  const served = loadGame({ seedSettings: BASE_SETTINGS, serverServed: true });
  assert.equal(served.FB.isServerServed(), true);
  assert.equal(served.FB.isOnlineAvailableLogic("", served.FB.isServerServed()), true);
  assert.equal(served.FB.isOnlineAvailableLogic("example.trycloudflare.com", served.FB.isServerServed()), true);
});

test("オンライン入口：WebSocket がない環境で部屋作成・参加を押すと接続エラーを出す", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  elements.get("onlineCreateBtn").onclick();
  assert.equal(elements.get("onlineEntryError").textContent, "サーバーに接続できませんでした。");
  // コードが4文字未満なら接続前に弾く。
  elements.get("onlineJoinBtn").onclick();
  assert.equal(elements.get("onlineEntryError").textContent, "部屋コードは4文字です。");
});

test("オンラインロビー：roomCreated でロビーが開き、コード・参加者・設定が描かれる", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    name: "ルナ", icon: "🌸",
    players: [{ id: 0, name: "ルナ", icon: "🌸", connected: true }],
    settings: { fakeCount: "1", bomber: "off", difficulty: "hard", discussTimer: "60" },
  });
  assert.ok(elements.get("onlineEntry").classList.contains("hidden"));
  assert.ok(!elements.get("onlineLobby").classList.contains("hidden"));
  assert.equal(elements.get("onlineRoomCode").textContent, "ABCD");
  assert.ok(elements.get("onlinePlayersList").innerHTML.includes("ルナ"));
  assert.ok(elements.get("onlinePlayersList").innerHTML.includes("ホスト"));
  assert.ok(elements.get("onlineSettingsPanel").innerHTML.includes("インポスター人数"));
  assert.ok(elements.get("onlineSettingsPanel").innerHTML.includes("1人"));
  assert.equal(elements.get("onlineStartBtn").disabled, true, "1人では開始できない");
  assert.equal(elements.get("onlineStartNote").textContent, "開始するにはあと1人必要です（2人以上で開始できます）。");
  // セッショントークンは新しいキーにだけ保存される（既存キーは触らない）。
  assert.equal(localStorage.getItem(FB.ONLINE_SESSION_KEY), JSON.stringify({ code: "ABCD", token: "token-1" }));
  assert.equal(localStorage.getItem("fakeBloomSettings"), JSON.stringify(BASE_SETTINGS));
  // 2人目が roomUpdate で入ると開始できるようになる。
  FB.handleOnlineMessage({
    type: "roomUpdate", code: "ABCD",
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "1", bomber: "off", difficulty: "hard", discussTimer: "60" },
  });
  assert.equal(elements.get("onlineStartBtn").disabled, false);
  assert.ok(elements.get("onlinePlayersList").innerHTML.includes("ミオ"));
  // 違う部屋の roomUpdate は無視する。
  FB.handleOnlineMessage({
    type: "roomUpdate", code: "ZZZZ",
    players: [{ id: 0, name: "ユイ", icon: "🧁", connected: true }],
    settings: { fakeCount: "2", bomber: "on", difficulty: "easy", discussTimer: "0" },
  });
  assert.ok(!elements.get("onlinePlayersList").innerHTML.includes("ユイ"));
});

test("オンラインロビー：ホストが抜けると roomUpdate でホストが移り、新ホストが開始できる", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomJoined", code: "ABCD", token: "token-9", playerId: 1, hostId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  assert.equal(elements.get("onlineStartBtn").disabled, true, "ゲストは開始できない");
  assert.equal(elements.get("onlineStartNote").textContent, "ホストが試合を開始するのを待っています。");
  assert.equal(FB.online.hostId, 0);
  // ホスト（ルナ）が抜けて roomUpdate が届くと、ミオがホストになる。
  FB.handleOnlineMessage({
    type: "roomUpdate", code: "ABCD", hostId: 1,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: false },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  assert.equal(FB.online.hostId, 1);
  assert.equal(elements.get("onlineStartBtn").disabled, false);
  assert.equal(elements.get("onlineStartNote").textContent, "準備ができたら「試合開始」を押してください。");
  const mioRow = elements.get("onlinePlayersList").innerHTML.split("</li>").find((row) => row.includes("ミオ"));
  assert.ok(mioRow.includes("ホスト"));
  assert.ok(mioRow.includes("あなた"));
});

// gameStarted / nightResolved のテスト用 view（サーバーが送る形）。
// me は表示役職だけで、他人の実役職は出ない。phase / day / players は
// 呼び出し側で差し替えられるよう、都度新しいオブジェクトを返す。
function onlineGameViewMessage(meId = 0, roleKey = "apprenticeSeer") {
  const roleNames = { apprenticeSeer: "見習い占い師", villager: "村ガール", fakeGirl: "フェイクガール" };
  const factions = { apprenticeSeer: "イノセント", villager: "イノセント", fakeGirl: "インポスター" };
  const names = ["ルナ", "ミオ", "ユイ", "カノン", "スズ", "リリ", "ノア", "エマ"];
  const icons = ["🌸", "🪄", "🧁", "🎀", "💫", "🫧", "🍬", "🌙"];
  return {
    code: "WXYZ", phase: "night", day: 1,
    me: { id: meId, name: names[meId], icon: icons[meId], roleKey, roleName: roleNames[roleKey], faction: factions[roleKey], allies: [] },
    players: names.map((name, id) => ({
      id, name, icon: icons[id], alive: true, isCpu: id >= 2, publicRoleKey: null,
    })),
  };
}

test("オンラインロビー：存在しないコードのエラーが出て、gameStarted で試合画面へ移る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({ type: "error", error: "room_not_found" });
  assert.equal(elements.get("onlineEntryError").textContent, "部屋が見つかりませんでした。コードを確認してください。");
  FB.handleOnlineMessage({
    type: "roomJoined", code: "WXYZ", token: "token-9", playerId: 1,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  assert.equal(elements.get("onlineEntryError").textContent, "");
  assert.equal(elements.get("onlineStartBtn").disabled, true, "ゲストは開始できない");
  assert.equal(elements.get("onlineStartNote").textContent, "ホストが試合を開始するのを待っています。");
  FB.handleOnlineMessage({ type: "gameStarted", code: "WXYZ", view: onlineGameViewMessage(1) });
  // ロビーから試合画面へ移り、自分の役職カードと8枚のカードが出る。
  assert.ok(elements.get("onlineScreen").classList.contains("hidden"));
  assert.ok(!elements.get("gameScreen").classList.contains("hidden"));
  assert.equal(elements.get("dayText").textContent, "1");
  assert.equal(elements.get("phaseText").textContent, "夜行動");
  assert.equal(elements.get("roleCardName").textContent, "見習い占い師");
  assert.equal(elements.get("factionText").textContent, "イノセント");
  assert.equal(elements.get("cards").children.length, 8);
  assert.equal(elements.get("stage").innerHTML.includes("walker"), true);
  // 占い師は夜行動があるのでボタンが出る。
  assert.ok(!elements.get("actionBtn").classList.contains("hidden"));
  // 試合開始後の roomUpdate でロビーへ戻らない。
  FB.handleOnlineMessage({
    type: "roomUpdate", code: "WXYZ",
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  assert.ok(!elements.get("gameScreen").classList.contains("hidden"));
  // 部屋を出ると入口に戻り、セッションも消える。
  FB.leaveOnlineRoom();
  assert.ok(!elements.get("onlineEntry").classList.contains("hidden"));
  assert.ok(elements.get("onlineLobby").classList.contains("hidden"));
  assert.ok(elements.get("gameScreen").classList.contains("hidden"));
  assert.equal(FB.online.code, null);
  assert.equal(FB.online.token, null);
  assert.equal(FB.online.view, null);
});

test("オンライン試合画面：夜にカードを選んで夜行動ボタンを押すと nightAction が送られる", () => {
  const { FB, elements, alerts } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  // 送信先は差し替えのフェイクソケット（WebSocket のないハーネス用）。
  const sent = [];
  FB.online.socket = { readyState: 1, send(msg) { sent.push(msg); } };
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(0) });
  // 対象を選ばずに押すとアラートが出て送られない。
  elements.get("actionBtn").onclick();
  assert.deepEqual(alerts, ["対象を選んでね！"]);
  assert.equal(sent.length, 0);
  // カード（ユイ=2）を選ぶと selected が付き、ボタンで送られる。
  elements.get("cards").children[2].onclick();
  assert.equal(FB.online.selectedId, 2);
  assert.ok(elements.get("cards").children[2].className.includes("selected"));
  elements.get("actionBtn").onclick();
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0]), { type: "nightAction", targetId: 2 });
  // 受け付けの返信でボタン文言が「（変更）」付きになる（送り直し可）。
  FB.handleOnlineMessage({ type: "nightActionAccepted", targetId: 2 });
  assert.equal(FB.online.nightSentId, 2);
  assert.equal(elements.get("actionBtn").textContent, "🔮 ユイを占う（変更）");
  // 自分（占い）は選べない。
  elements.get("cards").children[0].onclick();
  assert.equal(FB.online.selectedId, 2, "自分は選べないので選択は変わらない");
});

test("オンライン試合画面：夜行動のない役職では夜行動ボタンが出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [{ id: 0, name: "ルナ", icon: "🌸", connected: true }],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(0, "villager") });
  assert.equal(elements.get("roleCardName").textContent, "村ガール");
  assert.ok(elements.get("actionBtn").classList.contains("hidden"));
});

test("オンライン試合画面：nightResolved で朝の報告とログが出て、倒れた者の役職が明かされる", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(0) });
  FB.selectOnlineTarget(2);
  const morning = onlineGameViewMessage(0);
  morning.phase = "morning";
  morning.players[3] = { id: 3, name: "カノン", icon: "🎀", alive: false, isCpu: true, publicRoleKey: "fakeGirl" };
  FB.handleOnlineMessage({
    type: "nightResolved", code: "ABCD", view: morning,
    night: {
      publicLogs: ["インポスター陣営 → カノン → 脱落"],
      privateLog: "ミオはイノセントだった",
      report: { type: "eliminated", victimId: 3 },
      bombReport: { explodedVictims: [], fizzled: false },
    },
  });
  assert.equal(elements.get("phaseText").textContent, "朝の報告");
  assert.ok(elements.get("actionBtn").classList.contains("hidden"), "朝は夜行動ボタンが出ない");
  assert.equal(FB.online.selectedId, null, "夜の選択はリセットされる");
  assert.equal(FB.online.nightSentId, null);
  // 倒れた者のカードは脱落扱いで、表示役職（フェイクガール）だけが明かされる。
  assert.ok(elements.get("cards").children[3].className.includes("dead"));
  assert.ok(elements.get("cards").children[3].getAttribute("aria-label").includes("フェイクガール"));
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines.some(t => t.includes("オンライン対戦が始まったよ")));
  assert.ok(lines.some(t => t.includes("インポスター陣営 → カノン → 脱落")));
  assert.ok(!lines.some(t => t.includes("ミオはイノセントだった")));
  assert.ok(elements.get("selfLog").children.some(c => c.textContent === "ミオはイノセントだった"));
  assert.ok(lines.some(t => t.includes("カノン が夜に倒れた")));
});

test("オンライン試合画面：試合中のエラーは行動ログへ出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [{ id: 0, name: "ルナ", icon: "🌸", connected: true }],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(0) });
  FB.handleOnlineMessage({ type: "error", error: "no_night_action" });
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines.some(t => t.includes("この役職に夜行動はありません")));
  // ロビーのエラー欄には出ない。
  assert.equal(elements.get("onlineLobbyError").textContent, "");
});

// 議論・投票・結果画面の通しテスト用：ロビーから試合画面へ進める。
function beginOnlineGame(FB, meId = 0) {
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(meId) });
}

test("オンライン議論：discussionStarted で議論パネルが出て、CPU の発言とマウス公開がログに出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  FB.handleOnlineMessage({
    type: "discussionStarted", code: "ABCD", view: discussion,
    talks: [
      { type: "talk", speakerId: 2, text: "ユイの動きが気になる" },
      { type: "mouse", speakerId: 3, targetId: 4, publicRoleKey: "villager" },
    ],
  });
  assert.equal(elements.get("phaseText").textContent, "昼の議論");
  assert.ok(!elements.get("onlineDiscussPanel").classList.contains("hidden"));
  assert.ok(elements.get("soloDiscussPanel").classList.contains("hidden"));
  assert.ok(elements.get("onlineTalkPhrases").innerHTML.includes("怪しいと思う"));
  assert.ok(elements.get("onlineTalkPhrases").innerHTML.includes("そう思う"));
  assert.equal(elements.get("onlineDiscussDoneBtn").textContent, "議論を終える");
  const dialogue = elements.get("dialogueLog").children.map((c) => c.textContent);
  assert.ok(dialogue.some(t => t.includes("ユイ：ユイの動きが気になる")));
  assert.ok(dialogue.some(t => t.includes("カノン") && t.includes("スズ")));
  const action = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(action.some(t => t.includes("スズ") && t.includes("村ガール")));
  assert.ok(action.some(t => t.includes("議論が始まったよ")));
});

test("オンライン議論：自由入力は変換確定の Enter では送らず、通常の Enter で送れる", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const sent = [];
  FB.online.socket = { readyState: 1, send(msg) { sent.push(JSON.parse(msg)); } };
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  FB.handleOnlineMessage({ type: "discussionStarted", code: "ABCD", view: discussion, talks: [] });

  const input = elements.get("onlineTalkFree");
  input.value = "様子見したいな";
  let prevented = false;
  const enter = { key: "Enter", preventDefault() { prevented = true; } };
  for (const ime of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    input.dispatch("keydown", { ...enter, ...ime });
    assert.equal(prevented, false, "変換確定を妨げない");
    assert.deepEqual(sent, []);
    assert.equal(input.value, "様子見したいな");
  }
  input.dispatch("keydown", enter);
  assert.equal(prevented, true);
  assert.deepEqual(sent, [{ type: "talk", text: "様子見したいな" }]);
  assert.equal(input.value, "");
});

test("オンライン議論：定型文と自由入力を送れて、議論を終えると投票へ進む", () => {
  const { FB, elements, alerts } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const sent = [];
  FB.online.socket = { readyState: 1, send(msg) { sent.push(msg); } };
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  FB.handleOnlineMessage({ type: "discussionStarted", code: "ABCD", view: discussion, talks: [] });
  // 対象を選ばずに対象あり文言を押すとアラートが出て送られない。
  const suspiciousBtn = { dataset: { phraseId: "suspicious", needsTarget: "true" }, disabled: false };
  elements.get("onlineTalkPhrases").dispatch("click", { target: { closest: () => suspiciousBtn } });
  assert.deepEqual(alerts, ["対象を選んでね！"]);
  assert.equal(sent.length, 0);
  // カード（ユイ=2）を選ぶと文言に名前が入って送れる。
  elements.get("cards").children[2].onclick();
  assert.equal(FB.online.selectedId, 2);
  assert.ok(elements.get("onlineTalkPhrases").innerHTML.includes("ユイ が怪しいと思う"));
  elements.get("onlineTalkPhrases").dispatch("click", { target: { closest: () => suspiciousBtn } });
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0]), { type: "talk", phraseId: "suspicious", targetId: 2 });
  // 対象なし文言は選ばなくても送れる。
  const agreeBtn = { dataset: { phraseId: "agree", needsTarget: "false" }, disabled: false };
  elements.get("onlineTalkPhrases").dispatch("click", { target: { closest: () => agreeBtn } });
  assert.deepEqual(JSON.parse(sent[1]), { type: "talk", phraseId: "agree" });
  // 自由入力は前後の空白を除いて送られ、欄が空になる。
  elements.get("onlineTalkFree").value = " 様子見したいな ";
  elements.get("onlineTalkSendBtn").onclick();
  assert.deepEqual(JSON.parse(sent[2]), { type: "talk", text: "様子見したいな" });
  assert.equal(elements.get("onlineTalkFree").value, "");
  // 他人の発言が届くとセリフに出る。
  FB.handleOnlineMessage({ type: "talk", code: "ABCD", speakerId: 1, speakerName: "ミオ", text: "そう思う" });
  const dialogue = elements.get("dialogueLog").children.map((c) => c.textContent);
  assert.ok(dialogue.some(t => t.includes("ミオ：そう思う")));
  // 議論を終えると待機表示になり、discussionEnded で投票へ進む。
  elements.get("onlineDiscussDoneBtn").onclick();
  assert.deepEqual(JSON.parse(sent[3]), { type: "discussionDone" });
  FB.handleOnlineMessage({ type: "discussionDoneAccepted" });
  assert.equal(FB.online.discussionDoneSent, true);
  assert.equal(elements.get("onlineDiscussDoneBtn").textContent, "議論を終えたよ（待機中）");
  const vote = onlineGameViewMessage(0);
  vote.phase = "vote";
  FB.handleOnlineMessage({ type: "discussionEnded", code: "ABCD", view: vote });
  assert.equal(elements.get("phaseText").textContent, "投票");
  assert.ok(!elements.get("voteBtn").classList.contains("hidden"));
  assert.ok(elements.get("onlineDiscussPanel").classList.contains("hidden"));
  const action = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(action.some(t => t.includes("投票")));
});

test("オンライン投票：投票を送ると変更表示になり、voteResolved で追放と票数がログに出て翌日の夜へ進む", () => {
  const { FB, elements, alerts } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const sent = [];
  FB.online.socket = { readyState: 1, send(msg) { sent.push(msg); } };
  const vote = onlineGameViewMessage(0);
  vote.phase = "vote";
  FB.handleOnlineMessage({ type: "discussionEnded", code: "ABCD", view: vote });
  // 選ばずに押すとアラートが出て送られない。
  elements.get("voteBtn").onclick();
  assert.deepEqual(alerts, ["投票先を選んでね！"]);
  assert.equal(sent.length, 0);
  // カード（カノン=3）を選んで投票する。
  elements.get("cards").children[3].onclick();
  assert.equal(FB.online.selectedId, 3);
  elements.get("voteBtn").onclick();
  assert.deepEqual(JSON.parse(sent[0]), { type: "vote", targetId: 3 });
  FB.handleOnlineMessage({ type: "voteAccepted", targetId: 3 });
  assert.equal(FB.online.voteSentId, 3);
  assert.equal(elements.get("voteBtn").textContent, "🗳️ カノンに投票する（変更）");
  // 自分は選べない。
  elements.get("cards").children[0].onclick();
  assert.equal(FB.online.selectedId, 3, "自分は選べないので選択は変わらない");
  // 集計でカノンが追放され、翌日の夜へ進む。
  const night2 = onlineGameViewMessage(0);
  night2.phase = "night";
  night2.day = 2;
  night2.players[3] = { id: 3, name: "カノン", icon: "🎀", alive: false, isCpu: true, publicRoleKey: "fakeGirl" };
  FB.handleOnlineMessage({
    type: "voteResolved", code: "ABCD", view: night2,
    vote: {
      logs: ["[投票] カノン が追放された（5票）", "[公開] カノン は フェイクガール（インポスター）だよ！"],
      exiledId: 3, exiledName: "カノン", exiledPublicRoleKey: "fakeGirl",
      tally: [{ id: 3, name: "カノン", votes: 5 }, { id: 2, name: "ユイ", votes: 2 }],
    },
  });
  assert.equal(elements.get("phaseText").textContent, "夜行動");
  assert.equal(elements.get("dayText").textContent, "2");
  assert.equal(FB.online.selectedId, null, "投票の選択はリセットされる");
  assert.equal(FB.online.voteSentId, null);
  assert.ok(elements.get("voteBtn").classList.contains("hidden"), "夜は投票ボタンが出ない");
  assert.ok(!elements.get("actionBtn").classList.contains("hidden"), "占い師は翌日の夜行動ボタンが出る");
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines.some(t => t.includes("カノン が追放された")));
  assert.ok(lines.some(t => t.includes("フェイクガール")));
  assert.ok(lines.some(t => t.includes("票数：カノン 5票・ユイ 2票")));
  assert.ok(elements.get("cards").children[3].className.includes("dead"));
});

test("オンライン結果：gameEnded で結果画面が出て、自分の行に（あなた）が付く", () => {
  const { FB, elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const names = ["ルナ", "ミオ", "ユイ", "カノン", "スズ", "リリ", "ノア", "エマ"];
  const icons = ["🌸", "🪄", "🧁", "🎀", "💫", "🫧", "🍬", "🌙"];
  const roleKeys = ["apprenticeSeer", "fakeGirl", "villager", "guardian", "doctor", "police", "lookout", "bomber"];
  const players = names.map((name, id) => ({
    id, name, icon: icons[id], roleKey: roleKeys[id], fakeDisplayRoleKey: null,
    clumsy: false, alive: id !== 3, isCpu: id >= 2, deathCause: id === 3 ? "追放" : null, deathDay: id === 3 ? 1 : null,
  }));
  const summary = FB.buildResultSummaryLogic(players, { winText: "イノセント陣営の勝利！", mode: "pnp", playerId: 0, humanCount: 2 });
  const end = onlineGameViewMessage(0);
  end.phase = "end";
  FB.handleOnlineMessage({
    type: "gameEnded", code: "ABCD", view: end,
    result: {
      winText: "イノセント陣営の勝利！",
      winnerFaction: "イノセント",
      sub: "オンライン対戦（人間2人）で遊びました。",
      highlights: ["📅 2日目で決着"],
      rows: summary.rows,
    },
  });
  assert.ok(!elements.get("resultPanel").classList.contains("hidden"));
  assert.equal(elements.get("resultTitle").textContent, "イノセント陣営の勝利！");
  assert.equal(elements.get("resultSub").textContent, "オンライン対戦（人間2人）で遊びました。");
  assert.ok(elements.get("resultHighlights").innerHTML.includes("2日目で決着"));
  const rowsHtml = elements.get("resultRows").innerHTML;
  assert.ok(rowsHtml.includes("ルナ（あなた）"));
  assert.ok(rowsHtml.includes("フェイクガール"));
  assert.ok(!elements.get("titleBtn").classList.contains("hidden"));
  assert.ok(elements.get("voteBtn").classList.contains("hidden"));
  assert.ok(elements.get("actionBtn").classList.contains("hidden"));
  // オンラインの結果ではソロの戦績は記録されない。
  assert.equal(localStorage.getItem("fakeBloomStats"), null);
  assert.equal(localStorage.getItem("fakeBloomPnpStats"), null);
});

test("オンライン演出：nightResolved で自分の夜行動・襲撃・爆弾のカットインが出て、幽霊歩行者と赤フラッシュが付く", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const sent = [];
  FB.online.socket = { readyState: 1, send(msg) { sent.push(msg); } };
  // 占い師がユイ（2）へ夜行動を送る。
  elements.get("cards").children[2].onclick();
  elements.get("actionBtn").onclick();
  assert.deepEqual(JSON.parse(sent[0]), { type: "nightAction", targetId: 2 });
  FB.handleOnlineMessage({ type: "nightActionAccepted", targetId: 2 });
  assert.equal(FB.online.nightSentId, 2);
  // 夜の解決：カノン（3）が襲撃で倒れ、リリ（5）が爆弾に巻き込まれる。
  const morning = onlineGameViewMessage(0);
  morning.phase = "morning";
  morning.players[3] = { id: 3, name: "カノン", icon: "🎀", alive: false, isCpu: true, publicRoleKey: "fakeGirl" };
  morning.players[5] = { id: 5, name: "リリ", icon: "🫧", alive: false, isCpu: true, publicRoleKey: "bomber" };
  FB.handleOnlineMessage({
    type: "nightResolved", code: "ABCD", view: morning,
    night: {
      publicLogs: ["インポスター陣営 → カノン → 脱落"],
      privateLog: "ユイはイノセントだった",
      report: { type: "eliminated", victimId: 3 },
      bombReport: { explodedVictims: [5], fizzled: false },
      trapReport: null, doctorReport: null,
    },
  });
  // 先頭は自分の夜行動カットイン、残りがキューに並ぶ。
  // （キューは vm 内の配列なので、レルムをまたぐ deepEqual を避けて JSON で比べる。）
  assert.equal(elements.get("cutinTitle").textContent, "🔍 調査");
  assert.equal(JSON.stringify(FB.cutinQueue.map((i) => i.title)), JSON.stringify(["🌙 夜の襲撃", "💣 爆弾が爆発！"]));
  // 個人カットインを送ると襲撃カットインが出て、幽霊歩行者と赤フラッシュが付く。
  const stage = elements.get("stage");
  const before = stage.children.length;
  elements.get("cutin").onclick();
  assert.equal(elements.get("cutinTitle").textContent, "🌙 夜の襲撃");
  assert.equal(stage.children.length, before + 1, "幽霊歩行者が増える");
  assert.match(stage.children[stage.children.length - 1].className, /motion-flinch/);
  assert.equal(stage.classList.contains("flash-red"), true, "赤フラッシュが付く");
  // もう1回送ると爆弾カットインが出る。
  elements.get("cutin").onclick();
  assert.equal(elements.get("cutinTitle").textContent, "💣 爆弾が爆発！");
});

test("オンライン演出：voteResolved で追放のカットインと幽霊歩行者が出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const vote = onlineGameViewMessage(0);
  vote.phase = "vote";
  FB.handleOnlineMessage({ type: "discussionEnded", code: "ABCD", view: vote });
  const night2 = onlineGameViewMessage(0);
  night2.phase = "night";
  night2.day = 2;
  night2.players[3] = { id: 3, name: "カノン", icon: "🎀", alive: false, isCpu: true, publicRoleKey: "fakeGirl" };
  const stage = elements.get("stage");
  const before = stage.children.length;
  FB.handleOnlineMessage({
    type: "voteResolved", code: "ABCD", view: night2,
    vote: {
      logs: ["[投票] カノン が追放された（5票）"],
      exiledId: 3, exiledName: "カノン", exiledPublicRoleKey: "fakeGirl",
      tally: [{ id: 3, name: "カノン", votes: 5 }],
    },
  });
  // 追放カットインが即表示され、追放者の幽霊歩行者が付く。
  assert.equal(elements.get("cutinTitle").textContent, "🗳️ 投票結果");
  assert.equal(elements.get("cutinSub").textContent, "カノン が追放された");
  assert.equal(stage.children.length, before + 1, "幽霊歩行者が増える");
  assert.match(stage.children[stage.children.length - 1].className, /motion-exile/);
});

test("オンライン演出：voteResolved で同数なら追放なしのカットインが出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const vote = onlineGameViewMessage(0);
  vote.phase = "vote";
  FB.handleOnlineMessage({ type: "discussionEnded", code: "ABCD", view: vote });
  const night2 = onlineGameViewMessage(0);
  night2.phase = "night";
  night2.day = 2;
  FB.handleOnlineMessage({
    type: "voteResolved", code: "ABCD", view: night2,
    vote: {
      logs: ["[投票] 同数のため追放なし"],
      exiledId: null, exiledName: null, exiledPublicRoleKey: null,
      tally: [{ id: 3, name: "カノン", votes: 2 }, { id: 2, name: "ユイ", votes: 2 }],
    },
  });
  assert.equal(elements.get("cutinTitle").textContent, "🗳️ 投票結果");
  assert.equal(elements.get("cutinSub").textContent, "同数のため追放なし");
});

test("オンライン演出：gameEnded で自分の陣営の勝利なら勝利カットインと紙吹雪が出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const end = onlineGameViewMessage(0);
  end.phase = "end";
  FB.handleOnlineMessage({
    type: "gameEnded", code: "ABCD", view: end,
    result: {
      winText: "イノセント陣営の勝利！",
      winnerFaction: "イノセント",
      sub: "オンライン対戦（人間2人）で遊びました。",
      highlights: ["📅 2日目で決着"],
      rows: [],
    },
  });
  assert.equal(elements.get("cutinTitle").textContent, "イノセント陣営の勝利！");
  assert.equal(elements.get("confetti").children.length, 26, "紙吹雪が26枚出る");
});

test("オンライン演出：gameEnded で敗北なら勝利カットインも紙吹雪も出ない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const end = onlineGameViewMessage(0);
  end.phase = "end";
  FB.handleOnlineMessage({
    type: "gameEnded", code: "ABCD", view: end,
    result: {
      winText: "インポスター陣営の勝利！",
      winnerFaction: "インポスター",
      sub: "オンライン対戦（人間2人）で遊びました。",
      highlights: ["📅 2日目で決着"],
      rows: [],
    },
  });
  assert.equal(FB.cutinQueueLength, 0);
  // celebrate() が呼ばれていなければ #confetti には触られていない。
  assert.equal(elements.has("confetti"), false);
});

test("オンライン演出：マウス公開で役職公開のカットインが出る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  FB.handleOnlineMessage({
    type: "discussionStarted", code: "ABCD", view: discussion,
    talks: [
      { type: "mouse", speakerId: 3, targetId: 4, publicRoleKey: "villager" },
    ],
  });
  assert.equal(elements.get("cutinTitle").textContent, "🐭 役職公開");
  assert.equal(elements.get("cutinSub").textContent, "スズ は 村ガール");
});

// 再接続テスト用のフェイク WebSocket。open / close をテスト側から
// 発火でき、送ったメッセージを sent にためる。
class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this._listeners = {};
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }
  dispatch(type, event = {}) {
    for (const fn of this._listeners[type] || []) fn(event);
  }
  send(msg) { this.sent.push(msg); }
  openSocket() {
    this.readyState = 1;
    this.dispatch("open", {});
  }
  closeSocket() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatch("close", {});
  }
}
FakeWebSocket.instances = [];

// 再接続テストではフェイク WebSocket を使い、試し直しの待ち時間を 0 にする。
function loadOnlineWithFakeSocket(seedStorage) {
  const loaded = loadGame({ seedSettings: BASE_SETTINGS, seedStorage });
  const { FB, sandbox } = loaded;
  FakeWebSocket.instances = [];
  sandbox.WebSocket = FakeWebSocket;
  sandbox.location = { protocol: "http:", host: "127.0.0.1:8787", hostname: "127.0.0.1" };
  FB.ONLINE_RECONNECT_DELAYS_MS.fill(0);
  return loaded;
}

function beginOnlineWithSocket() {
  const loaded = loadOnlineWithFakeSocket();
  const { FB } = loaded;
  assert.equal(FB.connectOnline(), true);
  const socket = FakeWebSocket.instances[0];
  assert.equal(socket.url, "ws://127.0.0.1:8787/ws");
  socket.openSocket();
  FB.handleOnlineMessage({
    type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  return { ...loaded, socket };
}

test("オンライン保存セッション：有効な保存値を読み込み、部屋コードを大文字にする", () => {
  const { FB, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  localStorage.setItem(FB.ONLINE_SESSION_KEY, JSON.stringify({ code: "abCd", token: "token-1" }));
  assert.deepEqual({ ...FB.loadOnlineSession() }, { code: "ABCD", token: "token-1" });
});

test("オンライン保存セッション：欠落や不正な保存値を読み込むと null を返す", () => {
  const { FB, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.equal(FB.loadOnlineSession(), null);
  for (const value of [
    "{",
    JSON.stringify({ code: "ABCD" }),
    JSON.stringify({ code: "ABCD", token: "" }),
    JSON.stringify({ code: "ABC", token: "token-1" }),
  ]) {
    localStorage.setItem(FB.ONLINE_SESSION_KEY, value);
    assert.equal(FB.loadOnlineSession(), null, value);
  }
});

function beginSavedOnlineReconnect() {
  const loaded = loadOnlineWithFakeSocket({
    fakeBloomOnlineSession: JSON.stringify({ code: "ABCD", token: "token-1" }),
  });
  const { FB, elements } = loaded;
  assert.equal(FB.online.code, null);
  assert.equal(FB.online.reconnecting, false);
  elements.get("onlineBtn").onclick();
  assert.equal(FakeWebSocket.instances.length, 1);
  const socket = FakeWebSocket.instances[0];
  assert.deepEqual(socket.sent, []);
  socket.openSocket();
  assert.deepEqual(socket.sent.map((message) => JSON.parse(message)), [
    { type: "reconnect", code: "ABCD", token: "token-1" },
  ]);
  return { ...loaded, socket };
}

test("オンライン保存セッション：オンラインボタンから保存済みのロビーに戻る", () => {
  const { FB, elements, socket } = beginSavedOnlineReconnect();
  socket.dispatch("message", { data: JSON.stringify({
    type: "reconnected", code: "ABCD", token: "token-1", playerId: 0,
    players: [{ id: 0, name: "ルナ", icon: "🌸", connected: true }],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  }) });
  assert.equal(FB.online.reconnecting, false);
  assert.ok(elements.get("onlineEntry").classList.contains("hidden"));
  assert.ok(!elements.get("onlineLobby").classList.contains("hidden"));
  assert.equal(elements.get("onlineRoomCode").textContent, "ABCD");
});

test("オンライン保存セッション：bad_token で保存値を消して入口に戻る", () => {
  const { FB, elements, localStorage, socket } = beginSavedOnlineReconnect();
  socket.dispatch("message", { data: JSON.stringify({ type: "error", error: "bad_token" }) });
  assert.equal(FB.online.reconnecting, false);
  assert.equal(FB.online.code, null);
  assert.equal(localStorage.getItem(FB.ONLINE_SESSION_KEY), null);
  assert.ok(!elements.get("onlineEntry").classList.contains("hidden"));
  assert.ok(elements.get("onlineLobby").classList.contains("hidden"));
  assert.equal(elements.get("onlineEntryError").textContent, "セッションが無効です。コードで参加し直してください。");
});

test("オンライン再接続：ロビーで切断すると再接続中表示が出て、reconnected でロビーに戻る", () => {
  const { FB, elements } = beginOnlineWithSocket();
  // 切断すると再接続中表示が出て、すぐ reconnect を試みる。
  FakeWebSocket.instances[0].closeSocket();
  assert.equal(FB.online.reconnecting, true);
  assert.equal(elements.get("onlineLobbyError").textContent, "サーバーとの接続が切れました。再接続中…");
  assert.equal(FakeWebSocket.instances.length, 2, "新しいソケットで試し直す");
  // 新しいソケットが開くと、保存したトークンで reconnect が送られる。
  FakeWebSocket.instances[1].openSocket();
  assert.deepEqual(JSON.parse(FakeWebSocket.instances[1].sent[0]), { type: "reconnect", code: "ABCD", token: "token-1" });
  // サーバーから reconnected が届くと、表示が消えてロビーに戻る。
  FB.handleOnlineMessage({
    type: "reconnected", code: "ABCD", token: "token-1", playerId: 0,
    players: [
      { id: 0, name: "ルナ", icon: "🌸", connected: true },
      { id: 1, name: "ミオ", icon: "🪄", connected: true },
    ],
    settings: { fakeCount: "random", bomber: "random", difficulty: "normal", discussTimer: "0" },
  });
  assert.equal(FB.online.reconnecting, false);
  assert.equal(elements.get("onlineLobbyError").textContent, "");
  assert.ok(elements.get("onlinePlayersList").innerHTML.includes("ルナ"));
  assert.ok(elements.get("onlinePlayersList").innerHTML.includes("ミオ"));
  assert.equal(elements.get("onlineStartBtn").disabled, false);
});

test("オンライン再接続：試合中に切断するとステータス表示が出て、reconnected で現在の view を描き直す", () => {
  const { FB, elements } = beginOnlineWithSocket();
  FB.handleOnlineMessage({ type: "gameStarted", code: "ABCD", view: onlineGameViewMessage(0) });
  // 占い師がユイ（2）へ夜行動を送る。
  elements.get("cards").children[2].onclick();
  elements.get("actionBtn").onclick();
  FB.handleOnlineMessage({ type: "nightActionAccepted", targetId: 2 });
  assert.equal(FB.online.nightSentId, 2);
  // 試合中の切断：ステータス表示と行動ログに再接続中が出る。
  FakeWebSocket.instances[0].closeSocket();
  assert.equal(FB.online.reconnecting, true);
  assert.ok(!elements.get("onlineStatus").classList.contains("hidden"));
  assert.equal(elements.get("onlineStatus").textContent, "サーバーとの接続が切れました。再接続中…");
  const lines = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines.some(t => t.includes("再接続中")));
  // 新しいソケットで reconnect を送る。
  FakeWebSocket.instances[1].openSocket();
  assert.deepEqual(JSON.parse(FakeWebSocket.instances[1].sent[0]), { type: "reconnect", code: "ABCD", token: "token-1" });
  // 同じ夜の view で復帰：送り済みの夜入力は残る（サーバー側に残っているため）。
  FB.handleOnlineMessage({ type: "reconnected", code: "ABCD", token: "token-1", playerId: 0, view: onlineGameViewMessage(0) });
  assert.equal(FB.online.reconnecting, false);
  assert.ok(elements.get("onlineStatus").classList.contains("hidden"));
  assert.equal(FB.online.nightSentId, 2);
  assert.equal(elements.get("actionBtn").textContent, "🔮 占う相手を選んでね");
  assert.equal(elements.get("actionBtn").disabled, true);
  const lines2 = elements.get("actionLog").children.map((c) => c.textContent);
  assert.ok(lines2.some(t => t.includes("サーバーに再接続したよ")));
  // もう一度切れて、朝の view で復帰：夜入力はもう要らないので消える。
  FakeWebSocket.instances[1].closeSocket();
  assert.equal(FB.online.reconnecting, true);
  FakeWebSocket.instances[2].openSocket();
  const morning = onlineGameViewMessage(0);
  morning.phase = "morning";
  FB.handleOnlineMessage({ type: "reconnected", code: "ABCD", token: "token-1", playerId: 0, view: morning });
  assert.equal(FB.online.reconnecting, false);
  assert.equal(FB.online.nightSentId, null);
  assert.equal(elements.get("phaseText").textContent, "朝の報告");
  assert.ok(elements.get("actionBtn").classList.contains("hidden"), "朝は夜行動ボタンが出ない");
});

test("オンライン再接続：自動再試行の待ち時間は合計60秒", () => {
  const { FB } = loadGame({ seedSettings: BASE_SETTINGS });
  assert.deepEqual([...FB.ONLINE_RECONNECT_DELAYS_MS], [1000, 2000, 4000, 8000, 15000, 30000]);
});

async function exhaustOnlineReconnect() {
  const loaded = beginOnlineWithSocket();
  const { FB, socket } = loaded;
  socket.closeSocket();
  // 初回と、待ち時間ごとの再試行をすべて失敗させる。
  for (let n = 0; n <= FB.ONLINE_RECONNECT_DELAYS_MS.length; n++) {
    assert.equal(FB.online.reconnecting, true);
    FakeWebSocket.instances[n + 1].closeSocket();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return loaded;
}

test("オンライン再接続：試行を使い切っても席を残し、ボタンで復帰できる", async () => {
  const { FB, elements, localStorage } = await exhaustOnlineReconnect();
  const button = elements.get("onlineReconnectBtn");
  const session = { code: "ABCD", token: "token-1" };
  FakeWebSocket.instances.at(-1).dispatch("close");
  assert.equal(FB.online.reconnecting, false);
  assert.equal(FB.online.code, session.code);
  assert.equal(FB.online.token, session.token);
  assert.deepEqual(JSON.parse(localStorage.getItem(FB.ONLINE_SESSION_KEY)), session);
  assert.ok(!elements.get("onlineEntry").classList.contains("hidden"));
  assert.ok(elements.get("onlineLobby").classList.contains("hidden"));
  assert.match(elements.get("onlineEntryError").textContent, /席は残っています。.*再接続を試す/);
  assert.ok(!button.classList.contains("hidden"));
  localStorage.removeItem(FB.ONLINE_SESSION_KEY);
  button.onclick();
  const retry = FakeWebSocket.instances.at(-1);
  retry.openSocket();
  assert.deepEqual(retry.sent.map(m => JSON.parse(m)), [{ type: "reconnect", ...session }]);
  FB.handleOnlineMessage({ type: "reconnected", ...session, playerId: 0, view: onlineGameViewMessage(0) });
  assert.ok(button.classList.contains("hidden"));
  assert.ok(!elements.get("gameScreen").classList.contains("hidden"));
});

test("オンライン再接続：試行終了後にタイトルを経由しても元の席へ再接続する", async () => {
  const { FB, elements } = await exhaustOnlineReconnect();
  elements.get("onlineBackBtn").onclick();
  assert.equal(FB.loadOnlineSession().token, "token-1");
  elements.get("onlineBtn").onclick();
  const retry = FakeWebSocket.instances.at(-1);
  retry.openSocket();
  assert.deepEqual(JSON.parse(retry.sent[0]), { type: "reconnect", code: "ABCD", token: "token-1" });
  FB.handleOnlineMessage({ type: "error", error: "room_not_found" });
  assert.equal(FB.loadOnlineSession(), null);
  assert.equal(FB.online.token, null);
  assert.ok(elements.get("onlineReconnectBtn").classList.contains("hidden"));
});

test("オンライン再接続：reconnected の代わりに bad_token が届くと試し直しをやめて入口に戻る", () => {
  const { FB, elements, localStorage } = beginOnlineWithSocket();
  FakeWebSocket.instances[0].closeSocket();
  assert.equal(FB.online.reconnecting, true);
  FakeWebSocket.instances[1].openSocket();
  assert.deepEqual(JSON.parse(FakeWebSocket.instances[1].sent[0]), { type: "reconnect", code: "ABCD", token: "token-1" });
  FB.handleOnlineMessage({ type: "error", error: "bad_token" });
  assert.equal(FB.online.reconnecting, false);
  assert.equal(FB.online.code, null);
  assert.equal(localStorage.getItem(FB.ONLINE_SESSION_KEY), null);
  assert.ok(!elements.get("onlineEntry").classList.contains("hidden"));
  assert.equal(elements.get("onlineEntryError").textContent, "セッションが無効です。コードで参加し直してください。");
});

test("オンライン再接続：部屋に入る前の切断では再接続を試みない", () => {
  const { FB, elements, sandbox } = loadGame({ seedSettings: BASE_SETTINGS });
  FakeWebSocket.instances = [];
  sandbox.WebSocket = FakeWebSocket;
  sandbox.location = { protocol: "http:", host: "127.0.0.1:8787", hostname: "127.0.0.1" };
  assert.equal(FB.connectOnline(), true);
  FakeWebSocket.instances[0].openSocket();
  // 部屋に入る前（code なし）に切れても、再接続は試みない。
  FakeWebSocket.instances[0].closeSocket();
  assert.equal(FB.online.reconnecting, false);
  assert.equal(FakeWebSocket.instances.length, 1, "新しいソケットは作られない");
  // エラー表示が一度も走っていない（要素自体が作られていない）か、空のまま。
  const entryError = elements.get("onlineEntryError");
  assert.equal(entryError ? entryError.textContent : "", "");
});


test("オンライン議論：ソロのフェーズによらずCPU・自分の吹き出しとログが見え、保存設定は維持される", () => {
  const { FB, elements, localStorage } = loadGame({
    seedSettings: BASE_SETTINGS,
    seedStorage: { fakeBloomLogFold: JSON.stringify({ dialogue: true, action: true }) },
  });
  beginOnlineGame(FB);
  FB.state.phase = "night";
  const saved = localStorage.getItem("fakeBloomLogFold");
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  const bubble = (id) => elements.get("cards").children.find(c =>
    c.getAttribute("data-player") === String(id)).children.find(c => c.className === "speech-bubble");
  FB.handleOnlineMessage({ type: "discussionStarted", view: discussion,
    talks: [{ type: "talk", speakerId: 2, text: "CPUの発言" }] });
  assert.equal(bubble(2)?.textContent, "CPUの発言");
  assert.equal(elements.get("dialogueLog").classList.contains("hidden"), false);
  assert.equal(elements.get("dialogueLogToggle").getAttribute("aria-expanded"), "true");
  assert.equal(elements.get("actionLog").classList.contains("hidden"), true);
  FB.handleOnlineMessage({ type: "talk", speakerId: 0, speakerName: "ルナ", text: "自分の発言" });
  FB.expireSpeechBubble();
  assert.equal(bubble(0)?.textContent, "自分の発言");
  assert.ok(elements.get("dialogueLog").children.some(c => c.textContent.includes("自分の発言")));
  // 再描画でも現在の吹き出しを維持する。
  elements.get("cards").children[1].onclick();
  assert.equal(bubble(0)?.textContent, "自分の発言");
  const vote = { ...discussion, phase: "vote" };
  FB.handleOnlineMessage({ type: "discussionEnded", view: vote });
  FB.expireSpeechBubble();
  FB.state.phase = "discussion";
  FB.enqueueSpeechBubble(0, "投票中は表示しない");
  assert.equal(bubble(0), undefined);
  assert.equal(FB.speechQueue.length, 0);
  assert.equal(elements.get("dialogueLog").classList.contains("hidden"), true);
  assert.equal(elements.get("dialogueLogToggle").getAttribute("aria-expanded"), "false");
  assert.equal(localStorage.getItem("fakeBloomLogFold"), saved);
});

test("オンライン議論：discussionEnded で表示中の吹き出しとキューが即消える", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB, 0);
  const discussion = onlineGameViewMessage(0);
  discussion.phase = "discussion";
  const bubble = (id) => elements.get("cards").children.find(c =>
    c.getAttribute("data-player") === String(id)).children.find(c => c.className === "speech-bubble");
  FB.handleOnlineMessage({ type: "discussionStarted", code: "ABCD", view: discussion,
    talks: [{ type: "talk", speakerId: 2, text: "CPUの発言" }] });
  assert.equal(bubble(2)?.textContent, "CPUの発言", "議論中は吹き出しが出る");
  const vote = { ...discussion, phase: "vote" };
  FB.handleOnlineMessage({ type: "discussionEnded", code: "ABCD", view: vote });
  // タイマーの期限切れを待たず、投票へ移った時点で消えていること。
  assert.equal(bubble(2), undefined, "投票へ移ると吹き出しが即消える");
  assert.equal(allBubbles(elements).length, 0);
  assert.equal(FB.speechQueue.length, 0, "投票へ移るとキューも即空になる");
});

test("ソロ議論：発言対象の役職を公開できるのは未使用の生存マウスだけ", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const [target, dead] = resetToVillagers(FB);
  const me = humanOf(FB);
  FB.state.phase = "discussion";
  dead.alive = false;
  FB.selectTarget(target.id);
  assert.equal(FB.state.selectedId, target.id);
  elements.get("mouseBtn").onclick();
  assert.equal(FB.state.revealedRoles[target.id], undefined);
  FB.state.selectedId = null;
  me.roleKey = "mouse";
  me.alive = false;
  FB.selectTarget(target.id);
  assert.equal(FB.state.selectedId, null);
  me.alive = true;
  FB.selectTarget(me.id);
  FB.selectTarget(dead.id);
  assert.equal(FB.state.selectedId, null);
  FB.selectTarget(target.id);
  assert.equal(FB.state.selectedId, target.id);
  elements.get("mouseBtn").onclick();
  assert.equal(me.mouseUsed, true);
  assert.equal(FB.state.revealedRoles[target.id], "villager");
  assert.equal(FB.state.selectedId, null);
  assert.ok(elements.get("mouseBtn").classList.contains("hidden"));
  FB.selectTarget(target.id);
  assert.equal(FB.state.selectedId, target.id);
  elements.get("mouseBtn").onclick();
  assert.equal(FB.state.selectedId, target.id);
});

test("ソロ夜：能力なし・脱落時は選択せず朝へ進み、生存能力者は対象必須", () => {
  for (const [roleKey, alive] of [["baka", true], ["guardian", false], ["guardian", true]]) {
    const { FB, alerts } = loadGame({ seedSettings: BASE_SETTINGS });
    FB.setupGame();
    const [fake] = resetToVillagers(FB);
    fake.roleKey = "fakeGirl";
    Object.assign(humanOf(FB), { roleKey, alive, fakeDisplayRoleKey: "villager" });
    if (alive && roleKey === "guardian") {
      FB.runNight();
      assert.equal(FB.state.phase, "night");
      assert.equal(alerts.at(-1), "対象を選んでね！");
      continue;
    }
    FB.selectTarget(fake.id);
    assert.equal(FB.state.selectedId, null);
    FB.runNight();
    assert.equal(FB.state.phase, "morning");
    assert.equal(alerts.length, 0);
  }
});

test("ソロ投票：脱落政治家はCPU票のみ、生存政治家は選択必須で2票加算", () => {
  for (const alive of [false, true]) {
    const { FB, sandbox, alerts } = loadGame({ seedSettings: BASE_SETTINGS });
    FB.setupGame();
    const cpus = resetToVillagers(FB);
    Object.assign(humanOf(FB), { roleKey: "politician", alive });
    FB.state.phase = "vote";
    let total;
    const tally = sandbox.tallyVotes;
    sandbox.tallyVotes = votes => {
      total = [...votes.values()].reduce((a, b) => a + b, 0);
      tally(votes);
    };
    if (alive) {
      FB.doVote();
      assert.equal(alerts.at(-1), "投票先を選んでね！");
    }
    FB.selectTarget(cpus[0].id);
    assert.equal(FB.state.selectedId, alive ? cpus[0].id : null);
    FB.doVote();
    assert.equal(total, cpus.length + (alive ? 2 : 0));
    assert.equal(humanOf(FB).voted, alive);
  }
});

test("PnP議論：匿名カバーからマウス入力・取りやめ・連続公開ができる", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  FB.setupGame();
  resetToVillagers(FB);
  const s = FB.state;
  const [first, second] = s.humanPlayerIds.map(id => s.players[id]);
  first.roleKey = "mouse";
  Object.assign(second, { roleKey: "baka", fakeDisplayRoleKey: "mouse" });
  const targets = s.players.filter(p => !s.humanPlayerIds.includes(p.id));
  s.phase = "discussion";
  FB.draw();
  const hidden = id => elements.get(id).classList.contains("hidden");
  const click = id => elements.get(id).onclick();
  for (const [turn, actor] of [first, first, second].entries()) {
    const target = targets[actor === first ? 0 : 1];
    assert.equal(hidden("mouseBtn"), false);
    click("mouseBtn");
    assert.equal(hidden("pnpScreen"), false);
    const cover = elements.get("pnpCoverText").innerHTML;
    assert.match(cover, /マウス能力/);
    assert.doesNotMatch(cover, /P\d/);
    assert.ok(!cover.includes(actor.name));
    FB.selectTarget(target.id);
    assert.equal(s.selectedId, null);
    click("pnpRevealBtn");
    assert.equal(hidden("pnpScreen"), true);
    assert.equal(hidden("nextBtn"), true);
    assert.equal(hidden("pnpTurnBanner"), false);
    assert.match(elements.get("pnpTurnBanner").textContent, /取りやめ/);
    FB.selectTarget(target.id);
    assert.equal(s.selectedId, target.id);
    if (turn === 0) {
      FB.selectTarget(actor.id);
      assert.equal(actor.mouseUsed, false);
    } else {
      click("mouseBtn");
      assert.equal(actor.mouseUsed, true);
      const shown = s.revealedRoles[target.id];
      if (actor === first) assert.equal(shown, "villager");
      else {
        assert.ok(Object.hasOwn(FB.ROLES, shown));
        assert.notEqual(shown, "baka");
      }
    }
    assert.equal(s.selectedId, null);
    assert.equal(hidden("nextBtn"), false);
    assert.equal(hidden("pnpTurnBanner"), true);
  }
  assert.equal(hidden("mouseBtn"), true);
});

test("ソロ議論で村ガールが説得でき、同じ組の再使用と4回目の発言はできない", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  const [target, listener, dead] = resetToVillagers(FB);
  const me = humanOf(FB);
  dead.alive = false;
  s.phase = "morning";
  enterDiscussion(FB, elements);
  const panel = elements.get("soloDiscussPanel");
  const phrases = elements.get("soloTalkPhrases");
  const log = elements.get("dialogueLog").children;
  const say = phraseId => phrases.dispatch("click", {
    target: { closest: () => ({ dataset: { phraseId } }) },
  });
  assert.ok(!panel.classList.contains("hidden"));
  FB.selectTarget(target.id);
  FB.selectTarget(me.id);
  FB.selectTarget(dead.id);
  assert.equal(s.selectedId, target.id);
  const before = listener.privateSuspicion?.[target.id] ?? 0;
  say("suspicious");
  assert.equal(listener.privateSuspicion[target.id], before + 1);
  assert.equal(log.at(-1).textContent, me.name + "：" + target.name + " が怪しいと思う");
  assert.match(phrases.innerHTML, /data-phrase-id="suspicious"[^>]* disabled/);
  const count = log.length;
  say("suspicious");
  assert.equal(log.length, count);
  assert.equal(s.soloTalksLeft, 2);
  say("agree");
  say("ask");
  assert.equal(s.soloTalksLeft, 0);
  assert.equal(phrases.innerHTML.match(/ disabled/g).length, 19);
  say("wait");
  assert.equal(log.length, count + 2);
  s.phase = "morning";
  enterDiscussion(FB, elements);
  assert.equal(s.soloTalksLeft, 3);
  assert.equal(s.soloTalkUsedKeys.length, 0);
  me.alive = false;
  FB.draw();
  assert.ok(panel.classList.contains("hidden"));
  FB.selectTarget(listener.id);
  assert.notEqual(s.selectedId, listener.id);
});

test("PnP 議論ではソロ発言パネルを表示しない", () => {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: "2" } });
  FB.setupGame();
  FB.state.phase = "morning";
  enterDiscussion(FB, elements);
  assert.ok(elements.get("soloDiscussPanel").classList.contains("hidden"));
});

test("ソロ夜は対象選択で占いボタンが有効になり、結果は自分だけに残る", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const [target] = resetToVillagers(FB);
  const me = humanOf(FB);
  me.roleKey = "apprenticeSeer";
  target.roleKey = "fakeGirl";
  FB.draw();
  const btn = elements.get("actionBtn");
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, "🔮 占う相手を選んでね");
  elements.get("cards").children[target.id].onclick();
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, "🔮 " + target.name + "を占う");
  craftNight(FB, { [me.id]: target.id });
  FB.resolveNightActions(me, target, FB.state.players);
  const result = c => c.textContent.includes(target.name) && c.textContent.includes("インポスター");
  assert.ok(elements.get("selfLog").children.some(result));
  assert.ok(!elements.get("actionLog").children.some(result));
  FB.setupGame();
  assert.equal(elements.get("selfLog").children.length, 0);
});

test("ログタブは1つだけ表示し、同じタブを再度押すと全て閉じる", () => {
  const { elements, localStorage } = loadGame({ seedSettings: BASE_SETTINGS });
  function check(active) {
    for (const key of ["dialogue", "action", "self"]) {
      const tab = elements.get(key + "LogTab");
      assert.equal(tab.classList.contains("active"), active === key);
      assert.equal(tab.getAttribute("aria-pressed"), String(active === key));
      assert.equal(elements.get(key + "LogSection").classList.contains("tab-hidden"), key !== active);
      if (active === key) assert.equal(elements.get(key + "Log").classList.contains("hidden"), false);
    }
  }
  check(null);
  elements.get("dialogueLogTab").onclick();
  check("dialogue");
  elements.get("selfLogTab").onclick();
  check("self");
  assert.equal(JSON.parse(localStorage.getItem("fakeBloomLogFold")).self, false);
  elements.get("selfLogTab").onclick();
  check(null);
  assert.equal(JSON.parse(localStorage.getItem("fakeBloomLogFold")).self, true);
});

test("オンライン議論への移行時にだけ議論タブを開く", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  beginOnlineGame(FB);
  const view = { ...onlineGameViewMessage(), phase: "discussion" };
  FB.handleOnlineMessage({ type: "discussionStarted", view, talks: [] });
  assert.equal(elements.get("dialogueLogTab").getAttribute("aria-pressed"), "true");
  elements.get("actionLogTab").onclick();
  elements.get("cards").children[1].onclick();
  assert.equal(elements.get("actionLogTab").getAttribute("aria-pressed"), "true");
  assert.ok(elements.get("dialogueLogSection").classList.contains("tab-hidden"));
});

test("ソロの同数投票は結果に続いて票数を表示し、夜履歴は結果画面だけに出す", () => {
  const { FB, elements } = loadGame({ seedSettings: BASE_SETTINGS });
  FB.setupGame();
  const s = FB.state;
  s.phase = "vote";
  s.nightHistory.push({ day: 1, actions: [{ actorName: "ミオ", roleKey: "guardian", actionType: "protect", targetName: "ルナ" }] });
  FB.tallyVotes(new Map([[1, 2], [0, 2]]));
  const lines = elements.get("actionLog").children.map(c => c.textContent);
  const tie = lines.findIndex(t => t.includes("追放なし"));
  assert.ok(tie >= 0);
  assert.ok(lines[tie + 1].includes(`票数：${s.players[0].name} 2票・${s.players[1].name} 2票`));
  assert.doesNotMatch(lines.join(""), /ルナを守った/);
  FB.showResults("🎉 イノセント陣営の勝利！");
  assert.match(elements.get("resultNightHistory").innerHTML, /ミオ（守り手）→ ルナを守った/);
});

test("タイトルで配役プリセットを選ぶと保存され、カスタム時は選択が外れる", () => {
  const { FB, elements, localStorage } = loadGame();
  const buttons = elements.get("rolePresets").children;
  assert.deepEqual(buttons.map(b => b.dataset.preset), ["beginner", "standard", "chaos", "random"]);
  assert.equal(buttons[3].getAttribute("aria-pressed"), "true");
  const before = { ...FB.gameSettings };
  buttons[0].dispatch("click");
  const expected = { ...before, fakeCount: "1", bomber: "off" };
  assert.deepEqual({ ...FB.gameSettings }, expected);
  assert.deepEqual(JSON.parse(localStorage.getItem("fakeBloomSettings")), expected);
  assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
  assert.ok(buttons[0].classList.contains("active"));
  assert.equal(buttons[3].getAttribute("aria-pressed"), "false");
  assert.match(elements.get("rolePresetNote").textContent, /イノセント有利/);
  FB.gameSettings.bomber = "on";
  FB.paintSettings();
  assert.ok(buttons.every(b => !b.classList.contains("active")));
  assert.equal(elements.get("rolePresetNote").textContent, "カスタム設定");
});

test("オンラインの配役プリセットは2項目だけを一度に送信する", () => {
  const { FB, elements } = loadGame({ serverServed: true });
  const sent = [];
  Object.assign(FB.online, { playerId: 0, hostId: 0, socket: { readyState: 1, send: data => sent.push(JSON.parse(data)) } });
  FB.renderOnlineLobby();
  const panel = elements.get("onlineSettingsPanel");
  assert.equal(panel.innerHTML.match(/data-preset=/g).length, 4);
  assert.match(panel.innerHTML, /data-preset="chaos"/);
  const target = { dataset: { preset: "chaos" }, closest() { return this; } };
  panel.dispatch("click", { target });
  target.disabled = true;
  panel.dispatch("click", { target });
  assert.deepEqual(sent, [{ type: "setSettings", settings: { fakeCount: "2", bomber: "on" } }]);
});

test("CSS: url(\" の引用符が閉じていて、後続のスマホ用ルールが無効にならない", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../index.html"), "utf8");
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const broken = css.split("\n").filter((line) => (line.replace(/\\"/g, "").match(/"/g) || []).length % 2 === 1);
  assert.deepEqual(broken.map((line) => line.trim().slice(0, 60)), []);
});

// ---- 実機確認表の自動化（受け渡し中の目隠し・スマホ用CSS・入力欄の文字サイズ） ----

// 受け渡し画面が出ている間は、試合画面が必ず隠れている。
function assertCovered(FB, elements, step, label) {
  assert.equal(FB.state.pnpStep, step, `${label}: 場面が ${step} になっている`);
  assert.equal(elements.get("pnpScreen").classList.contains("hidden"), false, `${label}: 受け渡し画面が出ている`);
  assert.equal(elements.get("gameScreen").classList.contains("hidden"), true, `${label}: 試合画面が隠れている`);
  if (!step.endsWith("Cover")) return;
  assert.equal(elements.get("pnpCover").classList.contains("hidden"), false, `${label}: カバーが出ている`);
  assert.equal(elements.get("pnpRole").classList.contains("hidden"), true, `${label}: 前の人の役職・結果が隠れている`);
}

// 端末を受け取った人の番では、試合画面だけが出ている（隠しっぱなしの検出用）。
function assertPlaying(FB, elements, step, label) {
  assert.equal(FB.state.pnpStep, step, `${label}: 場面が ${step} になっている`);
  assert.equal(elements.get("pnpScreen").classList.contains("hidden"), true, `${label}: 受け渡し画面が閉じている`);
  assert.equal(elements.get("gameScreen").classList.contains("hidden"), false, `${label}: 試合画面が出ている`);
}

// 人間の役職を固定したパス＆プレイを始める。CPU は1人だけインポスターで、残りは村ガール。
// ハーネスの要素は hidden なしで始まるので、試合画面は「出たまま」の状態から隠されるかを見られる。
function startCoveredGame(roleKeys) {
  const { FB, elements } = loadGame({ seedSettings: { ...BASE_SETTINGS, mode: "pnp", humanCount: String(roleKeys.length) } });
  const click = (id) => elements.get(id).onclick();
  FB.setupGame();
  const s = FB.state;
  const humans = s.humanPlayerIds.map((id) => s.players[id]);
  const cpus = s.players.filter((p) => !s.humanPlayerIds.includes(p.id));
  resetToVillagers(FB);
  humans.forEach((p, i) => { p.roleKey = roleKeys[i]; });
  cpus[0].roleKey = "fakeGirl";
  const covered = (step, label) => assertCovered(FB, elements, step, label);
  const playing = (step, label) => assertPlaying(FB, elements, step, label);
  const passRoles = () => humans.forEach(() => { click("pnpRevealBtn"); click("pnpConfirmBtn"); });
  return { FB, elements, click, s, humans, cpus, covered, playing, passRoles };
}

test("受け渡しの目隠し: 役職確認の間は試合画面が隠れている", () => {
  const { click, humans, covered } = startCoveredGame(["villager", "villager", "villager"]);
  humans.forEach((_, i) => {
    covered("handoff", `P${i + 1} のカバー`);
    click("pnpRevealBtn");
    covered("handoff", `P${i + 1} の役職`);
    click("pnpConfirmBtn");
  });
  covered("nightCover", "役職確認のあとの夜のカバー");
});

test("受け渡しの目隠し: 夜は次の人へ渡すたびに試合画面が隠れる", () => {
  const { click, s, humans, cpus, covered, playing, passRoles } = startCoveredGame(["apprenticeSeer", "villager", "apprenticeSeer"]);
  passRoles();
  s.pnpNightResults[humans[2].id] = ["前夜の結果"];
  covered("nightCover", "P1 の夜のカバー");
  click("pnpRevealBtn");
  playing("nightAction", "P1 の夜行動");
  s.selectedId = cpus[1].id;
  click("actionBtn");
  covered("nightCover", "P1 の行動のあとの P2 のカバー");
  click("pnpRevealBtn");
  covered("nightNoAction", "P2 の能力なし画面");
  click("pnpConfirmBtn");
  covered("nightCover", "P3 の夜のカバー");
  click("pnpRevealBtn");
  covered("nightResult", "P3 の前夜の結果");
  click("pnpConfirmBtn");
  playing("nightAction", "P3 の夜行動");
});

test("受け渡しの目隠し: インポスター2人の合意画面でも試合画面が隠れている", () => {
  const { click, s, cpus, covered, playing, passRoles } = startCoveredGame(["fakeGirl", "mimic", "villager"]);
  cpus[0].roleKey = "villager";
  passRoles();
  click("pnpRevealBtn");
  playing("nightAction", "P1（代表者）の夜行動");
  s.selectedId = cpus[1].id;
  click("actionBtn");
  covered("nightCover", "P2 の夜のカバー");
  click("pnpRevealBtn");
  covered("nightFakeAgree", "P2 の合意画面");
  click("pnpConfirmBtn");
  playing("nightFakeAbility", "P2 の能力入力");
  s.selectedId = cpus[1].id;
  click("actionBtn");
  covered("nightCover", "P2 の能力入力のあとの P3 のカバー");
});

test("受け渡しの目隠し: 朝の結果確認の間は試合画面が隠れている", () => {
  const { click, s, humans, covered, elements } = startCoveredGame(["villager", "villager", "villager"]);
  s.phase = "morning";
  elements.get("pnpScreen").classList.add("hidden");
  elements.get("gameScreen").classList.remove("hidden");
  click("nextBtn");
  humans.forEach((_, i) => {
    covered("morningCover", `P${i + 1} の朝のカバー`);
    click("pnpRevealBtn");
    covered("morningResult", `P${i + 1} の朝の結果`);
    click("pnpConfirmBtn");
  });
  assert.equal(s.phase, "discussion");
  assert.equal(elements.get("gameScreen").classList.contains("hidden"), false, "全員の確認後は試合画面に戻る");
});

test("受け渡しの目隠し: 投票と、投票後の2日目の夜も試合画面が隠れる", () => {
  const { click, s, humans, cpus, covered, playing, elements } = startCoveredGame(["villager", "villager", "villager"]);
  s.phase = "discussion";
  s.pnpStep = null;
  elements.get("pnpScreen").classList.add("hidden");
  elements.get("gameScreen").classList.remove("hidden");
  cpus[1].suspicion = 10; // CPU の票もそろえ、村ガールの CPU を追放して試合を続ける
  click("nextBtn");
  assert.equal(s.phase, "vote");
  humans.forEach((_, i) => {
    covered("voteCover", `P${i + 1} の投票のカバー`);
    click("pnpRevealBtn");
    playing("voteAction", `P${i + 1} の投票`);
    s.selectedId = cpus[1].id;
    click("voteBtn");
  });
  assert.equal(cpus[1].alive, false);
  assert.equal(s.day, 2);
  covered("nightCover", "投票のあとの2日目の夜のカバー");
});

test("受け渡しの目隠し: マウスの能力を使う人へ渡す間は試合画面が隠れている", () => {
  const { click, s, humans, covered, playing, elements } = startCoveredGame(["mouse", "villager", "villager"]);
  s.phase = "discussion";
  s.pnpStep = null;
  elements.get("pnpScreen").classList.add("hidden");
  elements.get("gameScreen").classList.remove("hidden");
  click("mouseBtn");
  assert.equal(s.pnpMouseId, humans[0].id);
  covered("mouseCover", "マウスのカバー");
  click("pnpRevealBtn");
  playing("mouseAction", "マウスの対象選び");
});

// index.html の <style> を「@media の条件・セレクタ・宣言」の一覧にする（外部部品なし）。
function readStyleRules(html) {
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const walk = (text, media) => {
    let start = 0, depth = 0, open = 0, quote = "";
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{") { if (depth++ === 0) open = i; }
      else if (c === "}" && --depth === 0) {
        const head = text.slice(start, open).trim().replace(/\s+/g, " ");
        const body = text.slice(open + 1, i);
        start = i + 1;
        if (head.startsWith("@media")) walk(body, [...media, head.slice(6).trim()]);
        else if (!head.startsWith("@")) {
          const decls = body.split(/;(?![^(]*\))/).filter((d) => d.includes(":")).map((d) => {
            const at = d.indexOf(":");
            return [d.slice(0, at).trim().toLowerCase(), d.slice(at + 1).trim().replace(/\s+/g, " ")];
          });
          rules.push({ media, selectors: head.split(/,(?![^(]*\))/).map((x) => x.trim()), decls });
        }
      }
    }
    assert.equal(depth, 0, "CSS の波括弧が閉じている");
  };
  walk(css, []);
  return rules;
}

// @media の条件が、想定した画面で成り立つか。知らない条件は黙って通さず失敗させる。
function mediaMatches(query, screen) {
  return query.split(/ and /).every((part) => {
    const m = part.trim().match(/^\(([a-z-]+): ?([^)]+)\)$/);
    assert.ok(m, `判定できない @media の条件: ${query}`);
    const [, name, value] = m;
    if (name === "min-width") return screen.width >= parseFloat(value);
    if (name === "max-width") return screen.width <= parseFloat(value);
    if (name === "min-height") return screen.height >= parseFloat(value);
    if (name === "max-height") return screen.height <= parseFloat(value);
    if (name === "orientation") return value === (screen.width > screen.height ? "landscape" : "portrait");
    if (name === "pointer") return value === "coarse";
    if (name === "hover") return value === "none";
    if (name === "prefers-reduced-motion") return value === "no-preference";
    return assert.fail(`判定できない @media の条件: ${query}`);
  });
}

// その画面で最後に効く値。同じセレクタの後勝ちだけを見る（詳細度の比較はしない）。
function styleValue(rules, screen, selector, prop) {
  let value = null;
  for (const rule of rules) {
    if (!rule.selectors.includes(selector) || !rule.media.every((q) => mediaMatches(q, screen))) continue;
    for (const [name, v] of rule.decls) {
      if (name === prop || prop.startsWith(`${name}-`)) value = v;
    }
  }
  return value;
}

test("受け渡しの目隠し: hidden クラスが付いた画面は必ず消える", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const hide = readStyleRules(html).filter((r) => r.media.length === 0 && r.selectors.includes(".hidden"));
  assert.ok(hide.some((r) => r.decls.some(([name, v]) => name === "display" && v === "none !important")));
});

const PHONE_SCREENS = [
  { width: 390, height: 844 }, { width: 700, height: 1000 },
  { width: 844, height: 390 }, { width: 1000, height: 460 },
];

test("スマホ用CSS: 議論の入力中は操作バーが入力欄に重ならない位置へ戻る", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const rules = readStyleRules(html);
  const bar = "#gameScreen > .control-bar";
  const typing = "#onlineDiscussPanel:not(.hidden):focus-within ~ .control-bar";
  for (const screen of PHONE_SCREENS) {
    const at = `${screen.width}×${screen.height}`;
    // sticky のまま bottom を大きな負の値にすると、貼りつかず元の位置に戻る。
    assert.equal(styleValue(rules, screen, bar, "position"), "sticky", `${at}: 操作バーは sticky`);
    assert.equal(styleValue(rules, screen, typing, "bottom"), "-9999px", `${at}: 入力中は画面下に貼りつけない`);
    assert.equal(styleValue(rules, screen, typing, "transition"), "none", `${at}: 入力を始めたらすぐどける`);
    // 入力をやめた直後に動くと「発言する」を押し損ねるので、少し待って戻す。
    assert.match(String(styleValue(rules, screen, bar, "transition")), /^bottom 0s 0\.[1-9]\d*s$/, `${at}: 戻すときは待つ`);
  }
  // 上の規則（~）は、入力欄がパネルの中にあり、操作バーがパネルより後ろの兄弟のときだけ効く。
  const game = html.slice(html.indexOf('<section id="gameScreen"'));
  const panel = game.match(/\n( *)<div id="onlineDiscussPanel"[\s\S]*?\n\1<\/div>/);
  assert.ok(panel, "議論パネルがある");
  assert.match(panel[0], /id="onlineTalkFree"/, "自由入力欄は議論パネルの中にある");
  const after = game.slice(panel.index + panel[0].length);
  assert.ok(after.includes(`\n${panel[1]}<div class="control-bar">`), "操作バーは議論パネルより後ろの兄弟");
});

test("スマホ用CSS: ノッチとホームバーを避ける余白がある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const rules = readStyleRules(html);
  // viewport-fit=cover がないと env(safe-area-inset-*) は 0 になる。
  assert.match(html, /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*"/);
  for (const screen of PHONE_SCREENS) {
    const at = `${screen.width}×${screen.height}`;
    assert.match(String(styleValue(rules, screen, "#gameScreen > .control-bar", "bottom")),
      /env\(safe-area-inset-bottom\)/, `${at}: 操作バーの下の余白`);
    for (const side of ["left", "right"]) {
      assert.ok(String(styleValue(rules, screen, ".wrap", `padding-${side}`)).includes(`env(safe-area-inset-${side})`), `${at}: ${side} の余白`);
    }
  }
});

test("スマホ用CSS: 入力欄の文字は16px以上（iPhone の自動拡大を防ぐ）", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const logic = fs.readFileSync(path.join(__dirname, "..", "game-logic.js"), "utf8");
  const rules = readStyleRules(html);
  // 入力欄と、文字サイズを決めているセレクタ。入力欄を増やしたらここにも足す。
  const fields = { onlineJoinCode: ".online-join input", onlineTalkFree: ".online-talk-free input" };
  const tags = (html + logic).match(/<(?:input|textarea|select)\b[^>]*>/g) || [];
  assert.deepEqual(tags.map((tag) => (tag.match(/\bid="([^"]+)"/) || [])[1]).sort(), Object.keys(fields).sort(), "文字サイズを確かめていない入力欄がない");
  assert.ok(tags.every((tag) => !/\bstyle=/.test(tag)), "入力欄に style 属性で文字サイズを書かない");
  const toPx = (value) => {
    const m = value.replace(/\s*!important$/, "").match(/^([\d.]+)(px|rem)$/);
    assert.ok(m, `px か rem で書く: ${value}`);
    return parseFloat(m[1]) * (m[2] === "rem" ? 16 : 1);
  };
  const sizes = (hit) => rules.flatMap((r) => (r.selectors.some(hit)
    ? r.decls.filter(([name]) => name === "font-size" || name === "font").map(([, v]) => ({ selector: r.selectors.join(", "), value: v })) : []));
  // rem の基準（ブラウザ既定の16px）を変えていない。
  assert.deepEqual(sizes((x) => /^(html|:root)$/.test(x)), [], "html・:root の文字サイズを変えない");
  for (const [id, selector] of Object.entries(fields)) {
    assert.ok(sizes((x) => x === selector).length > 0, `${id} の文字サイズが指定されている（既定値は16px未満）`);
  }
  // どの画面幅の規則でも、入力欄に当たるものは全部16px以上。
  const target = /(^|[\s>+~])(input|textarea|select)?(#onlineJoinCode|#onlineTalkFree)?([:.[][^\s>+~]*)?$/;
  const hitsField = (x) => { const m = x.match(target); return !!(m && (m[2] || m[3])); };
  for (const { selector, value } of sizes(hitsField)) {
    assert.ok(toPx(value) >= 16, `${selector} の文字が16px未満: ${value}`);
  }
});

test("オンライン退室：開いているソケットに退室を送ってから閉じる", () => {
  const { FB, socket } = beginOnlineWithSocket();
  const events = [];
  socket.send = (msg) => events.push(JSON.parse(msg));
  socket.close = () => events.push("close");
  FB.leaveOnlineRoom();
  assert.deepEqual(events, [{ type: "leaveRoom" }, "close"]);
});

function enterHeartbeatLobby(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { FB, elements } = loadOnlineWithFakeSocket();
  assert.equal(FB.ONLINE_HEARTBEAT.silenceMs, 45000);
  FB.ONLINE_HEARTBEAT.silenceMs = 45;
  FB.connectOnline();
  const socket = FakeWebSocket.instances[0];
  socket.openSocket();
  const receive = msg => socket.dispatch("message", { data: JSON.stringify(msg) });
  receive({ type: "heartbeat" });
  assert.equal(FB.online.silenceTimer, null);
  receive({ type: "roomCreated", code: "ABCD", token: "token-1", playerId: 0 });
  return { FB, elements, socket, receive };
}

test("オンライン無音検知：close が遅れても入室後の無音で一度だけ再接続する", t => {
  const { FB, socket } = enterHeartbeatLobby(t);
  socket.close = t.mock.fn();
  t.mock.timers.tick(45);
  assert.equal(socket.close.mock.callCount(), 1);
  assert.equal(FB.online.reconnecting, true);
  assert.equal(FB.online.silenceTimer, null);
  socket.closeSocket();
  const retry = FakeWebSocket.instances[1];
  retry.openSocket();
  retry.dispatch("message", { data: '{"type":"heartbeat"}' });
  assert.equal(FB.online.silenceTimer, null);
  assert.equal(FakeWebSocket.instances.length, 2);
  assert.deepEqual(JSON.parse(retry.sent[0]), { type: "reconnect", code: "ABCD", token: "token-1" });
});

test("オンライン無音検知：定期確認で表示を変えずに期限を延ばし、退室時に解除する", t => {
  const { FB, elements, receive } = enterHeartbeatLobby(t);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(30);
    receive({ type: "heartbeat" });
    assert.equal(FB.online.reconnecting, false);
    assert.equal(elements.get("onlineLobbyError").textContent, "");
  }
  assert.ok(FB.online.silenceTimer != null);
  FB.leaveOnlineRoom();
  t.mock.timers.tick(60);
  assert.equal(FB.online.silenceTimer, null);
  assert.equal(FakeWebSocket.instances.length, 1);
});
