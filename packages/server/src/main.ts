import { cp, mkdir, readdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { startServer } from './app.ts';
import { Store } from './db.ts';

const root = resolve(import.meta.dirname, '../../..');
const { env } = process;
const data = resolve(env.VTT_DATA ?? join(root, 'data'));
const port = Number(env.VTT_PORT ?? 3000);
const host = env.VTT_HOST ?? '0.0.0.0';
const publicUrl = env.VTT_PUBLIC_URL?.replace(/\/+$/, '');

function address(): string {
  if (publicUrl) return publicUrl;
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'));
  return `http://${host === '0.0.0.0' ? lan?.address ?? 'localhost' : host}:${port}`;
}

const dmLink = (store: Store, campaign: string) => `${address()}/join#${store.createInvite(store.dmSeat(campaign))}`;

const HELP = `Usage: npm start -- [command]

  (none)               run the server
  campaigns            list campaigns
  create <name>        create a campaign and print its DM link
  dm-link [campaign]   print a new one-time DM link
  backup <directory>   copy all data to an empty directory, also while the server runs`;

async function run(command: string | undefined, args: string[]) {
  if (command === 'help' || command === '--help') return console.log(HELP);
  const store = new Store(data);
  switch (command) {
    case undefined: {
      if (!store.campaigns().length) store.createCampaign('My campaign');
      const unclaimed = store.campaigns().filter((c) => !store.claimed(c.id)).map((c) => ({ ...c, link: dmLink(store, c.id) }));
      const server = await startServer({ store, client: join(root, 'packages/client/dist'), port, host, publicUrl, address: address(), dmPassword: env.VTT_DM_PASSWORD });
      console.log(`Running at ${address()}\nData directory: ${data}`);
      for (const c of unclaimed) console.log(`\nOpen this link once to become the DM of "${c.name}":\n  ${c.link}`);
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        await server.close();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }
    case 'campaigns':
      for (const c of store.campaigns()) console.log(`${c.id}  ${c.name}`);
      break;
    case 'create': {
      const name = args.join(' ').trim();
      if (!name) throw new Error('Give the campaign a name');
      console.log(`Open this link once to become the DM of "${name}":\n  ${dmLink(store, store.createCampaign(name))}`);
      break;
    }
    case 'dm-link': {
      const all = store.campaigns();
      const campaign = args[0] ? all.find((c) => c.id === args[0]) : all.length === 1 ? all[0] : undefined;
      if (!campaign) throw new Error('Name one of these campaigns by its ID:\n' + all.map((c) => `  ${c.id}  ${c.name}`).join('\n'));
      console.log(dmLink(store, campaign.id));
      break;
    }
    case 'backup': {
      if (!args[0]) throw new Error('Name a directory');
      const target = resolve(args[0]);
      await mkdir(target, { recursive: true });
      if ((await readdir(target)).length) throw new Error(`${target} is not empty`);
      // Images are added before the database refers to them and never change, so this order is safe.
      await store.backup(join(target, 'vtt.sqlite'));
      await cp(join(data, 'assets'), join(target, 'assets'), { recursive: true }).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      console.log(`Saved to ${target}`);
      break;
    }
    default:
      throw new Error(HELP);
  }
  store.close();
}

run(process.argv[2], process.argv.slice(3)).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
