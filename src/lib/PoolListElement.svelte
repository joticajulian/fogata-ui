<script lang="ts">
  import { EllipsisVertical, CaretForward} from 'svelte-ionicons';
	import type { Pool } from './types';
	import vaporLogo from '$lib/images/vapor-icon.svg?raw';
	import { checkPoolProduction, intervalDisplayFormat, type PoolProductionStatus } from './utils';
	import { fade, scale, slide } from 'svelte/transition';
  export let pool: Pool;
  export let owned: boolean = false;
  export let editAction: any = () => {};
  export let linkAction: any = () => {};
  export let removeAction: any = () => {};
  export let manageReservedKoinAction: any = () => {};
  export let statsAction: any = () => {};

  const descriptionMaxLength = 95;
  let showMore = false;
  let checkingStatus = false;
  let statusError = false;
  let productionStatus: PoolProductionStatus | null = null;

  function truncate( str: string, n: number, useWordBoundary: boolean ){
    if (str.length <= n) { return str; }
    const subString = str.slice(0, n-1); // the original check
    return (useWordBoundary 
      ? subString.slice(0, subString.lastIndexOf(" ")) 
      : subString) + "…";  // leave space for a 'more' button
  };

  async function checkStatus() {
    if (checkingStatus) { return; }
    checkingStatus = true;
    statusError = false;
    try {
      productionStatus = await checkPoolProduction(pool.address);
    } catch (error) {
      productionStatus = null;
      statusError = true;
    }
    checkingStatus = false;
  }

  function statusTooltip(status: PoolProductionStatus): string {
    const production = status.production.toFixed(2);
    if (status.level === "red") {
      return `Not producing blocks (${production}% of expected production)`;
    }
    if (status.level === "yellow") {
      return `Low block production (${production}% of expected production)`;
    }
    return `Producing blocks (${production}% of expected production)`;
  }
</script>

<div class="flex flex-col p-4">
  <div class="flex gap-2 sm:gap-3 items-start">
    <div class="w-12 pt-2">
      <a href="/pools/{pool.address}" class="flex-1 font-semibold flex justify-center items-center">
        <img  class="flex-none h-9 w-auto sm:h-12" src={pool.parameters?.image} alt="{pool.parameters?.name}" />
      </a>
    </div>
    <div class="flex flex-wrap items-start flex-1 gap-y-4">
      <div class="flex flex-col flex-1 mr-1">
        <a href="/pools/{pool.address}" class="font-semibold">{pool.parameters?.name}</a>
        <div class="text-sm relative transition-all duration-200">
          {#if !showMore}
            <a href="/pools/{pool.address}">{truncate(pool.parameters.description, descriptionMaxLength, true)}           </a>
            {#if pool.parameters?.description.length > descriptionMaxLength}
              <button class="btn btn-ghost btn-xs absolute -bottom-[2px] right-1" on:click={() => showMore = !showMore}>more</button>
            {/if}
          {:else}
          <a href="/pools/{pool.address}" class="whitespace-pre-wrap">{truncate(pool.parameters?.description, 2000, true)}        </a>
            <button class="btn btn-ghost btn-xs absolute -bottom-[2px] right-1" on:click={() => showMore = !showMore}>less</button>
          {/if}
        </div>
      </div>
      <div class="flex-none flex items-center flex-col gap-2 mt-[9px] pl-3">
        <span class="w-full badge badge-outline bg-base-100 border-none shadow text-xs tooltip tooltip-top sm:tooltip-left flex items-center" data-tip="Depositors should expect an APY of {(pool.apy * 100).toFixed(2)}% with KOIN reburned every {intervalDisplayFormat(pool.parameters.payment_period)}">
          <span class="text-xs text-[8px] font-semibold pr-1">APY:</span> <span>{(pool.apy * 100).toFixed(2)}%</span>
        </span>
        <span class="w-full badge badge-outline bg-base-100 border-none shadow text-xs tooltip tooltip-top sm:tooltip-left flex items-center" data-tip="This pool allocates {(pool.sponsorsPercentage() / 1000).toFixed(2)}% of profit as VAPOR (about {(pool.sponsorsApy * 100).toFixed(2)}% APY). Remaining Vapor can be claimed for KOIN.">
          <span class="inline-block w-3 mr-2">{@html vaporLogo}</span><CaretForward class="inline hidden" size="12px" />{(pool.sponsorsApy * 100).toFixed(2)}%
        </span>
        <button
          class="btn btn-outline w-full h-6 min-h-0 px-3 rounded-full text-xs gap-1.5 tooltip tooltip-top sm:tooltip-left"
          type="button"
          on:click={checkStatus}
          disabled={checkingStatus}
          data-tip={productionStatus ? statusTooltip(productionStatus) : statusError ? "Could not check block production" : "Check whether this pool is producing blocks"}
        >
          {#if productionStatus}
            <span class="inline-block w-2 h-2 rounded-full {productionStatus.level === 'red' ? 'bg-error' : productionStatus.level === 'yellow' ? 'bg-warning' : 'bg-success'}"></span>
          {:else if statusError}
            <span class="inline-block w-2 h-2 rounded-full bg-error"></span>
          {/if}
          {#if checkingStatus}Checking{:else}Status{/if}
        </button>
      </div>
    </div>


    <div class="dropdown dropdown-end flex-none pt-2">
      <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
      <label tabindex="0" class="btn btn-circle btn-ghost"><EllipsisVertical class="" size="24" /></label>
      <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
      <ul tabindex="0" class="dropdown-content z-[1] menu p-2 shadow-lg bg-base-100 dark:bg-base-200 rounded-box w-60">
        <li><a href="/pools/{pool.address}">Open pool</a></li>
        <li><a on:click={() => statsAction(pool.address)}>Show pool stats</a></li>
        {#if owned}
          <li><a on:click={() => editAction(pool.address)}>Edit pool</a></li>
          <li><a on:click={() => linkAction(pool.address)}>Link or change block producer</a></li>
          <li><a on:click={() => removeAction(pool.address)}>Remove pool from list</a></li>
          <li><a on:click={() => manageReservedKoinAction(pool.address)}>Manage reserved Koin</a></li>
        {/if}
      </ul>
    </div>
  </div>
</div>

<style></style>
