import { buffer } from 'node:stream/consumers';
import { ZipFile } from 'yazl';

/** Invented creatures in the form of the Pathfinder system for Foundry VTT. */

const creature = (id: string, name: string, level: number, traits: string[], change: object = {}, items: object[] = []) => ({
  _id: id, name, type: 'npc', items,
  system: {
    abilities: { str: { mod: 0 }, dex: { mod: 3 }, con: { mod: 1 }, int: { mod: 0 }, wis: { mod: -1 }, cha: { mod: 1 } },
    attributes: { ac: { value: 16, details: '' }, hp: { max: 6, value: 6, temp: 0, details: '' }, speed: { value: 25, otherSpeeds: [] }, allSaves: { value: '' } },
    details: { level: { value: level }, languages: { value: ['common'], details: '' }, publication: { title: 'Test Book', license: 'ORC' } },
    perception: { mod: 2, details: '', senses: [{ type: 'darkvision' }] },
    saves: { fortitude: { value: 5, saveDetail: '' }, reflex: { value: 7, saveDetail: '' }, will: { value: 3, saveDetail: '' } },
    skills: { stealth: { base: 5 } }, traits: { rarity: 'common', size: { value: 'sm' }, value: traits },
    ...change,
  },
});
const ability = (name: string, type: string, actions: number | null, value: string, traits: string[] = []) =>
  ({ type: 'action', name, system: { actionType: { value: type }, actions: { value: actions }, description: { value }, traits: { value: traits } } });
const strike = (name: string, traits: string[], damageRolls: object, range: object | null = null, effects: string[] = []) =>
  ({ type: 'melee', name, system: { bonus: { value: 7 }, damageRolls, attackEffects: { value: effects }, range, traits: { value: traits } } });

export const SCOUT = creature('scout', 'Cave Scout', -1, ['humanoid'], {}, [
  ability('Dart Away', 'reaction', null, '<p><strong>Trigger</strong> An ally moves.</p>\n<hr />\n<p><strong>Effect</strong> The scout @UUID[Compendium.pf2e.actionspf2e.Item.Step]{Steps}.</p>'),
  strike('Knife', ['agile', 'versatile-s'], { a: { damage: '1d6', damageType: 'piercing' } }),
  strike('Bow', ['deadly-d10'], { a: { damage: '1d6', damageType: 'piercing' } }, { increment: 60, max: null }),
  { type: 'ammo', name: 'Arrows', system: { quantity: 10 } },
]);

export const WYRM = creature('wyrm', 'Test Wyrm', 12, ['dragon', 'fire'], {
  attributes: {
    ac: { value: 34, details: '' }, hp: { max: 240, details: 'regeneration 10' }, speed: { value: 40, otherSpeeds: [{ type: 'fly', value: 120 }] }, allSaves: { value: '+1 status to all saves vs. magic' },
    immunities: [{ type: 'fire' }, { type: 'death-effects' }], weaknesses: [{ type: 'cold', value: 10 }], resistances: [{ type: 'physical', value: 5, exceptions: ['silver', { label: 'cold iron' }] }],
  },
  perception: { mod: 24, details: '', senses: [{ type: 'darkvision' }, { type: 'scent', acuity: 'imprecise', range: 60 }] },
  skills: { stealth: { base: 20, special: [{ base: 24, label: 'in smoke' }] }, arcana: { base: 222 } },
  traits: { rarity: 'uncommon', size: { value: 'huge' }, value: ['dragon', 'fire'] },
}, [
  ability('Fire Breath', 'action', 2, '<p>The wyrm deals @Damage[(2d6+3)[fire],1d4[persistent,fire]] damage in a @Template[cone|distance:30] (@Check[reflex|dc:32|basic] save). It can\'t again for [[/gmr 1d4 #Recharge]]{1d4 rounds}.</p>', ['arcane']),
  ability('Grab', 'action', 1, '<p>@Localize[PF2E.Test.Grab]</p>'),
  ability('Searing Touch', 'passive', null, '<p><span class="action-glyph">2</span> It deals @item.level damage &amp; may [[/act escape dc=30]].</p>'),
  strike('Jaws', ['reach-15', 'unarmed'], { a: { damage: '2d12+9', damageType: 'piercing' }, b: { damage: '1d6', damageType: 'fire', category: 'persistent' } }, null, ['grab', 'wyrm-searing-touch']),
  { type: 'spellcastingEntry', _id: 'e1', name: 'Arcane Prepared Spells', system: { spelldc: { dc: 32, value: 24 }, prepared: { value: 'prepared' }, slots: { slot3: { prepared: [{ id: 's1' }, { id: 's1' }] } } } },
  { type: 'spell', _id: 's1', name: 'Slow', system: { level: { value: 3 }, location: { value: 'e1' }, traits: { value: [] } } },
  { type: 'spell', _id: 's3', name: 'Commune', system: { level: { value: 6 }, location: { value: null }, traits: { value: [] }, ritual: {} } },
  { type: 'spell', _id: 's2', name: 'Shield', system: { level: { value: 1 }, location: { value: 'e1' }, traits: { value: ['cantrip'] } } },
]);

/** Draws diamonds for 1, 2, 3, f and r. */
export const ACTION_FONT = Buffer.from('d09GMgABAAAAAAFIAAoAAAAAA1AAAAD9AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAARAqBZIEpATYCJAMWCw4ABCAFVwcgG1MCEK4K7DbH78hEijv0WQRbwTOVxsPXWHt/d09lOp7xSr2MiCcLjRSZTkxUCBWKh7QgefO/HqcB/qEN9qRn6TOzHc9tN+KB/g3nOx8MMMA0AI2CLMDAktzGUiGaQYT7trtRzh9BRVE80IYWlryYPwUSMsaywFixiLq6hBW3XoKltb8zBACogjYamMMEUEAISRaiIFuHRwfymwkD4//vJHs0Pjlxg+T/GwgE3xcvnPVcz/kXfo6bxKLqZ4osgSBPiVod1ysAAJW0z2jKF7U6PAqBqrYMEgAAinUBQkGApKbIojSEupZV0jU65/Czer9tN1692XTjzrtnF15kDQAAAA==', 'base64');

export function creatureArchive(creatures: readonly object[] = [SCOUT, WYRM]): Promise<Buffer> {
  const zip = new ZipFile();
  const add = (name: string, content: unknown) => zip.addBuffer(Buffer.from(JSON.stringify(content)), `pf2e-HEAD/${name}`);
  add('static/lang/en.json', { PF2E: { Test: { Grab: '<p>The monster grabs.</p>' } } });
  creatures.forEach((c, i) => add(`packs/pf2e/test-bestiary/${i % 2 ? 'folder/' : ''}creature-${i}.json`, c));
  zip.addBuffer(ACTION_FONT, 'pf2e-HEAD/static/fonts/pathfinder-2e-actions.woff2');
  add('packs/pf2e/test-bestiary/_folders.json', []);
  add('packs/pf2e/feats/feat.json', { _id: 'feat', name: 'A feat', type: 'feat' });
  zip.end();
  return buffer(zip.outputStream);
}
