<script lang="ts">

	import Header from '$lib/Header.svelte';
	import Card from '$lib/Card.svelte';
	import vaporLogo from '$lib/images/vapor-icon.svg?raw';
	import { approvedPools, connectedAddress, env, ownedPools, user, wallet } from '$lib/stores.js';
	import { onDestroy, onMount } from 'svelte';
	import PoolCreator from '$lib/PoolCreator.svelte';
	import { pobWrite, populateOwnedPools, updateStoredObjectFormats, updateUsers, loadFogataPools, intervalDisplayFormat, balanceTooltipFormat, cacheSystemContractAddresses, refreshPools } from '$lib/utils';
	import PoolListElement from '$lib/PoolListElement.svelte';
	import type { KoinosNode } from '$lib/types';
	import NodeElement from '$lib/NodeElement.svelte';
	import InputsModal from '$lib/InputsModal.svelte';
	import SelectModal from '$lib/SelectModal.svelte';
	import Faqs from '$lib/Faqs.svelte';
	import ReservedKoinEditor from '$lib/ReservedKoinEditor.svelte';

	let mounted = false;
  let debounceTimer: NodeJS.Timer;
  let poolEditor: any = null;
  let nodeEditor: any = null;
  let poolAdder: any = null;
  let poolReservedKoinEditor: any = null;
  let nodePicker: any = null;
  let confirmModal: any = null;

	// data from the load function in +page.ts
	export let data: any;

  // update stored users reference any time user is updated
  // $: console.log($user);
  $: updateUsers($user);
  $: debouncedChange($connectedAddress); // hack to reload when userChangedEvent changes
  $: debouncedChange($user.customRpc.url + $user.selectedRpcUrl);
  // $: console.log($user.customRpc + $user.selectedRpcUrl);

  // don’t react to event unless events have paused for more than 200ms
  function debouncedChange(event: any = null) {
    if (!mounted) { return; } // not mounted yet
    
    clearTimeout(debounceTimer);
		debounceTimer = setTimeout(async () => {
      // console.log(event);
      populateOwnedPools();
      await loadFogataPools();
      load();
		}, 200);
  }

	onMount(async () => {
    await cacheSystemContractAddresses();
    updateStoredObjectFormats();
    populateOwnedPools();
    await loadFogataPools();
    
		load();
		mounted = true;
	});
	onDestroy(async () => {
		clearTimeout(debounceTimer);
	});

	async function load() {
    const poolsToRefresh = [...$approvedPools, ...$ownedPools];
    try {
      await refreshPools(poolsToRefresh);
      $approvedPools = $approvedPools;
      $ownedPools = $ownedPools;
    } catch (err) {
    }
		if ($user.address) {
			$wallet.loadBalances($user.address).then(() => {
				wallet.set($wallet);
			}).catch(err => {
			});
		}
	}
  function addPool(value: any) {
    if (!$user.ownedPools.includes(value.address)) {
      $user.ownedPools.push(value.address);
      $user.ownedPools = $user.ownedPools;
    }
  }
  function removePool(address: string) {
    confirmModal.title = "Really remove Pool?";
    confirmModal.positiveActionName = "Remove Pool";
    confirmModal.message = "This will not delete the pool contract, but you will no longer see it in your list.  You may add it again at any time using its address ("+address+").";
    confirmModal.buttonAction = () => {
      $user.ownedPools = $user.ownedPools.filter(item => item !== address);
    }
    confirmModal.show();
  }
  function showPoolStats(address: string) {
    const p = $approvedPools.find(x => x.address == address) ||  $ownedPools.find(x => x.address == address);
    if (p===undefined) { return; }
    confirmModal.title = "Pool information";
    confirmModal.positiveActionName = "Hide";
    confirmModal.showNegativeAction = false;
    confirmModal.message = "Address: "+address+"\n\n"+
      "APY:   "+(p.apy * 100).toFixed(2)+"%\n"+
      "Operator fee:   "+((p.beneficiariesPercentage() - p.sponsorsPercentage()) / 1000).toFixed(2)+"%\n"+
      "Vapor allocation:   "+(p.sponsorsPercentage() / 1000).toFixed(2)+"%\n"+
      "Total pool fee:   "+(p.beneficiariesPercentage() / 1000).toFixed(2)+"%\n"+
      "Minimum reburn period:   "+intervalDisplayFormat(p.parameters.payment_period)+"\n"+
      "VHP:   "+balanceTooltipFormat(p.wallet.balances.vhp)+"\n"+
      "\n"+
      "All fees are collected on pool profit\n"+
      "";
      // JSON.stringify(p, null, 2);
    confirmModal.show();
  }
  function showNodeInstructions() {
    confirmModal.title = "How to run your own node";
    confirmModal.positiveActionName = "Done";
    confirmModal.showNegativeAction = false;
    confirmModal.message = "Official Koinos node documentation is at https://docs.koinos.io/";
    confirmModal.show();
  }
  function manageReservedKoin(address: string) {
    poolReservedKoinEditor.pools = ownedPools;
    poolReservedKoinEditor.address = address;
    poolReservedKoinEditor.minimumAmount = $env.minimum_reserved_koin;
    poolReservedKoinEditor.show();
  }
  function editPool(address: string) {
    const p = $ownedPools.find(x => x.address == address);
    poolEditor.address = p?.address;
    poolEditor.step = 0;
    poolEditor.mode = "edit";
    poolEditor.show(p?.parameters);
  }
  function addNode(value: KoinosNode) {
    if ($user.nodes.some(x => x.publicKey === value.publicKey)) {
      let n = $user.nodes.find(x => x.publicKey == value.publicKey) as KoinosNode;
      n.name = value.name;
      $user.nodes = $user.nodes;
    }
    else {
      $user.nodes.push(value);
    }
    $user.nodes = $user.nodes;
  }
  function editNode(publicKey: string) {
    const n = $user.nodes.find(x => x.publicKey == publicKey);
    nodeEditor.title = "Edit node";
    nodeEditor.positiveActionName = "Save";
    nodeEditor.show(n);
  }
  function removeNode(publicKey: string) {
    confirmModal.title = "Really remove Node?";
    confirmModal.positiveActionName = "Remove Node"
    confirmModal.message = "You will no longer see this node in your list.  You may add it again at any time using its public key ("+publicKey+").";
    confirmModal.buttonAction = () => {
      $user.nodes = $user.nodes.filter(node => {
        return node.publicKey !== publicKey;
      });
    }
    confirmModal.show();
  }
  function linkPoolWithNode(poolAddress: string) {
    let options:{name: string, value: string}[] = [];
    $user.nodes.forEach(node => {
      options.push({name: node.name, value: node.publicKey});
    });
    nodePicker.options = options;
    nodePicker.buttonAction = (nodePublicKey: string) => {
      pobWrite("register_public_key", {producer: poolAddress, public_key: nodePublicKey}, "linking").then((result) => {
        $user = $user;  // update ui
      });
    }
    nodePicker.show("");
  }
  
</script>

<svelte:head>
	<title>Fogata</title>
	<meta name="description" content="Koinos mining pools" />
</svelte:head>

<!-- clip prevents tooltips from messing up page scaling -->
<div class="px-4 overflow-clip">

  <Header pool={null} />

  <section class="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-8 max-w-[1300px] mx-auto pt-20">

    <Card>
      <div class="flex flex-col md:flex-row md:items-center gap-2">
        <span class="text-lg font-semibold">Join a mining pool</span>
        <div class="dropdown">
          <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
          <label tabindex="0" class="btn btn-outline h-6 px-3 min-h-0 rounded-full">
            How to pick
            <svg fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" class="w-4 h-4 ml-2" viewBox="0 0 24 24">
              <path d="M5 11l7 7 7 -7"></path>
            </svg>
          </label>
          <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
          <div tabindex="0" class="dropdown-content z-[1] menu mt-2 p-6 shadow-xl bg-base-100 rounded-box w-screen max-w-[80vw] md:max-w-md">
            <h4 class="text-lg font-semibold">How to pick a pool, and why it matters</h4>
            <p class="mt-4">All fogata pools contribute to community development, so they’re all great choices.  Here are a few tips: </p>
            <div class="mt-4">
              <div class="flex mt-2"><div class="text-2xl">✅</div><div class="ml-3">Look for independant pools to promote decentralization.</div></div>
              <div class="flex mt-2"><div class="text-2xl">🗳️</div><div class="ml-3">Select a pool that will vote responsibly for governance decisions.  You can change your pool choice at any time.</div></div>
              <div class="flex mt-2"><div class="text-2xl"><span class="inline-block w-6">{@html vaporLogo}</span></div><div class="ml-3">Some pools previously paid part of their rewards as <span class="inline-block w-4">{@html vaporLogo}</span> VAPOR. If you still hold Vapor, you can claim it to recover the contributed KOIN.</div></div>
            </div>
          </div>
        </div>
      </div>
        
        <!-- <span class="ml-4 text-sm font-normal opacity-75">How to pick <InformationCircleSharp class="inline" size="16" /></span></div> -->

      <div class="rounded-xl bg-base-200 mt-2">
        {#each $approvedPools.sort((a, b) => (a.sponsorsPercentage() < b.sponsorsPercentage()) ? 1 : -1) as pool, i (pool.address)}
          <PoolListElement statsAction={showPoolStats} pool={pool} />
          {#if i < ($approvedPools.length-1)}<div class="h-[1px] bg-base-300 mx-4"></div>{/if}
        {/each}
      </div>
    </Card>


    <!-- Start your own pool -->
    <Card>

      <!-- Nodes section -->
      {#if $user.nodes.length == 0}
        <div class="text-lg font-semibold">Start your own mining pool</div>
        <div class="mt-4">
          New pools are created on Fogata V2. Join
          <a class="link" href="https://www.koinscan.com/fogata" target="_blank" rel="noopener">koinscan.com/fogata</a>
          to list a new pool. If you already operate a Fogata pool on this site, you can still add your node public key here.
        </div>
        <div class="mt-3 flex gap-3 flex-wrap">
          <a class="btn btn-secondary text-secondary-content h-8 min-h-8" href="https://www.koinscan.com/fogata" target="_blank" rel="noopener">Join Fogata V2</a>
        </div>
      {:else}
        <div class="text-lg font-semibold">Your nodes:</div>
        <div class="rounded-xl bg-base-200 mt-2">
          {#each $user.nodes as node, i}
            <NodeElement node={node} editAction={editNode} removeAction={removeNode} />
            {#if i < ($user.nodes.length-1)}<div class="h-[1px] bg-base-300 mx-4"></div>{/if}
          {/each}
        </div> 
      {/if}
      {#if $user.nodes.length > 0}
        <div class="mt-4">
          New pools are created on Fogata V2. Join
          <a class="link" href="https://www.koinscan.com/fogata" target="_blank" rel="noopener">koinscan.com/fogata</a>
          to list a new pool.
        </div>
      {/if}
      <div class="mt-3 flex gap-3 flex-wrap">
        <button class="btn btn-secondary text-secondary-content h-8 min-h-8" on:click={() => {showNodeInstructions()}}>How to run a node</button>
        <button class="btn btn-secondary text-secondary-content h-8 min-h-8" on:click={() => {nodeEditor?.show()}}>Add node public key</button>
      </div>

      <!-- Pools section -->
      <div class="text-lg font-semibold mt-10">Your pools:</div>
      {#if $ownedPools.length == 0}
        <div class="mt-2">
          If you already operate a Fogata pool, add it here using its address.
        </div>
        <div class="mt-3 flex gap-3 flex-wrap">
          <button class="btn btn-secondary text-secondary-content h-8 min-h-8" on:click={() => {poolAdder.show()}}>Add existing pool</button>
        </div>
      {:else}
        <div class="rounded-xl bg-base-200 mt-2">
          {#each $ownedPools as pool, i (pool.address)}
            <PoolListElement
              pool={pool}
              owned={true}
              editAction={editPool}
              manageReservedKoinAction={manageReservedKoin}
              linkAction={linkPoolWithNode}
              removeAction={removePool}
              statsAction={showPoolStats}
            />
            {#if i < ($ownedPools.length-1)}<div class="h-[1px] bg-base-300 mx-4"></div>{/if}
          {/each}
        </div> 
        <div class="mt-3 flex gap-3 flex-wrap">
          <button class="btn btn-secondary text-secondary-content h-8 min-h-8" on:click={() => {poolAdder.show()}}>Add existing pool</button>
        </div>
      {/if}

    </Card>				

    <Card>
      <div class="flex flex-col gap-2">
        <span class="text-lg font-semibold">Sponsors program update</span>
      </div>
      <div class="mt-8">
        <p>The Sponsors program is no longer active. It has been replaced by the <a class="link" href="https://kfs.koinscan.com/" target="_blank" rel="noopener">Koinos Fund System</a>, which is funded by the blockchain itself and serves the same purpose of supporting the Koinos community. If you still hold Vapor, you can claim it to recover the KOIN that was contributed.</p>
      </div>
      <div class="mt-8 flex gap-3 flex-wrap">
        <a class="btn btn-secondary text-secondary-content h-8 min-h-8" href="sponsors">Claim KOIN</a>
        <a class="btn btn-outline h-8 min-h-8" href="https://kfs.koinscan.com/" target="_blank" rel="noopener">Koinos Fund System</a>
      </div>
    </Card>
  </section>

  
  <!-- FAQs -->
  <div class="bg-base-200 text-base-content pt-20 pb-40 max-w-[800px] mx-auto">
    <h1 class="text-3xl mb-8 text-center font-semibold">FAQs</h1>
    <Faqs faqs={[
      {
        q: "How is APY calculated?",
        a: "Fogata reads the current mining diffuculty from the Proof of Burn system contract.  This difficulty is used along with the total number of claimed Koin to estimate the amount of Koin the pool will generate in one year.  Note: The estimated APY will vary over time as the mining difficulty is constantly adjusted."
      },
      {
        q: "How are pools listed on Fogata?",
        a: "Fogata lists the pools that have already been approved. New pools are created on <a class=\"link\" href=\"https://www.koinscan.com/fogata\" target=\"_blank\" rel=\"noopener\">Fogata V2</a>."
      },
      {
        q: "How do I withdraw koin from a pool?",
        a: "Pool operations are separated into payment periods.  You are always able to collect your share of Koin (and Vapor, if applicable) from the previous payment period.  If you do not collect your Koin, it is free to be be converted to VHP after the current payment period concludes. Anyone may trigger this reburn."
      },
      {
        q: "What happened to the Sponsors program?",
        a: "The Sponsors program is no longer active. It has been replaced by the <a class=\"link\" href=\"https://kfs.koinscan.com/\" target=\"_blank\" rel=\"noopener\">Koinos Fund System</a>, which is funded by the blockchain itself and serves the same purpose of supporting the Koinos community. If you still hold Vapor, you can claim it to recover the KOIN that was contributed."
      },

    ]} />
  </div>

</div>

<!-- hide before onMount because modal flashes when loaded with any latency -->
<!-- there’s a larger issue with some styles not being applied before first paint, but these modals are the most noticeable offender -->
{#if mounted}
  <PoolCreator bind:this={poolEditor} ContractWasmBase64Power={data.contractWasmBase64HarbingerPower} contractWasmBase64={($env.testnet) ? data.contractWasmBase64Harbinger : data.contractWasmBase64}></PoolCreator>

  <InputsModal bind:this={nodeEditor}
    title="Add a node"
    message="Paste the public key from your node here.  If you’re using the command line, look in .koinos/block_producer/public.key"
    positiveActionName="Add Node"
    buttonAction={addNode}
    schemas={[
      {
        key: "publicKey",
        placeholder: "ArdeH...",
        label: "Public key"
      },
      {
        key: "name",
        placeholder: "Cloud node 2",
        label: "Node name"
      }
    ]}
  />
  <InputsModal bind:this={poolAdder}
    title="Add an exsiting Fogata pool"
    message="Paste the pool address here."
    positiveActionName="Add Pool"
    buttonAction={addPool}
    schemas={[
      {
        key: "address",
        placeholder: "zgdeH...",
        label: "Pool address"
      }
    ]}
  />
  <ReservedKoinEditor bind:this={poolReservedKoinEditor} />
  <InputsModal bind:this={confirmModal} title="Are your sure?" message="" positiveActionName="Yes" />
  <SelectModal bind:this={nodePicker}
    title="Link your pool with a node"
    message="Linking to a node will allow Koinos to reward your pool for the node’s block production.  This operation will consume mana."
    label="Select your node"
    required={true}
    positiveActionName="Create link"
  />

{/if}

<style>
</style>
