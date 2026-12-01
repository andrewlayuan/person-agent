import { loadConfig } from '../../packages/core/config.ts';
import { openDb } from '../../packages/core/db.ts';
import { userContext } from '../../packs/memory/context.ts';
import { getUserPrefs, userInfoBlock, withUserInfo } from '../../packs/memory/user.ts';
import { refreshDigests } from '../../packs/radar/digest.ts';
import { getInterests } from '../../packs/radar/prefs.ts';
import { getActiveProfile, loadProfiles } from '../../packs/radar/profiles.ts';
import { Radar } from '../../packs/radar/service.ts';
import { digestSkillsResolver, loadProfileSkills } from '../../packs/radar/profile-skills.ts';
import { defaultSkillsDir } from '../../packs/pm/skills.ts';
import { defaultMarketingDir } from '../../packs/growth/methods.ts';

const cmd = process.argv[2];
const cfg = loadConfig();
const db = openDb(cfg.dbPath);
// 与服务端一致：分析与「我的关注」带读者所在地 + 画像与记忆，各主题小结带所在地和分析方法（当前身份内置的 skill + 读者配置的方法）
const analyzeContext = () => withUserInfo(getUserPrefs(db), userContext(db, 'analyze').text);
const digestContext = () => withUserInfo(getUserPrefs(db), userContext(db, 'digest').text);
const placeContext = () => userInfoBlock(getUserPrefs(db));
const profileSkills = loadProfileSkills(loadProfiles(), { pmDir: defaultSkillsDir(), marketingDir: defaultMarketingDir() });
const digestSkills = (topicId: string) => resolveSkills(topicId);
const radar = new Radar(db, cfg, undefined, { analyzeContext, digestContext, placeContext, digestSkills });
const resolveSkills = digestSkillsResolver(db, radar.topics, profileSkills);

if (cmd === 'run') {
  console.log(await radar.runCycle());
} else if (cmd === 'digest') {
  const lens = radar.profileLens();
  const n = await refreshDigests(db, radar.llm, lens, getActiveProfile(db), {
    force: true,
    log: console.log,
    focus: getInterests(db, lens.topics).topics,
    context: digestContext(),
    place: placeContext(),
    skills: digestSkills,
  });
  console.log(`已更新 ${n} 项小结（主题与我的关注）`);
} else {
  console.log('用法：node apps/server/cli.ts run|digest');
  process.exitCode = 1;
}
db.close();
