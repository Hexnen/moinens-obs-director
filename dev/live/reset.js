// GM page: put the test tokens back and remove test combats (lane test helper)
const pos = { "Denizen A": [700, 5950], "Denizen B": [1050, 5950], "Test Caster": [1400, 5950], "Omni-Man": [2100, 5250] };
for (const c of [...game.combats]) await c.delete();
for (const [n, [x, y]] of Object.entries(pos)) { const d = canvas.tokens.placeables.find((t) => t.name === n)?.document; if (d && (d.x !== x || d.y !== y)) await d.update({ x, y }, { animate: false }); }
return "reset";
