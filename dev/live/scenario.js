// Live scenario, run on the GM page (lane server, world "invincible", scene "The Warehouse" with the party tokens Denizen A/B, Test Caster).
// Body of an async function (cdp-rec.mjs eval / rec). It does NOT await the whole run: it starts it and returns; progress in window.__scn.
// Non-combat stretch first (walking, a group, a meeting, an in-character line, a skill roll, a ping), then a short fight (combat start,
// director attack shot, turns, a move into contact, a destruction impact, a hit), then stop. The Kamera page follows on its own.
const api = game.modules.get("moinens-obs-director").api, dir = game.modules.get("moinen-maps")?.api?.director;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = (n) => canvas.tokens.placeables.find((t) => t.name === n)?.document;
const A = tok("Denizen A"), B = tok("Denizen B"), C = tok("Test Caster"), OM = tok("Omni-Man"), KID = tok("Kid Omni-Man");
const g = canvas.grid.size;
const log = (s) => { window.__scn.push(`${((performance.now() - t0) / 1000).toFixed(1)}s ${s}`); };
const t0 = performance.now(); window.__scn = [];
const say = (doc, content) => ChatMessage.create({ speaker: ChatMessage.getSpeaker({ token: doc }), content, style: CONST.CHAT_MESSAGE_STYLES.IC });
(async () => {
  try {
    await api.start(); log("start");
    await sleep(3000);
    // the party walks north together (a group)
    await A.update({ x: A.x, y: A.y - 2 * g }); await sleep(250); await B.update({ x: B.x, y: B.y - 2 * g }); log("group walks");
    await sleep(5000);
    // Test Caster walks over to Kid Omni-Man (a meeting)
    await C.update({ x: KID.x + g, y: KID.y + g }); log("caster walks to Kid");
    await sleep(5000);
    await say(KID, "Ej! Kim wy w ogóle jesteście?"); log("Kid speaks");
    await sleep(4500);
    await new Roll("2d6+1").toMessage({ speaker: ChatMessage.getSpeaker({ token: A }), flavor: "Test umiejętności: Spostrzegawczość" }); log("skill roll");
    await sleep(5000);
    await canvas.ping({ x: 3300, y: 2300 }); log("ping");
    await sleep(5000);
    // the fight
    const cb = await Combat.create({ scene: canvas.scene.id, active: true });
    await cb.createEmbeddedDocuments("Combatant", [A, C, OM, KID].map((d) => ({ tokenId: d.id, sceneId: canvas.scene.id, actorId: d.actorId })));
    await cb.startCombat(); log("combat start");
    await sleep(4500);
    dir?.emit({ kind: "attack", tokens: [OM.id, A.id], x: A.x + g / 2, y: A.y + g / 2, weight: 0.85, caption: "Omni-Man atakuje!" }); log("director attack");
    await sleep(6000);
    await cb.nextTurn(); log("next turn");
    await sleep(4500);
    await OM.update({ x: A.x + g, y: A.y }); log("Omni-Man closes in");
    await sleep(5000);
    dir?.emit({ kind: "destruction", x: A.x + g, y: A.y - g, weight: 1, caption: "Ściana pęka!" }); log("director destruction");
    await sleep(7000);
    await new Roll("3d6").toMessage({ speaker: ChatMessage.getSpeaker({ token: OM }), flavor: "Atak" }); log("attack roll");
    await sleep(4500);
    await cb.nextTurn(); log("next turn 2");
    await sleep(5000);
    await api.chapter("Koniec testu"); await sleep(800);
    await api.stop(); log("stop");
    window.__scnDone = true;
  } catch (e) { window.__scnErr = String(e?.stack ?? e); }
})();
return "started";
