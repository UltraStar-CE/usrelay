import {mkdtempSync, mkdirSync, cpSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export function stageReleases(...revisions) {
  const root = mkdtempSync(join(tmpdir(),'relay-signal-'));
  for (const rev of revisions) {
    const dir = join(root,'releases',rev);
    mkdirSync(dir, {recursive:true});
    for (const name of readdirSync('.').filter(n => n === 'server.js' || n === 'package.json' ||
        n === 'public' || n.endsWith('.mjs'))) cpSync(name,join(dir,name),{recursive:true});
  }
  cpSync('rolling.mjs',join(root,'rolling.mjs'));
  return root;
}
