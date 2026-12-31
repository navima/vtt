<script lang="ts">
  import { RULE_SETS, type CampaignState, type RuleSet } from '@vtt/shared';
  import { exportUrl, importCampaign } from './api';
  import { RULES_HINT } from './fields';
  import type { OnlineGame } from './online';

  let { game, campaign }: { game: OnlineGame; campaign: CampaignState } = $props();
  let importing = $state(false);
  let importError = $state('');
  let importInput: HTMLInputElement;
  async function importFile() {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    importing = true;
    importError = '';
    try {
      location.assign(`/c/${(await importCampaign(file)).campaign}`);
    } catch (e) {
      importError = (e as Error).message;
      importing = false;
    }
  }
</script>

<label class="field">Name<input value={campaign.name} maxlength="80" onchange={(e) => (e.currentTarget.value.trim() ? game.send({ type: 'campaign.change', change: { name: e.currentTarget.value } }) : (e.currentTarget.value = campaign.name))} /></label>
<label class="field" title={RULES_HINT}>Default light and vision rules
  <select value={campaign.ruleSet} onchange={(e) => { game.send({ type: 'campaign.change', change: { ruleSet: e.currentTarget.value as RuleSet } }); game.onNotice(RULES_HINT); }}>
    {#each Object.entries(RULE_SETS) as [k, label]}<option value={k}>{label}</option>{/each}
  </select>
</label>
<div class="wrap">
  <a class="button" href={exportUrl(campaign.id)} download="{campaign.name}.zip" title="Save all scenes, images and seats as a zip file">Export</a>
  <button disabled={importing} title="Add the campaign in a zip file as a new one" onclick={() => importInput.click()}>Import…</button>
  <input type="file" accept=".zip,application/zip" hidden aria-label="Campaign file" bind:this={importInput} onchange={importFile} />
</div>
{#if importing}<p role="status">Importing the campaign…</p>{/if}
{#if importError}<p role="alert">{importError}</p>{/if}
<p class="muted">Importing creates a new campaign and leaves this one as it is. Invite links are not exported, so players need new ones.</p>

<style>
  p { margin: 0; }
</style>
