import { loadConfig } from '../../packages/core/config.ts';
import { openDb } from '../../packages/core/db.ts';
import { userContext } from '../../packs/memory/context.ts';
import { refreshDigests } from '../../packs/radar/digest.ts';
import { getInterests } from '../../packs/radar/prefs.ts';
import { getActiveProfile } from '../../packs/radar/profiles.ts';
import { Radar } from '../../packs/radar/service.ts';

const cmd = process.argv[2];
const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const radar = new Radar(db, cfg);

if (cmd === 'run') {
  console.log(await radar.runCycle());
} else if (cmd === 'digest') {
  const lens = radar.profileLens();
  const n = await refreshDigests(db, radar.llm, lens, getActiveProfile(db), {
    force: true,
    log: console.log,
    focus: getInterests(db, lens.topics).topics,
    context: userContext(db, 'digest').text,
  });
  console.log(`已更新 ${n} 项小结（主题与我的关注）`);
} else {
  console.log('用法：node apps/server/cli.ts run|digest');
  process.exitCode = 1;
}
db.close();
