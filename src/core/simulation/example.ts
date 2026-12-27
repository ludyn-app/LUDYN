// LUDYN's own example (appendix): what run_simulation gives a member that asks for nothing, and what the user can try
// without one. The tests' simulation fixture level-1.js has the same text (a test compares them).
export const EXAMPLE = `// One play of the first level: walk to each enemy, hit it until it falls, sometimes die and come back.
simulation({
  name: '第一關',
  inputs: {
    enemyHp: { label: '小怪血量', unit: '點', value: 60 },
    playerAtk: { label: '玩家攻擊', unit: '點', value: 12 },
    enemies: { label: '小怪數量', unit: '隻', value: 20 },
  },
  assumptions: {
    hitRate: { label: '命中率', unit: '', value: 0.7, why: '新手的手感，還沒量過' },
    attackEvery: { label: '攻擊間隔', unit: '秒', value: 0.8, why: '動畫長度' },
    walk: { label: '走到下一隻', unit: '秒', value: 6, why: '場景草稿量的' },
    deathChance: { label: '每隻小怪打死玩家的機率', unit: '', value: 0.04, why: '猜的' },
    retryCost: { label: '死一次多花', unit: '秒', value: 45, why: '重生加跑回來' },
  },
  outputs: { minutes: { label: '第一關通關時間', unit: '分鐘' } },
  run({ input, assume, random }) {
    let seconds = 0;
    for (let n = 0; n < input.enemies; n++) {
      seconds += assume.walk * (0.7 + 0.6 * random());
      let hp = input.enemyHp;
      while (hp > 0) {
        seconds += assume.attackEvery;
        if (random() < assume.hitRate) hp -= input.playerAtk;
      }
      if (random() < assume.deathChance) seconds += assume.retryCost;
    }
    return { minutes: seconds / 60 };
  },
});
`;
